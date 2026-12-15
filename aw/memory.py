"""Adaptive memory: extract lessons from finished tasks, gate them, select them for new tasks."""
from __future__ import annotations

import re
from pathlib import Path

from . import agent
from .store import Store

EXTRACT_SCHEMA = {
    "type": "object",
    "properties": {
        "lessons": {
            "type": "array",
            "maxItems": 3,
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "rule": {"type": "string"},
                    "applies_when": {"type": "string"},
                    "not_when": {"type": "string"},
                    "kind": {"type": "string", "enum": ["convention", "data_fact", "procedure"]},
                    "evidence_quote": {"type": "string"},
                    "origin": {"type": "string", "enum": ["user_feedback", "agent_verified", "agent_unverified"]},
                    "relation": {"type": "string", "enum": ["new", "duplicate", "contradicts"]},
                    "related_lesson_id": {"type": "string"},
                    "confidence": {"type": "number"},
                },
                "required": ["title", "rule", "applies_when", "not_when", "kind", "evidence_quote",
                             "origin", "relation", "confidence"],
            },
        }
    },
    "required": ["lessons"],
}

EXTRACT_PROMPT = """You maintain the long-term memory of an AI data-analysis assistant.
Below is the transcript of ONE finished task. Extract at most 3 lessons that would help the assistant
do FUTURE, DIFFERENT tasks in the same workspace better or with fewer user corrections.

Rules:
- Only lessons that are reusable beyond this task. Never store this task's final numbers or answer.
- Each lesson must be supported by the transcript. `evidence_quote` must be copied VERBATIM from the
  transcript (a short span, max ~200 characters) - a user message or a tool result that proves it.
- origin = user_feedback if the user stated or corrected it; agent_verified if the assistant discovered it
  from the data and the task ended correct; otherwise agent_unverified.
- `applies_when` and `not_when` must state the conditions and exceptions precisely
  (e.g. "per-customer metrics" vs "company-wide totals"). Use "none known" only if truly none.
- Compare with EXISTING lessons: relation = duplicate if one already says the same thing
  (give related_lesson_id), contradicts if it conflicts with one (give related_lesson_id), else new.
- Return an empty list if nothing reusable was learned. Prefer fewer, sharper lessons.

Task outcome: {outcome}

EXISTING lessons:
{existing}

TRANSCRIPT:
{transcript}
"""

SELECT_SCHEMA = {
    "type": "object",
    "properties": {
        "decisions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "relevant": {"type": "boolean"},
                    "reason": {"type": "string"},
                },
                "required": ["id", "relevant", "reason"],
            },
        }
    },
    "required": ["decisions"],
}

SELECT_PROMPT = """Decide which stored lessons apply to a NEW task for a data-analysis assistant.
A lesson is relevant only if the task falls under its `applies_when` and NOT under its `not_when`.
Do not include lessons just because they are about the same dataset. Give a one-sentence reason for each.
Return one decision for EVERY lesson id listed.

NEW TASK:
{task}

LESSONS:
{lessons}
"""


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip().lower()


def _lesson_card(l: dict) -> str:
    return (f"[{l['id']}] {l['title']}\n  Rule: {l['rule']}\n  Applies when: {l['applies_when']}\n"
            f"  Not when: {l['not_when']}")


def verified_origin(claimed: str, quote: str, user_feedback: list[str] | tuple[str, ...]) -> str:
    """Provenance check for the model's `origin` label.

    `user_feedback` holds only the texts of transcript items that the workflow itself recorded as user
    feedback turns (see `workflow.user_feedback_texts`). The task prompt, injected lessons, assistant
    messages and tool output are never in it, and neither the model's label nor a `[USER]` prefix in the
    flattened transcript can put text there. A `user_feedback` claim whose quote is not inside one of those
    turns is downgraded to `user_feedback_unverified`; other labels pass through unchanged.
    """
    if claimed != "user_feedback":
        return claimed
    q = _norm(quote)
    if q and any(q in _norm(fb) for fb in user_feedback):
        return "user_feedback"
    return "user_feedback_unverified"


def extract(store: Store, run_id: str, transcript: str, outcome: str, scratch: Path,
            user_feedback: list[str] | tuple[str, ...] = ()) -> tuple[list[dict], agent.AgentResult]:
    """Extract lessons from one finished task and write them through the gates. Returns decisions.

    `user_feedback`: texts of the recorded user feedback turns of this run. Without them no lesson can be
    activated as user-stated."""
    existing = store.lessons()
    existing_txt = "\n".join(_lesson_card(l) + f"\n  Status: {l['status']}" for l in existing
                             if l["status"] in ("active", "needs_review")) or "(none)"
    prompt = EXTRACT_PROMPT.format(outcome=outcome, existing=existing_txt, transcript=transcript[-60000:])
    res = agent.run(scratch, prompt, tools=None, json_schema=EXTRACT_SCHEMA)
    proposed = (res.structured or {}).get("lessons", []) if not res.is_error else []
    ids = {l["id"] for l in existing}
    task_failed = outcome.startswith("INCORRECT")
    log = []
    for p in proposed:
        quote = p.get("evidence_quote", "")
        entry = {"title": p.get("title"), "origin": p.get("origin"), "relation": p.get("relation")}
        if not quote or _norm(quote) not in _norm(transcript):
            lid = store.add_lesson(p, "rejected", "Evidence quote not found in the source transcript", run_id,
                                   quote, p.get("origin", ""))
            log.append({**entry, "id": lid, "decision": "rejected: unsupported evidence"})
            continue
        origin = verified_origin(p.get("origin", ""), quote, user_feedback)
        entry["origin"] = origin
        rel_id = p.get("related_lesson_id") or ""
        if p["relation"] == "duplicate" and rel_id in ids:
            store.add_source(rel_id, run_id, quote, origin)
            note = "" if origin != "user_feedback_unverified" else "; claimed user feedback not found in a recorded user turn"
            log.append({**entry, "id": rel_id, "decision": "merged into existing lesson as extra evidence" + note})
            continue
        if p["relation"] == "contradicts" and rel_id in ids:
            p["conflicts_with"] = rel_id
            status, why = "needs_review", f"Contradicts {rel_id}; a person must decide which one holds"
        elif task_failed:
            status, why = "needs_review", "Source task did not end with a verified correct result"
        elif origin == "user_feedback":
            status, why = "active", "Stated by the user: evidence found in a recorded user feedback turn"
        elif origin == "user_feedback_unverified":
            status, why = ("needs_review", "Labelled as user feedback, but the evidence is not in a recorded user "
                           "feedback turn; needs approval before use")
        elif origin == "agent_verified" and p.get("confidence", 0) >= 0.7:
            status, why = "active", "Discovered from the data in a task that ended correct"
        else:
            status, why = "needs_review", "Unverified or low-confidence; needs approval before use"
        lid = store.add_lesson(p, status, why, run_id, quote, origin)
        ids.add(lid)
        log.append({**entry, "id": lid, "decision": status})
    return log, res


def select(store: Store, task: str, scratch: Path) -> tuple[list[dict], list[dict], agent.AgentResult | None]:
    """Return (selected lessons, all decisions, overhead result). Only `active` lessons are candidates."""
    active = store.lessons("active")
    decisions = [{"id": l["id"], "selected": False, "reason": f"Not used: status is {l['status']}"}
                 for l in store.lessons() if l["status"] != "active"]
    if not active:
        return [], decisions, None
    prompt = SELECT_PROMPT.format(task=task, lessons="\n".join(_lesson_card(l) for l in active))
    res = agent.run(scratch, prompt, tools=None, json_schema=SELECT_SCHEMA)
    by_id = {d["id"]: d for d in (res.structured or {}).get("decisions", [])}
    selected = []
    for l in active:
        d = by_id.get(l["id"])
        if d is None:
            decisions.append({"id": l["id"], "selected": False, "reason": "Selector gave no decision; left out"})
            continue
        decisions.append({"id": l["id"], "selected": bool(d["relevant"]), "reason": d["reason"]})
        if d["relevant"]:
            selected.append(l)
    return selected, decisions, res


def injection_block(selected: list[dict]) -> str:
    if not selected:
        return ""
    cards = "\n".join(_lesson_card(l) for l in selected)
    return ("Lessons from your earlier work in this workspace, selected as relevant to this task. "
            "Follow them unless the task explicitly says otherwise; mind each lesson's 'Not when'. "
            "List the ids you relied on in answer.json as \"lessons_used\".\n" + cards + "\n\n")
