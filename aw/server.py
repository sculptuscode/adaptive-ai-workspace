"""Local web app: replay of recorded evaluation runs and controlled live runs (trusted local use only).

The public, replay-only version is a static folder built by scripts/build_replay.py; it has no server.

    python3 -m aw.server [--tag pilot1] [--port 8765]

Binds to 127.0.0.1 only. Live runs execute headless Claude Code on this machine.
"""
from __future__ import annotations

import argparse
import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import agent, config, memory, workflow
from .replay import replay_payload
from .store import Store

WEB = config.ROOT / "web"
LIVE_DB = config.STATE_DIR / "live.db"
LIVE_PRESETS = [
    "What was our revenue from France in Q1 2011 (January to March)? Answer in GBP as a number rounded to 2 decimals.",
    "Which customer from the Netherlands brought us the most revenue in 2011? Answer with the CustomerID.",
    "How many invoices were cancelled in November 2011? Count each cancelled invoice number once.",
    "What was our best month of 2011 by revenue? Answer as YYYY-MM.",
]


class Live:
    """At most one live run at a time; state kept in memory, lessons in state/live.db."""

    def __init__(self, tag: str):
        self.tag = tag
        self.lock = threading.Lock()
        self.runs: dict[str, dict] = {}
        if not LIVE_DB.exists():
            self.reset()
        self.store = Store(LIVE_DB)

    def reset(self):
        """Start the live memory from the lessons learned in the recorded evaluation."""
        config.STATE_DIR.mkdir(exist_ok=True)
        if getattr(self, "store", None):
            self.store.db.close()
        LIVE_DB.unlink(missing_ok=True)
        src = Store(config.RESULTS_DIR / self.tag / "eval.db", readonly=True)
        dst = Store(LIVE_DB)
        for table in ("lessons", "lesson_sources"):
            rows = src.db.execute(f"SELECT * FROM {table}").fetchall()
            if rows:
                dst.db.executemany(f"INSERT INTO {table} VALUES ({','.join('?' * len(rows[0]))})", [tuple(r) for r in rows])
        dst.db.commit()
        src.db.close()
        self.store = dst

    def busy(self) -> bool:
        return any(r["status"] in ("selecting", "running", "learning") for r in self.runs.values())

    def start(self, prompt: str, use_memory: bool) -> dict:
        with self.lock:
            if self.busy():
                return {"error": "A live run is already in progress"}
            rid = f"live-{time.strftime('%H%M%S')}-{uuid.uuid4().hex[:4]}"
            run = {"id": rid, "prompt": prompt, "use_memory": use_memory, "status": "selecting",
                   "events": [], "decisions": [], "selected": [], "result": None, "extraction": None,
                   "started": time.time(), "ws": str(config.WORK_DIR / "live" / rid / "ws")}
            self.runs[rid] = run
        threading.Thread(target=self._run, args=(run,), daemon=True).start()
        return {"id": rid}

    def _event(self, run):
        def on(ev):
            t = ev.get("type")
            if t == "user_turn":
                run["events"].append({"kind": "user", "text": ev["text"][-600:]})
            elif t in ("assistant", "user"):
                for it in agent.condense([ev], max_result_chars=300):
                    run["events"].append({"kind": it["kind"], "tool": it.get("tool"), "text": workflow.sanitize(it["text"])[:800]})
        return on

    def _run(self, run):
        try:
            ws = workflow.fresh_workspace(Path(run["ws"]))
            scratch = config.WORK_DIR / "live" / "scratch"
            scratch.mkdir(parents=True, exist_ok=True)
            prefix, ov = "", {}
            if run["use_memory"]:
                prefix, decisions, ov, _ = workflow.adaptive_prefix(self.store, run["id"], run["prompt"], scratch)
                run["decisions"] = decisions
                run["selected"] = [d["id"] for d in decisions if d["selected"]]
            run["status"] = "running"
            res = workflow.execute(self.store, kind="live", task={"id": "live", "prompt": run["prompt"]},
                                   condition="adaptive" if run["use_memory"] else "off", ws=ws, prefix=prefix,
                                   run_id=run["id"], on_event=self._event(run))
            res["overhead_tokens"] = ov
            run["result"] = res
            run["status"] = "done"
        except Exception as e:  # surfaced in the UI
            run["status"], run["error"] = "error", str(e)

    def feedback(self, rid: str, text: str) -> dict:
        run = self.runs.get(rid)
        if not run or run["status"] != "done":
            return {"error": "Run not found or not finished"}
        run["status"] = "running"

        def go():
            try:
                ws = Path(run["ws"])
                (ws / "answer.json").unlink(missing_ok=True)
                run["events"].append({"kind": "user", "text": text})
                res = agent.run(ws, text, session_id=run["result"]["session_id"], resume=True, on_event=self._event(run))
                r = run["result"]
                r["transcript"] += [workflow.user_turn(text, workflow.USER_FEEDBACK)] + json.loads(
                    workflow.sanitize(json.dumps(agent.condense(res.events))))
                r["answer"] = workflow.grading.read_answer(ws)
                r["corrections"] = r.get("corrections", 0) + 1
                workflow._add_tokens(r["tokens"], res.tokens)
                r["duration_ms"] += res.duration_ms
                self.store.save_run(r)
                run["status"] = "done"
            except Exception as e:
                run["status"], run["error"] = "error", str(e)
        threading.Thread(target=go, daemon=True).start()
        return {"ok": True}

    def learn(self, rid: str, accepted: bool) -> dict:
        run = self.runs.get(rid)
        if not run or run["status"] != "done":
            return {"error": "Run not found or not finished"}
        run["status"] = "learning"

        def go():
            try:
                r = run["result"]
                outcome = (("CORRECT on the first attempt" if not r.get("corrections") else
                            f"CORRECT after {r['corrections']} user correction(s)") + " (confirmed by the user)"
                           if accepted else "INCORRECT: the user did not accept the final answer")
                scratch = config.WORK_DIR / "live" / "scratch"
                decisions, _ = memory.extract(self.store, r["id"], agent.transcript_text(r["transcript"]), outcome, scratch,
                                              user_feedback=workflow.user_feedback_texts(r["transcript"]))
                run["extraction"] = decisions
                run["status"] = "done"
            except Exception as e:
                run["status"], run["error"] = "error", str(e)
        threading.Thread(target=go, daemon=True).start()
        return {"ok": True}


def make_handler(live: Live, tag: str):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, obj, code=200):
            self._send(code, json.dumps(obj, default=str).encode(), "application/json")

        def _body(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}") if n else {}

        def do_GET(self):
            u = urlparse(self.path)
            p = u.path
            if p == "/":
                p = "/index.html"
            if p == "/api/replay":
                return self._json(replay_payload(parse_qs(u.query).get("tag", [tag])[0]))
            if p == "/api/live/state":
                return self._json({"busy": live.busy(), "presets": LIVE_PRESETS, "lessons": live.store.lessons(),
                                   "model": config.MODEL})
            if p.startswith("/api/live/run/"):
                run = live.runs.get(p.rsplit("/", 1)[-1])
                return self._json(run or {"error": "not found"}, 200 if run else 404)
            f = (WEB / p.lstrip("/")).resolve()
            if WEB in f.parents and f.is_file():
                ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                         ".svg": "image/svg+xml"}.get(f.suffix, "application/octet-stream")
                return self._send(200, f.read_bytes(), ctype + "; charset=utf-8")
            self._json({"error": "not found"}, 404)

        def do_POST(self):
            p = urlparse(self.path).path
            b = self._body()
            if p == "/api/live/run":
                prompt = str(b.get("prompt", "")).strip()
                if not prompt or len(prompt) > 600:
                    return self._json({"error": "Enter a question of up to 600 characters"}, 400)
                return self._json(live.start(prompt, bool(b.get("use_memory", True))))
            parts = p.strip("/").split("/")
            if len(parts) == 5 and parts[:3] == ["api", "live", "run"] and parts[4] == "feedback":
                return self._json(live.feedback(parts[3], str(b.get("text", ""))[:1000]))
            if len(parts) == 5 and parts[:3] == ["api", "live", "run"] and parts[4] == "learn":
                return self._json(live.learn(parts[3], bool(b.get("accepted", True))))
            if len(parts) == 4 and parts[:3] == ["api", "live", "lesson"]:
                status = b.get("status")
                if status not in ("active", "rejected"):
                    return self._json({"error": "status must be active or rejected"}, 400)
                try:
                    superseded = live.store.review(parts[3], status == "active")
                except KeyError:
                    return self._json({"error": "lesson not found"}, 404)
                return self._json({"ok": True, "superseded": superseded})
            if p == "/api/live/reset":
                if live.busy():
                    return self._json({"error": "A live run is in progress"}, 409)
                live.reset()
                live.runs.clear()
                return self._json({"ok": True})
            self._json({"error": "not found"}, 404)

    return H


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="pilot1")
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    live = Live(a.tag)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(live, a.tag))
    print(f"Adaptive AI Workspace on http://127.0.0.1:{a.port}  (replay: results/{a.tag})")
    srv.serve_forever()


if __name__ == "__main__":
    main()
