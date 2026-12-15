"""Offline output safety checks for the public replay builder."""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import build_replay  # noqa: E402


class PublicReplaySafety(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_refuses_non_empty_folder(self):
        keep = self.root / "sub"
        keep.mkdir()
        (keep / "notes.txt").write_text("keep me")
        with self.assertRaisesRegex(SystemExit, "refusing to write"):
            build_replay.build("pilot1", self.root)
        self.assertEqual(sorted(self.root.rglob("*")), [keep, keep / "notes.txt"])
        self.assertEqual((keep / "notes.txt").read_text(), "keep me")

    def test_refuses_file_as_target(self):
        keep = self.root / "notes.txt"
        keep.write_text("keep me")
        with self.assertRaisesRegex(SystemExit, "refusing to write"):
            build_replay.build("pilot1", keep)
        self.assertEqual(keep.read_text(), "keep me")

    def test_accepts_new_or_empty_folder(self):
        empty = self.root / "empty"
        empty.mkdir()
        for out in (empty, self.root / "new" / "replay"):
            with self.subTest(out=out):
                self.assertEqual(
                    build_replay.build("pilot1", out),
                    ["app.js", "index.html", "replay.json", "style.css"],
                )
