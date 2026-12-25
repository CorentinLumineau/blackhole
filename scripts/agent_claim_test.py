#!/usr/bin/env python3
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import agent_claim as ac  # noqa: E402


class FakeGh(ac.Gh):
    def __init__(self, issues=None, prs=None, labels=None):
        self.issues = issues or {}
        self.prs = prs or {}
        self.open = list((prs or {}).values())
        self.labels = set(labels or [])
        self.added = []
        self.removed = []

        def runner(args, stdin=None):
            raise AssertionError(f"unexpected gh {args}")

        super().__init__(runner)

    def labels_of_issue(self, repo, issue):
        return list(self.issues.get(issue, []))

    def label_exists(self, repo, name):
        return name in self.labels

    def add_label(self, repo, number, name):
        self.added.append((number, name))
        if number in self.issues and name not in self.issues[number]:
            self.issues[number].append(name)

    def remove_label(self, repo, number, name):
        self.removed.append((number, name))
        if number in self.issues and name in self.issues[number]:
            self.issues[number].remove(name)

    def open_prs(self, repo):
        return self.open

    def pr(self, repo, number):
        return self.prs[number]


class Helpers(unittest.TestCase):
    def test_lane_of_branch(self):
        self.assertEqual(ac.lane_of_branch("cursor/foo"), "cursor")
        self.assertEqual(ac.lane_of_branch("claude/x"), "claude")
        self.assertEqual(ac.lane_of_branch("blackhole/issue-12"), "claude")
        self.assertEqual(ac.lane_of_branch("antigravity/issue-9"), "antigravity")
        self.assertEqual(ac.lane_of_branch("grokbot/agent-claim-state"), "grokbot")
        self.assertIsNone(ac.lane_of_branch("renovate/lockfile"))
        self.assertTrue(ac.is_exempt_branch("dependabot/npm"))

    def test_closes_issues_english_only(self):
        self.assertEqual(ac.closes_issues("Closes #12 and fixes #13"), [12, 13])
        self.assertEqual(ac.closes_issues("Ferme #12\nRefs #13\nPart of #14"), [])
        self.assertEqual(ac.closes_issues("This PR closes CorentinLumineau/monorepo#6304"), [6304])


class Enforce(unittest.TestCase):
    def test_flags_lane_pr_without_closes(self):
        gh = FakeGh(prs={8: {"number": 8, "head": {"ref": "grokbot/x"}, "body": "Part of #4"}})
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 8, apply=False), 1)
        self.assertEqual(gh.added, [])

    def test_skips_exempt_and_non_lane(self):
        gh = FakeGh(prs={1: {"number": 1, "head": {"ref": "renovate/x"}, "body": ""}})
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 1, apply=False), 0)
        gh.prs[2] = {"number": 2, "head": {"ref": "feature/x"}, "body": "Closes #1"}
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 2, apply=True), 0)
        self.assertEqual(gh.added, [])

    def test_apply_adds_claim_and_review_pending_keeps_ready(self):
        gh = FakeGh(
            issues={10: ["ready", "enhancement"]},
            prs={3: {"number": 3, "head": {"ref": "grokbot/agent-claim-state"}, "body": "Closes #10"}},
            labels=["review:pending"],
        )
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 3, apply=True), 0)
        self.assertEqual(gh.added, [(10, "in-progress:grokbot"), (3, "review:pending")])
        self.assertIn("ready", gh.issues[10])

    def test_apply_survives_review_pending_failure(self):
        class DenyReviewPending(FakeGh):
            def add_label(self, repo, number, name):
                if name == "review:pending":
                    raise ac.GhError("HTTP 403")
                super().add_label(repo, number, name)

        gh = DenyReviewPending(
            issues={10: ["ready"]},
            prs={3: {"number": 3, "head": {"ref": "grokbot/issue-10"}, "body": "Closes #10"}},
            labels=["review:pending"],
        )
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = ac.cmd_enforce(gh, "o/r", 3, apply=True)
        self.assertEqual(code, 1)
        self.assertIn((10, "in-progress:grokbot"), gh.added)
        self.assertIn("review:pending", err.getvalue())
        self.assertIn("403", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_apply_refuses_foreign_claim(self):
        gh = FakeGh(
            issues={10: ["ready", "in-progress:cursor"]},
            prs={3: {"number": 3, "head": {"ref": "antigravity/issue-10"}, "body": "Fixes #10"}},
        )
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 3, apply=True), 1)
        self.assertEqual(gh.added, [])


class ClaimRelease(unittest.TestCase):
    def test_eligible_skips_foreign_label_and_open_pr(self):
        gh = FakeGh(issues={1: ["in-progress:claude"]}, prs={})
        ok, reason = ac.eligible(gh, "o/r", 1, "cursor")
        self.assertFalse(ok)
        self.assertIn("in-progress:claude", reason)

        gh = FakeGh(
            issues={2: ["ready"]},
            prs={9: {"number": 9, "body": "Closes #2", "head": {"ref": "cursor/x"}}},
        )
        ok, reason = ac.eligible(gh, "o/r", 2, "grokbot")
        self.assertFalse(ok)
        self.assertIn("#9", reason)

    def test_claim_and_release(self):
        gh = FakeGh(issues={5: ["ready"]})
        self.assertEqual(ac.cmd_claim(gh, "o/r", 5, "grokbot"), 0)
        self.assertEqual(gh.added, [(5, "in-progress:grokbot")])
        self.assertIn("ready", gh.issues[5])
        self.assertEqual(ac.cmd_release(gh, "o/r", 5, "grokbot"), 0)
        self.assertEqual(gh.removed, [(5, "in-progress:grokbot")])
        self.assertIn("ready", gh.issues[5])


class OpenPrsPagination(unittest.TestCase):
    def test_stops_at_explicit_max_pages(self):
        calls = []

        def runner(args, stdin=None):
            calls.append(args)
            return json.dumps([{"number": len(calls) * 100 + i} for i in range(100)])

        gh = ac.Gh(runner)
        items = gh.open_prs("o/r", max_pages=3)
        self.assertEqual(len(calls), 3)
        self.assertEqual(len(items), 300)
        self.assertIn("page=1", calls[0][-1])
        self.assertIn("page=3", calls[2][-1])

    def test_stops_at_default_max_pages(self):
        calls = []

        def runner(args, stdin=None):
            calls.append(args)
            return json.dumps([{"number": i} for i in range(100)])

        gh = ac.Gh(runner)
        items = gh.open_prs("o/r")
        self.assertEqual(ac.MAX_PAGES, 50)
        self.assertEqual(len(calls), 50)
        self.assertEqual(len(items), 5000)

    def test_stops_early_on_short_page(self):
        pages = [
            [{"number": i} for i in range(100)],
            [{"number": 100 + i} for i in range(42)],
        ]
        calls = []

        def runner(args, stdin=None):
            idx = len(calls)
            calls.append(args)
            return json.dumps(pages[idx])

        gh = ac.Gh(runner)
        items = gh.open_prs("o/r")
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(items), 142)


if __name__ == "__main__":
    unittest.main()
