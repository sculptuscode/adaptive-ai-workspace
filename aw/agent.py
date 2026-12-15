"""Thin wrapper around headless Claude Code (`claude -p`).

The agent runtime is the locally installed Claude Code CLI signed in with the
owner's existing subscription. No API key is used or required.
"""
from __future__ import annotations

import json
import os
import subprocess
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from . import config


@dataclass
class AgentResult:
    session_id: str
    result_text: str
    structured: dict | None
    is_error: bool
    duration_ms: int
    num_turns: int
    usage: dict
    cost_usd_notional: float
    permission_denials: list
    events: list = field(default_factory=list)  # stream-json events (agent runs only)

    @property
    def tokens(self) -> dict:
        u = self.usage
        return {
            "input": u.get("input_tokens", 0),
            "cache_creation": u.get("cache_creation_input_tokens", 0),
            "cache_read": u.get("cache_read_input_tokens", 0),
            "output": u.get("output_tokens", 0),
        }


def _env(auto_memory: bool) -> dict:
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TERM", "USER") if k in os.environ}
    env.setdefault("TERM", "xterm")
    if not auto_memory:
        env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"] = "1"
    return env


def _settings() -> str:
    root = str(config.ROOT)
    return json.dumps({
        "permissions": {
            "deny": [f"Read(/{root}/**)", f"Edit(/{root}/**)", "WebFetch", "WebSearch", "Agent", "Task"],
        }
    })


def run(cwd: Path, prompt: str, *, session_id: str | None = None, resume: bool = False,
        auto_memory: bool = False, tools: str | None = config.AGENT_TOOLS,
        json_schema: dict | None = None, system_append: str | None = None,
        on_event=None) -> AgentResult:
    """Run one Claude Code turn (with its internal tool loop) and return the outcome."""
    session_id = session_id or str(uuid.uuid4())
    cmd = ["claude", "-p", prompt, "--model", config.MODEL,
           "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands",
           "--settings", _settings(), "--max-budget-usd", config.MAX_BUDGET_USD,
           "--output-format", "stream-json", "--verbose"]
    cmd += ["--resume", session_id] if resume else ["--session-id", session_id]
    if tools:
        cmd += ["--tools", tools, "--allowedTools", tools,
                "--permission-mode", "acceptEdits", "--permission-prompts", "none"]
    else:
        cmd += ["--tools", ""]
    if json_schema:
        cmd += ["--json-schema", json.dumps(json_schema)]
    if system_append:
        cmd += ["--append-system-prompt", system_append]

    t0 = time.time()
    proc = subprocess.Popen(cmd, cwd=cwd, env=_env(auto_memory), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True)
    events, final = [], None
    try:
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            events.append(ev)
            if on_event:
                on_event(ev)
            if ev.get("type") == "result":
                final = ev
        proc.wait(timeout=config.AGENT_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        proc.kill()
    wall_ms = int((time.time() - t0) * 1000)
    if final is None:
        err = proc.stderr.read() if proc.stderr else ""
        return AgentResult(session_id, f"agent failed: {err[-500:]}", None, True, wall_ms, 0, {}, 0.0, [], events)
    return AgentResult(
        session_id=session_id,
        result_text=final.get("result") or "",
        structured=final.get("structured_output"),
        is_error=bool(final.get("is_error")),
        duration_ms=wall_ms,
        num_turns=final.get("num_turns", 0),
        usage=final.get("usage") or {},
        cost_usd_notional=float(final.get("total_cost_usd") or 0.0),
        permission_denials=final.get("permission_denials") or [],
        events=events,
    )


def condense(events: list, max_result_chars: int = 400) -> list[dict]:
    """Turn stream-json events into a compact, readable transcript."""
    out = []
    for ev in events:
        t = ev.get("type")
        if t not in ("assistant", "user"):
            continue
        content = ev.get("message", {}).get("content")
        if isinstance(content, str):
            out.append({"role": t, "kind": "text", "text": content})
            continue
        for c in content or []:
            ct = c.get("type")
            if ct == "text" and c.get("text", "").strip():
                out.append({"role": t, "kind": "text", "text": c["text"]})
            elif ct == "tool_use":
                inp = c.get("input", {})
                desc = inp.get("command") or inp.get("file_path") or inp.get("pattern") or json.dumps(inp)
                if c.get("name") == "Write":
                    desc = f"{inp.get('file_path')}\n{str(inp.get('content', ''))[:600]}"
                out.append({"role": "assistant", "kind": "tool", "tool": c.get("name"), "text": desc})
            elif ct == "tool_result":
                body = c.get("content")
                if isinstance(body, list):
                    body = "\n".join(x.get("text", "") for x in body if isinstance(x, dict))
                body = str(body or "").replace(str(Path.home()), "~")  # before cutting, so no partial paths remain
                if len(body) > max_result_chars:
                    body = body[:max_result_chars] + f" …[{len(body) - max_result_chars} chars cut]"
                out.append({"role": "tool", "kind": "result", "text": body})
    return out


def transcript_text(items: list[dict]) -> str:
    lines = []
    for it in items:
        if it["kind"] == "text":
            lines.append(f"[{it['role'].upper()}] {it['text']}")
        elif it["kind"] == "tool":
            lines.append(f"[TOOL CALL {it['tool']}] {it['text']}")
        else:
            lines.append(f"[TOOL RESULT] {it['text']}")
    return "\n".join(lines)
