#!/usr/bin/env python3
import contextlib
import io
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


class NotFound(unittest.TestCase):
    REPO = "o/r"
    TIMEOUT = (
        'Delete "https://api.github.com/repos/o/r/issues/1404/labels/in-progress%3Aclaude": '
        "context deadline exceeded"
    )

    def gh_failing_with(self, message):
        def runner(args, stdin=None):
            raise ac.GhError(message)

        return ac.Gh(runner)

    def test_an_http_404_answer_means_not_there(self):
        gh = self.gh_failing_with("gh: Not Found (HTTP 404)")
        self.assertFalse(gh.label_exists(self.REPO, "in-progress:claude"))
        self.assertIsNone(gh.remove_label(self.REPO, 7, "in-progress:claude"))

    def test_a_failure_whose_text_only_contains_404_is_raised(self):
        for message in (
            self.TIMEOUT,
            "command failed: ['gh', 'api', 'repos/o/r/issues/1404/labels/x']",
            "gh: Server Error (HTTP 502) request 404",
        ):
            gh = self.gh_failing_with(message)
            with self.subTest(message=message):
                with self.assertRaises(ac.GhError):
                    gh.remove_label(self.REPO, 1404, "in-progress:claude")
                with self.assertRaises(ac.GhError):
                    gh.label_exists(self.REPO, "in-progress:claude")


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

    def test_ignores_cross_repo_closes_while_enforcing_local_and_same_repo(self):
        gh = FakeGh(
            issues={
                3582: ["ready"],
                3583: ["ready"],
                10578: ["ready", "in-progress:cursor"],
            },
            prs={
                3: {
                    "number": 3,
                    "head": {"ref": "antigravity/issue-3582"},
                    "body": "Fixes other/repo#10578\nCloses #3582\nResolves O/R#3583",
                }
            },
            labels=["review:pending"],
        )
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 3, apply=True), 0)
        self.assertEqual(
            gh.added,
            [
                (3582, "in-progress:antigravity"),
                (3583, "in-progress:antigravity"),
                (3, "review:pending"),
            ],
        )

    def test_flags_lane_pr_with_only_cross_repo_closes(self):
        gh = FakeGh(
            issues={10578: ["ready"]},
            prs={
                8: {
                    "number": 8,
                    "head": {"ref": "antigravity/cross-repo"},
                    "body": "Fixes other/repo#10578",
                }
            },
        )
        self.assertEqual(ac.cmd_enforce(gh, "o/r", 8, apply=True), 1)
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

    def test_prs_linking_issue_and_eligible_ignore_cross_repo_closes(self):
        pr_other = {"number": 9, "body": "Fixes other/repo#42", "head": {"ref": "cursor/x"}}
        pr_same = {"number": 10, "body": "Fixes o/r#42", "head": {"ref": "cursor/x"}}
        pr_local = {"number": 11, "body": "Closes #42", "head": {"ref": "cursor/x"}}

        self.assertEqual(ac.prs_linking_issue([pr_other], 42, repo="o/r"), [])
        self.assertEqual(ac.prs_linking_issue([pr_same], 42, repo="o/r"), [10])
        self.assertEqual(ac.prs_linking_issue([pr_local], 42, repo="o/r"), [11])

        gh_other = FakeGh(issues={42: ["ready"]}, prs={9: pr_other})
        self.assertEqual(ac.eligible(gh_other, "o/r", 42, "antigravity"), (True, "ok"))

        gh_same = FakeGh(issues={42: ["ready"]}, prs={10: pr_same})
        ok, reason = ac.eligible(gh_same, "o/r", 42, "antigravity")
        self.assertFalse(ok)
        self.assertIn("#10", reason)

        gh_local = FakeGh(issues={42: ["ready"]}, prs={11: pr_local})
        ok, reason = ac.eligible(gh_local, "o/r", 42, "antigravity")
        self.assertFalse(ok)
        self.assertIn("#11", reason)

    def test_claim_and_release(self):
        gh = FakeGh(issues={5: ["ready"]})
        self.assertEqual(ac.cmd_claim(gh, "o/r", 5, "grokbot"), 0)
        self.assertEqual(gh.added, [(5, "in-progress:grokbot")])
        self.assertIn("ready", gh.issues[5])
        self.assertEqual(ac.cmd_release(gh, "o/r", 5, "grokbot"), 0)
        self.assertEqual(gh.removed, [(5, "in-progress:grokbot")])
        self.assertIn("ready", gh.issues[5])


if __name__ == "__main__":
    unittest.main()
