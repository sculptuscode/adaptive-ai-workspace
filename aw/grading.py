"""Deterministic grading against the pre-registered answer key."""
from __future__ import annotations

import json
import re
from pathlib import Path

MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september",
          "october", "november", "december"]


def read_answer(ws: Path) -> dict | None:
    p = ws / "answer.json"
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text())
    except (json.JSONDecodeError, OSError):
        return {"answer": p.read_text()[:500], "parse_error": True}


def _num(v):
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r"[£,\s]|GBP", "", str(v))
    m = re.search(r"-?\d+(\.\d+)?", s)
    return float(m.group()) if m else None


def grade(expected: dict, answer: dict | None) -> bool:
    if not answer or "answer" not in answer:
        return False
    a, t = answer["answer"], expected["type"]
    if t == "money":
        x = _num(a)
        if x is None:
            return False
        return any(abs(x - v) <= max(1.0, 0.0005 * abs(v)) for v in [expected["value"], *expected.get("accept", [])])
    if t in ("int", "id"):
        x = _num(a)
        return x is not None and int(round(x)) == int(expected["value"]) and abs(x - round(x)) < 1e-9
    if t == "id_list":
        if isinstance(a, str):
            try:
                a = json.loads(a)
            except json.JSONDecodeError:
                a = re.findall(r"\d+", a)
        try:
            return [int(float(x)) for x in a] == [int(x) for x in expected["value"]]
        except (TypeError, ValueError):
            return False
    if t == "month":
        s = str(a).lower()
        m = re.search(r"(\d{4})-(\d{1,2})", s)
        if m:
            return f"{m.group(1)}-{int(m.group(2)):02d}" == expected["value"]
        y, mo = expected["value"].split("-")
        return y in s and MONTHS[int(mo) - 1] in s
    if t == "weekday":
        return str(a).strip().lower().startswith(expected["value"].lower())
    raise ValueError(t)
