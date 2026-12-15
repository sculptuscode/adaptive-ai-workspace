"""Offline tests for the static public replay build: replay only, no live surface, historical results intact."""
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_replay  # noqa: E402

EXPECTED = {"adaptive": 12, "notes": 12, "full": 10, "off": 6, "native": 6}


class StaticReplay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = Path(tempfile.mkdtemp()) / "replay"
        cls.files = build_replay.build("pilot1", cls.out)
        cls.html = (cls.out / "index.html").read_text()
        cls.js = (cls.out / "app.js").read_text()
        cls.data = json.loads((cls.out / "replay.json").read_text())

    def test_only_static_files(self):
        self.assertEqual(self.files, ["app.js", "index.html", "replay.json", "style.css"])

    def test_no_live_surface(self):
        self.assertNotIn("live.js", self.html)
        self.assertNotIn('data-tab="live"', self.html)
        self.assertNotIn('id="live"', self.html)
        for text in (self.html, self.js):
            self.assertNotIn("api/", text)
        # app.js never issues anything but one GET of the replay payload
        self.assertEqual(len(re.findall(r"\bfetch\(", self.js)), 1)
        self.assertNotRegex(self.js, r"method\s*:")

    def test_no_runtime_identifiers_or_local_paths(self):
        raw = (self.out / "replay.json").read_text()
        self.assertTrue(all("session_id" not in r for r in self.data["runs"]))
        self.assertNotRegex(raw, r"/home/|/Users/|\.claude/")
        self.assertNotRegex(raw, r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")

    def test_historical_results_unchanged(self):
        got = {c: d["correct"] for c, d in self.data["summary"]["test"].items()}
        self.assertEqual(got, EXPECTED)
        self.assertEqual(len(self.data["runs"]), 72)
        self.assertEqual(len(self.data["lessons"]), 8)

    def test_pilot1_user_feedback_lessons_quote_the_feedback_turns(self):
        """Read-only post-hoc audit: the pilot predates the structural check, so verify its two
        user-feedback lessons against the scripted feedback turns of their source runs."""
        runs = {r["id"]: r for r in self.data["runs"]}
        norm = lambda s: re.sub(r"\s+", " ", s or "").strip().lower()  # noqa: E731
        audited = []
        for l in self.data["lessons"]:
            for s in l["sources"]:
                if s["origin"] != "user_feedback":
                    continue
                users = [it["text"] for it in runs[s["run_id"]]["transcript"] if it["role"] == "user"]
                feedback = users[1:]  # pilot1: first user turn is the task prompt, the rest are feedback
                self.assertTrue(any(norm(s["evidence"]) in norm(f) for f in feedback), l["id"])
                self.assertFalse(norm(s["evidence"]) in norm(users[0]), l["id"])
                audited.append(l["id"])
        self.assertEqual(audited, ["L-001", "L-007"])


if __name__ == "__main__":
    unittest.main()
