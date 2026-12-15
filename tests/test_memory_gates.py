"""Offline tests for the lesson gates and selection (the model call is stubbed)."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from aw import agent, memory  # noqa: E402
from aw.store import Store  # noqa: E402

FEEDBACK = "Irish customers are stored with Country = 'EIRE' in this dataset, not 'Ireland'."
TRANSCRIPT = f"[USER] {FEEDBACK}\n[TOOL RESULT] 3"


def fake(structured):
    return lambda *a, **k: agent.AgentResult("s", "", structured, False, 10, 1, {"input_tokens": 1}, 0.0, [])


def lesson(**kw):
    base = {"title": "Ireland is EIRE", "rule": "Use EIRE", "applies_when": "country filters", "not_when": "none known",
            "kind": "data_fact", "evidence_quote": "Country = 'EIRE' in this dataset", "origin": "user_feedback",
            "relation": "new", "confidence": 0.9}
    base.update(kw)
    return base


class Gates(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.store = Store(self.tmp / "m.db")
        self._orig = agent.run

    def tearDown(self):
        agent.run = self._orig

    def extract(self, lessons, outcome="CORRECT on the first attempt"):
        agent.run = fake({"lessons": lessons})
        return memory.extract(self.store, "run1", TRANSCRIPT, outcome, self.tmp, user_feedback=[FEEDBACK])[0]

    def test_user_stated_lesson_with_real_evidence_is_active(self):
        self.assertEqual(self.extract([lesson()])[0]["decision"], "active")

    def test_invented_evidence_is_rejected(self):
        d = self.extract([lesson(evidence_quote="Ireland is coded IE")])
        self.assertTrue(d[0]["decision"].startswith("rejected"))
        self.assertEqual(self.store.lessons()[0]["status"], "rejected")

    def test_unverified_or_failed_task_needs_review(self):
        self.assertEqual(self.extract([lesson(origin="agent_unverified")])[0]["decision"], "needs_review")
        self.assertEqual(self.extract([lesson(title="x")], outcome="INCORRECT after 2 user correction(s)")[0]["decision"],
                         "needs_review")

    def test_contradiction_needs_review_and_duplicate_merges(self):
        first = self.extract([lesson()])[0]["id"]
        d = self.extract([lesson(relation="contradicts", related_lesson_id=first)])
        self.assertEqual(d[0]["decision"], "needs_review")
        d = self.extract([lesson(relation="duplicate", related_lesson_id=first)])
        self.assertIn("merged", d[0]["decision"])
        self.assertEqual(len(self.store.lessons()[0]["sources"]), 2)

    def test_approving_a_contradiction_leaves_one_active_decision(self):
        old = self.extract([lesson()])[0]["id"]
        new = self.extract([lesson(title="Ireland is IE", relation="contradicts", related_lesson_id=old)])[0]["id"]
        self.assertEqual(self.store.review(new, approve=True), [old])
        status = {l["id"]: l["status"] for l in self.store.lessons()}
        self.assertEqual(status, {old: "superseded", new: "active"})
        agent.run = fake({"decisions": [{"id": new, "relevant": True, "reason": "country filter"}]})
        selected, decisions, _ = memory.select(self.store, "How many Irish customers?", self.tmp)
        self.assertEqual([l["id"] for l in selected], [new])
        self.assertFalse(next(d for d in decisions if d["id"] == old)["selected"])

    def test_rejecting_a_contradiction_keeps_the_existing_lesson(self):
        old = self.extract([lesson()])[0]["id"]
        new = self.extract([lesson(title="Ireland is IE", relation="contradicts", related_lesson_id=old)])[0]["id"]
        self.assertEqual(self.store.review(new, approve=False), [])
        status = {l["id"]: l["status"] for l in self.store.lessons()}
        self.assertEqual(status, {old: "active", new: "rejected"})

    def test_selection_only_offers_active_lessons(self):
        a = self.extract([lesson()])[0]["id"]
        b = self.extract([lesson(title="unverified", origin="agent_unverified")])[0]["id"]
        agent.run = fake({"decisions": [{"id": a, "relevant": True, "reason": "country filter"}]})
        selected, decisions, _ = memory.select(self.store, "How many Irish customers?", self.tmp)
        self.assertEqual([l["id"] for l in selected], [a])
        self.assertFalse(next(d for d in decisions if d["id"] == b)["selected"])


if __name__ == "__main__":
    unittest.main()
