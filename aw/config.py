"""Paths and fixed run settings shared by the eval harness and the web app."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DB = ROOT / "data" / "retail.db"
DATA_README = ROOT / "data" / "WORKSPACE_README.txt"
TASKS_FILE = ROOT / "eval" / "tasks.json"
RESULTS_DIR = ROOT / "results"
STATE_DIR = ROOT / "state"  # live (non-eval) memory store, git-ignored

# Agent workspaces live OUTSIDE the repository so the agent cannot read the
# answer key, the results or this code. Reads of ROOT are also denied by rule.
WORK_DIR = Path(os.environ.get("AW_WORK_DIR", Path.home() / ".cache" / "adaptive-workspace")).resolve()
SHARED_DB = WORK_DIR / "shared" / "retail.db"

# One model, one tool set, one budget cap for every condition.
MODEL = os.environ.get("AW_MODEL", "haiku")
AGENT_TOOLS = "Bash,Read,Write,Edit,Glob,Grep"
MAX_BUDGET_USD = "1.00"  # notional list-price cap per agent call; runs use the subscription
AGENT_TIMEOUT_S = 600
