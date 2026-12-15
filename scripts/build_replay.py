"""Build the static, replay-only public version of the web app.

    python3 scripts/build_replay.py [--tag pilot1] [--out replay]

The output folder must be new or empty: an existing non-empty folder is refused and left untouched,
so rebuild into a new folder (or remove the old one yourself first).

Output: index.html, app.js, style.css and replay.json in one folder that any static file host can serve
(no server code, no API, no agent runtime). The local-only Live tab and live.js are left out, and the
build fails if anything that could reach a live endpoint, or a local path, ends up in the output.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from aw import config  # noqa: E402
from aw.replay import replay_payload  # noqa: E402

WEB = config.ROOT / "web"
LIVE_BLOCK = re.compile(r"[ \t]*<!-- live:start -->.*?<!-- live:end -->\n?", re.S)
# Fields of a recorded run that are local runtime identifiers, not evidence
DROP_RUN_FIELDS = ("session_id",)
FORBIDDEN = [r"api/", r"live\.js", r"/home/", r"\.claude/", r"AWLive"]
EXTERNAL_URL = r"(?:https?:)?//"
EXTERNAL_CSS_JS = r"(?:https?://|//)[^\"'\s]+\.(?:css|js)\b"
FORBIDDEN += [
    r"fonts\.googleapis\.com",
    r"fonts\.gstatic\.com",
    rf"<link\b(?=[^>]*\srel\s*=\s*['\"]?stylesheet\b)[^>]*\shref\s*=\s*['\"]?{EXTERNAL_URL}",
    rf"<script\b[^>]*\ssrc\s*=\s*['\"]?{EXTERNAL_URL}",
    rf"@import\s*(?:url\(\s*)?['\"]?{EXTERNAL_URL}",
    rf"\b(?:import\s*\(\s*|import\s+|from\s*)['\"]{EXTERNAL_CSS_JS}",
]


def prepare_out(out: Path) -> None:
    """Create a fresh output folder. Never deletes or overwrites: an existing non-empty path is refused."""
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        raise SystemExit(f"refusing to write into existing non-empty path: {out}\n"
                         "choose a new output folder (e.g. --out replay-2); nothing was changed")
    out.mkdir(parents=True, exist_ok=True)


def static_payload(tag: str) -> dict:
    data = replay_payload(tag)
    for r in data["runs"]:
        for k in DROP_RUN_FIELDS:
            r.pop(k, None)
    return data


def build(tag: str, out: Path) -> list[str]:
    html = (WEB / "index.html").read_text()
    html, n = LIVE_BLOCK.subn("", html)
    if n == 0:
        raise SystemExit("index.html has no live:start/live:end blocks; refusing to build")
    html = html.replace('data-mode="local" data-replay-src="api/replay"', 'data-mode="static" data-replay-src="replay.json"')
    prepare_out(out)
    (out / "index.html").write_text(html)
    shutil.copy(WEB / "app.js", out / "app.js")
    shutil.copy(WEB / "style.css", out / "style.css")
    (out / "replay.json").write_text(json.dumps(static_payload(tag), default=str, separators=(",", ":")))
    problems = []
    for f in sorted(out.iterdir()):
        text = f.read_text()
        for pat in FORBIDDEN:
            hits = re.findall(pat, text, re.IGNORECASE)
            if hits:
                problems.append(f"{f.name}: {pat} x{len(hits)}")
    if 'data-mode="static" data-replay-src="replay.json"' not in html or 'data-tab="live"' in html:
        problems.append("index.html: live tab or data source not replaced")
    if problems:
        raise SystemExit("static replay check failed:\n  " + "\n  ".join(problems))
    return sorted(p.name for p in out.iterdir())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="pilot1")
    ap.add_argument("--out", default=str(config.ROOT / "replay"))
    a = ap.parse_args()
    files = build(a.tag, Path(a.out).resolve())
    print(f"static replay of {a.tag} written to {a.out}: {', '.join(files)}")
    print("serve it with any static host, e.g.  python3 -m http.server -d", a.out)


if __name__ == "__main__":
    main()
