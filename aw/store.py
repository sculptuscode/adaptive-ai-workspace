"""SQLite store for lessons, their sources, runs and per-task lesson selections."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,              -- learning | test | live
  task_id TEXT,
  condition TEXT,
  prompt TEXT,
  answer TEXT,                     -- JSON written by the agent (answer.json)
  correct INTEGER,                 -- 1/0/NULL (live runs have no answer key)
  first_try_correct INTEGER,
  corrections INTEGER DEFAULT 0,   -- user feedback turns needed
  tokens TEXT,                     -- JSON {input, cache_creation, cache_read, output}
  overhead_tokens TEXT,            -- JSON, memory selection/extraction calls
  cost_usd_notional REAL,
  duration_ms INTEGER,
  overhead_ms INTEGER DEFAULT 0,
  num_turns INTEGER,
  session_id TEXT,
  transcript TEXT,                 -- JSON list of condensed items
  started_at REAL
);
CREATE TABLE IF NOT EXISTS lessons (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  rule TEXT NOT NULL,
  applies_when TEXT NOT NULL,
  not_when TEXT NOT NULL,
  kind TEXT,
  status TEXT NOT NULL,            -- active | needs_review | rejected | superseded
  status_reason TEXT,
  confidence REAL,
  conflicts_with TEXT,
  source_run_id TEXT,
  created_at REAL,
  reviewed_at REAL
);
CREATE TABLE IF NOT EXISTS lesson_sources (
  lesson_id TEXT, run_id TEXT, evidence TEXT, origin TEXT, added_at REAL
);
CREATE TABLE IF NOT EXISTS selections (
  run_id TEXT, lesson_id TEXT, selected INTEGER, reason TEXT
);
"""


def _locked(fn):
    def wrapper(self, *a, **k):
        with self.lock:
            return fn(self, *a, **k)
    wrapper.__name__ = fn.__name__
    return wrapper


class Store:
    def __init__(self, path: Path, readonly: bool = False):
        """`readonly=True` opens an existing store without any write access (used for recorded evaluations)."""
        self.path = path
        self.lock = threading.RLock()
        if readonly:
            self.db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, check_same_thread=False)
            self.db.row_factory = sqlite3.Row
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)

    # ---- lessons
    def next_lesson_id(self) -> str:
        n = self.db.execute("SELECT COUNT(*) FROM lessons").fetchone()[0]
        return f"L-{n + 1:03d}"

    @_locked
    def add_lesson(self, l: dict, status: str, reason: str, run_id: str, evidence: str, origin: str) -> str:
        lid = self.next_lesson_id()
        now = time.time()
        self.db.execute(
            "INSERT INTO lessons VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (lid, l["title"], l["rule"], l["applies_when"], l["not_when"], l.get("kind"), status, reason,
             l.get("confidence"), l.get("conflicts_with"), run_id, now, None))
        self.add_source(lid, run_id, evidence, origin)
        self.db.commit()
        return lid

    @_locked
    def add_source(self, lid: str, run_id: str, evidence: str, origin: str):
        self.db.execute("INSERT INTO lesson_sources VALUES (?,?,?,?,?)", (lid, run_id, evidence, origin, time.time()))
        self.db.commit()

    @_locked
    def set_status(self, lid: str, status: str, reason: str):
        self.db.execute("UPDATE lessons SET status=?, status_reason=?, reviewed_at=? WHERE id=?",
                        (status, reason, time.time(), lid))
        self.db.commit()

    @_locked
    def review(self, lid: str, approve: bool) -> list[str]:
        """Apply a person's decision. Approving a lesson supersedes every lesson it conflicts with
        (in either direction), so only one of a contradicting pair can be active. Returns superseded ids."""
        if not approve:
            self.set_status(lid, "rejected", "Rejected by the user")
            return []
        row = self.db.execute("SELECT conflicts_with FROM lessons WHERE id=?", (lid,)).fetchone()
        if row is None:
            raise KeyError(lid)
        rivals = {r[0] for r in self.db.execute(
            "SELECT id FROM lessons WHERE (id=? OR conflicts_with=?) AND id<>? AND status IN ('active','needs_review')",
            (row[0], lid, lid))}
        now = time.time()
        for rid in sorted(rivals):
            self.db.execute("UPDATE lessons SET status='superseded', status_reason=?, reviewed_at=? WHERE id=?",
                            (f"Superseded: the user approved the conflicting lesson {lid}", now, rid))
        self.db.execute("UPDATE lessons SET status='active', status_reason=?, reviewed_at=? WHERE id=?",
                        ("Approved by the user" + (f"; supersedes {', '.join(sorted(rivals))}" if rivals else ""), now, lid))
        self.db.commit()
        return sorted(rivals)

    @_locked
    def lessons(self, status: str | None = None) -> list[dict]:
        q, a = "SELECT * FROM lessons", ()
        if status:
            q, a = q + " WHERE status=?", (status,)
        rows = [dict(r) for r in self.db.execute(q + " ORDER BY id", a)]
        for r in rows:
            r["sources"] = [dict(s) for s in self.db.execute(
                "SELECT * FROM lesson_sources WHERE lesson_id=? ORDER BY added_at", (r["id"],))]
            r["selected_count"] = self.db.execute(
                "SELECT COUNT(*) FROM selections WHERE lesson_id=? AND selected=1", (r["id"],)).fetchone()[0]
            r["excluded_count"] = self.db.execute(
                "SELECT COUNT(*) FROM selections WHERE lesson_id=? AND selected=0", (r["id"],)).fetchone()[0]
        return rows

    # ---- runs
    @_locked
    def save_run(self, run: dict):
        cols = ["id", "kind", "task_id", "condition", "prompt", "answer", "correct", "first_try_correct",
                "corrections", "tokens", "overhead_tokens", "cost_usd_notional", "duration_ms", "overhead_ms",
                "num_turns", "session_id", "transcript", "started_at"]
        vals = []
        for c in cols:
            v = run.get(c)
            vals.append(json.dumps(v) if isinstance(v, (dict, list)) else v)
        self.db.execute(f"INSERT OR REPLACE INTO runs ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", vals)
        self.db.commit()

    @_locked
    def runs(self, kind: str | None = None) -> list[dict]:
        q, a = "SELECT * FROM runs", ()
        if kind:
            q, a = q + " WHERE kind=?", (kind,)
        out = []
        for r in self.db.execute(q + " ORDER BY started_at", a):
            d = dict(r)
            for k in ("answer", "tokens", "overhead_tokens", "transcript"):
                if d.get(k):
                    try:
                        d[k] = json.loads(d[k])
                    except (json.JSONDecodeError, TypeError):
                        pass
            out.append(d)
        return out

    @_locked
    def save_selections(self, run_id: str, decisions: list[dict]):
        self.db.executemany("INSERT INTO selections VALUES (?,?,?,?)",
                            [(run_id, d["id"], 1 if d["selected"] else 0, d["reason"]) for d in decisions])
        self.db.commit()

    @_locked
    def selections(self, run_id: str) -> list[dict]:
        return [dict(r) for r in self.db.execute("SELECT * FROM selections WHERE run_id=?", (run_id,))]
