"""Read-only replay payload of one recorded evaluation, shared by the local server and the static build."""
from __future__ import annotations

import json

from . import config
from .store import Store


def replay_payload(tag: str) -> dict:
    out = config.RESULTS_DIR / tag
    store = Store(out / "eval.db", readonly=True)
    try:
        summary = json.loads((out / "summary.json").read_text()) if (out / "summary.json").exists() else {}
        runs = store.runs()
        for r in runs:
            r["selections"] = store.selections(r["id"]) if r["condition"] == "adaptive" else []
        lessons = store.lessons()
    finally:
        store.db.close()
    native = out / "native_memory"
    native_files = {p.name: p.read_text() for p in sorted(native.glob("*.md"))} if native.exists() else {}
    tasks = json.loads(config.TASKS_FILE.read_text())
    return {"tag": tag, "summary": summary, "runs": runs, "lessons": lessons, "native_memory": native_files,
            "tasks": {t["id"]: {"prompt": t["prompt"], "expected": t["expected"], "probes": t.get("probes"),
                                "feedback": t.get("feedback")} for t in tasks["learning"] + tasks["tests"]},
            "meta": json.loads((out / "meta.json").read_text()) if (out / "meta.json").exists() else {}}
