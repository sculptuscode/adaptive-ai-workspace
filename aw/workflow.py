"""Run one task in a clean workspace, with optional user-feedback turns, and record it."""
from __future__ import annotations

import getpass
import json
import re
import shutil
import time
import uuid
from pathlib import Path

from . import agent, config, grading, memory
from .store import Store

TASKS = json.loads(config.TASKS_FILE.read_text())
ANSWER_INSTRUCTION = TASKS["answer_instruction"]


def ensure_shared_db() -> Path:
    if not config.SHARED_DB.exists():
        if not config.DATA_DB.exists():
            raise SystemExit("data/retail.db missing: run `uv run --no-project --with openpyxl python data/build_db.py`")
        config.SHARED_DB.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(config.DATA_DB, config.SHARED_DB)
        config.SHARED_DB.chmod(0o444)
    return config.SHARED_DB


def fresh_workspace(path: Path) -> Path:
    """Empty the task directory and give it only the database and the public data dictionary."""
    ensure_shared_db()
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True)
    (path / "retail.db").symlink_to(config.SHARED_DB)
    shutil.copy(config.DATA_README, path / "README.txt")
    return path


def native_memory_dir(cwd: Path) -> Path:
    """Where Claude Code keeps its built-in auto memory for a working directory."""
    return Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(cwd)) / "memory"


def sanitize(text: str) -> str:
    """Strip the local home path and account name from recorded text (e.g. `ls -l` owner columns)."""
    text = text.replace(str(Path.home()), "~")
    return re.sub(rf"\b{re.escape(getpass.getuser())}\b", "user", text)


# Provenance of the user-role turns the workflow itself sends. Only `user_feedback` turns can back a
# lesson labelled as user feedback; the task prompt (which also carries injected lessons) cannot.
TASK_PROMPT, USER_FEEDBACK = "task_prompt", "user_feedback"


def user_turn(text: str, source: str) -> dict:
    """A transcript item for a turn the workflow sent. `source` is set here only, never parsed from text."""
    if source not in (TASK_PROMPT, USER_FEEDBACK):
        raise ValueError(f"unknown user turn source: {source}")
    return {"role": "user", "kind": "text", "text": text, "source": source}


def user_feedback_texts(items: list[dict]) -> list[str]:
    """Texts of the recorded user feedback turns of a run (pilot1 transcripts predate this field: none)."""
    return [it["text"] for it in items or [] if it.get("source") == USER_FEEDBACK and it.get("role") == "user"]


def _add_tokens(acc: dict, t: dict) -> dict:
    for k, v in t.items():
        acc[k] = acc.get(k, 0) + v
    return acc


def outcome_text(run: dict) -> str:
    if run["correct"]:
        return ("CORRECT on the first attempt" if run["corrections"] == 0
                else f"CORRECT after {run['corrections']} user correction(s)")
    return f"INCORRECT after {run['corrections']} user correction(s)"


def execute(store: Store, *, kind: str, task: dict, condition: str, ws: Path, prefix: str = "",
            auto_memory: bool = False, feedback: list[str] | None = None, run_id: str | None = None,
            on_event=None) -> dict:
    run_id = run_id or f"{kind}-{condition}-{task.get('id', 'live')}-{uuid.uuid4().hex[:6]}"
    prompt = prefix + task["prompt"] + "\n\n" + ANSWER_INSTRUCTION
    tokens, items, cost, dur, turns = {}, [], 0.0, 0, 0
    started = time.time()

    def turn(text: str, resume: bool, sid: str | None, source: str):
        nonlocal cost, dur, turns
        items.append(user_turn(text, source))
        if on_event:
            on_event({"type": "user_turn", "text": text})
        res = agent.run(ws, text, session_id=sid, resume=resume, auto_memory=auto_memory, on_event=on_event)
        items.extend(agent.condense(res.events))
        _add_tokens(tokens, res.tokens)
        cost += res.cost_usd_notional
        dur += res.duration_ms
        turns += res.num_turns
        return res

    res = turn(prompt, False, None, TASK_PROMPT)
    answer = grading.read_answer(ws)
    expected = task.get("expected")
    correct = grading.grade(expected, answer) if expected else None
    first = correct
    corrections = 0
    for fb in (feedback or []):
        if correct is not False:
            break
        (ws / "answer.json").unlink(missing_ok=True)
        res = turn(fb, True, res.session_id, USER_FEEDBACK)
        corrections += 1
        answer = grading.read_answer(ws)
        correct = grading.grade(expected, answer)
    run = {
        "id": run_id, "kind": kind, "task_id": task.get("id"), "condition": condition,
        "prompt": sanitize(prompt), "answer": answer, "correct": None if correct is None else int(correct),
        "first_try_correct": None if first is None else int(first), "corrections": corrections,
        "tokens": tokens, "cost_usd_notional": round(cost, 5), "duration_ms": dur, "num_turns": turns,
        "session_id": res.session_id, "started_at": started,
        "transcript": json.loads(sanitize(json.dumps(items))),
        "permission_denials": res.permission_denials,
    }
    store.save_run(run)
    return run


def adaptive_prefix(store: Store, run_id: str, task_text: str, scratch: Path) -> tuple[str, list, dict, int]:
    """Select lessons for a task; returns (prompt prefix, decisions, overhead tokens, overhead ms)."""
    selected, decisions, res = memory.select(store, task_text, scratch)
    store.save_selections(run_id, decisions)
    if res is None:
        return "", decisions, {}, 0
    return memory.injection_block(selected), decisions, res.tokens, res.duration_ms
