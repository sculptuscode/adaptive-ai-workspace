"""Run the pre-registered evaluation.

  python3 scripts/run_eval.py learn --tag pilot1
  python3 scripts/run_eval.py test  --tag pilot1 [--reps 1] [--conditions off,full,notes,native,adaptive]
  python3 scripts/run_eval.py summary --tag pilot1

Learning tracks (same 4 tasks, same scripted feedback):
  off       plain sessions, no memory  -> its transcripts feed the "full" condition
  native    Claude Code built-in auto memory enabled, fixed working directory
  adaptive  this system: lessons selected before, extracted after each task
Test conditions (6 held-out tasks, no feedback, memory frozen):
  off, full (all learning transcripts in context), notes (curated notes), native, adaptive
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from aw import agent, config, memory, workflow  # noqa: E402
from aw.store import Store  # noqa: E402

TASKS = workflow.TASKS
LOG_LOCK = threading.Lock()


def log(*a):
    with LOG_LOCK:
        print(time.strftime("%H:%M:%S"), *a, flush=True)


def paths(tag: str):
    out = config.RESULTS_DIR / tag
    work = config.WORK_DIR / tag
    return out, work, Store(out / "eval.db")


def learn_track(store: Store, track: str, work: Path, out: Path):
    scratch = work / "scratch"
    scratch.mkdir(parents=True, exist_ok=True)
    native_ws = work / "native" / "ws"
    if track == "native":
        mem = workflow.native_memory_dir(native_ws)
        if mem.exists():
            shutil.rmtree(mem)
    for task in TASKS["learning"]:
        ws = native_ws if track == "native" else work / track / "ws"
        workflow.fresh_workspace(ws)
        run_id = f"learning-{track}-{task['id']}"
        prefix, ov_tokens, ov_ms = "", {}, 0
        if track == "adaptive":
            prefix, _, ov_tokens, ov_ms = workflow.adaptive_prefix(store, run_id, task["prompt"], scratch)
        run = workflow.execute(store, kind="learning", task=task, condition=track, ws=ws, prefix=prefix,
                               auto_memory=(track == "native"), feedback=task["feedback"], run_id=run_id)
        if track == "adaptive":
            text = agent.transcript_text(run["transcript"])
            decisions, res = memory.extract(store, run_id, text, workflow.outcome_text(run), scratch,
                                            user_feedback=workflow.user_feedback_texts(run["transcript"]))
            workflow._add_tokens(ov_tokens, res.tokens)
            ov_ms += res.duration_ms
            run["extraction"] = decisions
            log(f"[{track}] {task['id']} extracted:", json.dumps(decisions))
        run["overhead_tokens"], run["overhead_ms"] = ov_tokens, ov_ms
        store.save_run(run)
        log(f"[{track}] {task['id']} first_try={run['first_try_correct']} final={run['correct']} "
            f"corrections={run['corrections']} {run['duration_ms']/1000:.0f}s denials={len(run.get('permission_denials', []))}")
    if track == "native":
        mem = workflow.native_memory_dir(native_ws)
        snap = out / "native_memory"
        if snap.exists():
            shutil.rmtree(snap)
        if mem.exists():
            shutil.copytree(mem, snap)
        log(f"[native] memory files: {sorted(p.name for p in snap.glob('*')) if snap.exists() else 'NONE'}")


def full_history(store: Store) -> str:
    parts = []
    for r in store.runs("learning"):
        if r["condition"] == "off":
            parts.append(f"=== Previous session ({r['task_id']}) ===\n" + agent.transcript_text(r["transcript"]))
    return ("Below is the complete record of your previous sessions in this workspace (user messages, your "
            "replies and tool activity, long tool outputs shortened). Use it as context.\n<history>\n"
            + "\n\n".join(parts) + "\n</history>\n\nNEW TASK:\n")


def test_condition(store: Store, cond: str, work: Path, out: Path, reps: int):
    scratch = work / "scratch-test"
    scratch.mkdir(parents=True, exist_ok=True)
    native_ws = work / "native" / "ws"
    snap = out / "native_memory"
    static_prefix = ""
    if cond == "full":
        static_prefix = full_history(store)
    elif cond == "notes":
        static_prefix = ("Notes from the user about this workspace:\n" + (config.ROOT / "eval" / "user_notes.md")
                         .read_text().split("\n\n", 2)[-1] + "\nTASK:\n")
    for rep in range(1, reps + 1):
        for task in TASKS["tests"]:
            run_id = f"test-{cond}-{task['id']}-r{rep}"
            ws = native_ws if cond == "native" else work / f"test-{cond}" / "ws"
            workflow.fresh_workspace(ws)
            prefix, ov_tokens, ov_ms = static_prefix, {}, 0
            if cond == "native":
                mem = workflow.native_memory_dir(native_ws)
                if mem.exists():
                    shutil.rmtree(mem)
                if snap.exists():
                    shutil.copytree(snap, mem)  # frozen: every test starts from the post-learning memory
            if cond == "adaptive":
                prefix, _, ov_tokens, ov_ms = workflow.adaptive_prefix(store, run_id, task["prompt"], scratch)
            run = workflow.execute(store, kind="test", task=task, condition=cond, ws=ws, prefix=prefix,
                                   auto_memory=(cond == "native"), feedback=None, run_id=run_id)
            run["overhead_tokens"], run["overhead_ms"] = ov_tokens, ov_ms
            store.save_run(run)
            log(f"[{cond}] {task['id']} r{rep} correct={run['correct']} answer={json.dumps((run['answer'] or {}).get('answer'))} "
                f"{run['duration_ms']/1000:.0f}s")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("phase", choices=["learn", "test", "summary"])
    ap.add_argument("--tag", required=True)
    ap.add_argument("--reps", type=int, default=1)
    ap.add_argument("--tracks", default="off,native,adaptive")
    ap.add_argument("--conditions", default="off,full,notes,native,adaptive")
    a = ap.parse_args()
    out, work, store = paths(a.tag)
    if a.phase == "summary":
        from summarize import summarize  # noqa
        summarize(a.tag)
        return
    names = (a.tracks if a.phase == "learn" else a.conditions).split(",")
    fn = learn_track if a.phase == "learn" else test_condition
    args = (lambda n: (store, n, work, out)) if a.phase == "learn" else (lambda n: (store, n, work, out, a.reps))
    threads = [threading.Thread(target=fn, args=args(n), name=n) for n in names]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    log("done")


if __name__ == "__main__":
    main()
