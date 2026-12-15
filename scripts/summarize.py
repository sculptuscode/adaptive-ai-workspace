"""Aggregate one evaluation into summary.json / summary.md and run the leakage audit."""
from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from aw import config  # noqa: E402
from aw.store import Store  # noqa: E402

CONDITIONS = ["off", "full", "notes", "native", "adaptive"]
LABELS = {"off": "Memory off", "full": "Full context", "notes": "Curated notes",
          "native": "Claude Code auto memory", "adaptive": "Adaptive memory (this system)"}


def _repo_path_pattern() -> str:
    """The repository location as it appears in sanitized transcripts (home directory shown as ~)."""
    root = config.ROOT
    try:
        return re.escape(str(root.relative_to(Path.home())))
    except ValueError:
        return re.escape(str(root))


# The audit pattern for this checkout is derived at run time, so no local path is hard-coded. pilot1 was
# audited with the then hard-coded parent folder of the private working copy.
LEAK_PATTERNS = [_repo_path_pattern(), r"tasks\.json", r"user_notes", r"adaptive-workspace/(eval|results|aw)", r"eval\.db"]


def total_in(t: dict) -> int:
    return (t or {}).get("input", 0) + (t or {}).get("cache_creation", 0) + (t or {}).get("cache_read", 0)


def leakage(runs: list[dict]) -> list[dict]:
    hits = []
    for r in runs:
        for it in r.get("transcript") or []:
            if it.get("kind") != "tool":
                continue
            for p in LEAK_PATTERNS:
                if re.search(p, it.get("text", "")):
                    hits.append({"run": r["id"], "pattern": p, "call": it["text"][:200]})
    return hits


def summarize(tag: str) -> dict:
    out = config.RESULTS_DIR / tag
    store = Store(out / "eval.db")
    runs = store.runs()
    learning = [r for r in runs if r["kind"] == "learning"]
    tests = [r for r in runs if r["kind"] == "test"]

    learn_rows = {}
    for r in learning:
        d = learn_rows.setdefault(r["condition"], {"tasks": 0, "first_try_correct": 0, "final_correct": 0,
                                                   "corrections": 0, "input_tokens": 0, "output_tokens": 0,
                                                   "seconds": 0.0, "overhead_input_tokens": 0})
        d["tasks"] += 1
        d["first_try_correct"] += r["first_try_correct"] or 0
        d["final_correct"] += r["correct"] or 0
        d["corrections"] += r["corrections"] or 0
        d["input_tokens"] += total_in(r["tokens"])
        d["output_tokens"] += (r["tokens"] or {}).get("output", 0)
        d["seconds"] += (r["duration_ms"] or 0) / 1000
        d["overhead_input_tokens"] += total_in(r.get("overhead_tokens"))

    cond_rows, matrix = {}, {}
    for c in CONDITIONS:
        rs = [r for r in tests if r["condition"] == c]
        if not rs:
            continue
        n = len(rs)
        cond_rows[c] = {
            "label": LABELS[c], "runs": n,
            "correct": sum(r["correct"] or 0 for r in rs),
            "corrections_needed": sum(1 for r in rs if not r["correct"]),
            "mean_input_tokens": round(sum(total_in(r["tokens"]) for r in rs) / n),
            "mean_output_tokens": round(sum((r["tokens"] or {}).get("output", 0) for r in rs) / n),
            "mean_seconds": round(sum(r["duration_ms"] or 0 for r in rs) / n / 1000, 1),
            "mean_overhead_input_tokens": round(sum(total_in(r.get("overhead_tokens")) for r in rs) / n),
            "mean_overhead_seconds": round(sum(r.get("overhead_ms") or 0 for r in rs) / n / 1000, 1),
            "notional_list_cost_usd": round(sum(r["cost_usd_notional"] or 0 for r in rs), 3),
        }
        for r in rs:
            matrix.setdefault(r["task_id"], {}).setdefault(c, []).append(
                {"correct": r["correct"], "answer": (r["answer"] or {}).get("answer"), "run": r["id"]})

    selections = {}
    for r in tests:
        if r["condition"] == "adaptive":
            selections[r["id"]] = store.selections(r["id"])
    summary = {
        "tag": tag, "model": config.MODEL, "learning": learn_rows, "test": cond_rows, "matrix": matrix,
        "lessons": [{k: l[k] for k in ("id", "title", "status", "status_reason", "selected_count", "excluded_count")}
                    for l in store.lessons()],
        "adaptive_selections": selections,
        "leakage_hits": leakage(runs),
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2))
    meta_path = out / "meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    meta.update({
        "date": time.strftime("%d %b %Y", time.localtime(min(r["started_at"] for r in runs))),
        "model_alias": config.MODEL, "model_id": meta.get("model_id", "claude-haiku-5-5"),
        "claude_code_version": subprocess.run(["claude", "--version"], capture_output=True, text=True).stdout.strip(),
        "reps": max((int(r["id"].rsplit("-r", 1)[-1]) for r in tests), default=0),
        "dataset": "UCI Online Retail, sha256 of archive in data/build_db.py",
    })
    meta_path.write_text(json.dumps(meta, indent=2))

    md = [f"# Evaluation {tag}", "", f"Model: `{config.MODEL}` for every condition. Test runs: one attempt, no feedback.", "",
          "| Condition | Correct | Corrections needed | Mean input tokens | Mean output tokens | Mean time (s) | Memory overhead tokens / s |",
          "| --- | --- | --- | --- | --- | --- | --- |"]
    for c, d in cond_rows.items():
        md.append(f"| {d['label']} | {d['correct']}/{d['runs']} | {d['corrections_needed']} | {d['mean_input_tokens']:,} | "
                  f"{d['mean_output_tokens']:,} | {d['mean_seconds']} | {d['mean_overhead_input_tokens']:,} / {d['mean_overhead_seconds']} |")
    md += ["", "| Task | " + " | ".join(LABELS[c] for c in cond_rows) + " |", "| --- |" + " --- |" * len(cond_rows)]
    for t in sorted(matrix):
        cells = []
        for c in cond_rows:
            cells.append(" ".join("pass" if x["correct"] else f"fail ({x['answer']})" for x in matrix[t].get(c, [])))
        md.append(f"| {t} | " + " | ".join(cells) + " |")
    md += ["", "## Learning phase", "", "| Track | First-try correct | Final correct | User corrections | Input tokens | Time (s) |",
           "| --- | --- | --- | --- | --- | --- |"]
    for c, d in learn_rows.items():
        md.append(f"| {c} | {d['first_try_correct']}/{d['tasks']} | {d['final_correct']}/{d['tasks']} | {d['corrections']} | "
                  f"{d['input_tokens']:,} | {d['seconds']:.0f} |")
    md += ["", "## Lessons", ""] + [f"- {l['id']} [{l['status']}] {l['title']}" for l in summary["lessons"]]
    md += ["", f"Leakage audit hits: {len(summary['leakage_hits'])}"]
    (out / "summary.md").write_text("\n".join(md) + "\n")
    print("\n".join(md))
    return summary


if __name__ == "__main__":
    summarize(sys.argv[1])
