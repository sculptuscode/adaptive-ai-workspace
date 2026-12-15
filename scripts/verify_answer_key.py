"""Recompute every expected answer from its reference SQL and check the grader accepts it."""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from aw import config, grading  # noqa: E402

tasks = json.loads(config.TASKS_FILE.read_text())
con = sqlite3.connect(f"file:{config.DATA_DB}?mode=ro", uri=True)
ok = True
for t in tasks["learning"] + tasks["tests"]:
    rows = con.execute(t["reference_sql"]).fetchall()
    got = [r[0] for r in rows] if t["expected"]["type"] == "id_list" else rows[0][0]
    passed = grading.grade(t["expected"], {"answer": got})
    ok &= passed
    print(f"{t['id']}: reference={got!r} expected={t['expected']['value']!r} {'OK' if passed else 'MISMATCH'}")
# grader sanity: known wrong variants must fail
assert not grading.grade({"type": "money", "value": 1264300.58}, {"answer": 952866.06})
assert not grading.grade({"type": "money", "value": 1013424.10}, {"answer": "1,019,687.62"})
assert grading.grade({"type": "money", "value": 1013424.10}, {"answer": "£1,013,424.10"})
assert grading.grade({"type": "month", "value": "2011-04"}, {"answer": "April 2011"})
assert not grading.grade({"type": "month", "value": "2011-04"}, {"answer": "2011-12"})
assert grading.grade({"type": "id_list", "value": [1, 2]}, {"answer": "[1, 2]"})
print("all OK" if ok else "MISMATCHES FOUND")
sys.exit(0 if ok else 1)
