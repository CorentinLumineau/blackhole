#!/usr/bin/env python3
import hashlib
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import agent_claim as ac  # noqa: E402
import agent_claim_core as core  # noqa: E402
from agent_claim_core_cases import BRANCH_CASES, CLOSES_CASES  # noqa: E402

GENERATED = ("agent_claim_core.py", "agent_claim_core_cases.py")
HEADER_RE = re.compile(r"\A(?:#[^\n]*\n)*?# Source-SHA256: ([0-9a-f]{64})\n")


def unedited(text: str) -> bool:
    """Whether the body under the generated header still has the hash the header records."""
    header = HEADER_RE.match(text)
    return header is not None and hashlib.sha256(text[header.end() :].encode("utf-8")).hexdigest() == header.group(1)


class GeneratedCopies(unittest.TestCase):
    def test_no_copy_was_edited_by_hand(self):
        for name in GENERATED:
            with self.subTest(name=name):
                self.assertTrue(
                    unedited((ROOT / name).read_text(encoding="utf-8")),
                    f"scripts/{name} is generated: change the source named in its header and regenerate",
                )

    def test_a_hand_edit_is_detected(self):
        for name in GENERATED:
            text = (ROOT / name).read_text(encoding="utf-8")
            with self.subTest(name=name):
                self.assertFalse(unedited(text + "\n"))
                self.assertFalse(unedited(text.replace('"claude/', '"clyde/', 1)))


class SharedCases(unittest.TestCase):
    def test_closes_issues(self):
        for body, repo, expected in CLOSES_CASES:
            with self.subTest(body=body, repo=repo):
                self.assertEqual(core.closes_issues(body, repo), expected)

    def test_branch_names_issue(self):
        for ref, issue, expected in BRANCH_CASES:
            with self.subTest(ref=ref, issue=issue):
                self.assertEqual(core.branch_names_issue(ref, issue), expected)

    def test_open_prs_are_linked_to_issues_by_the_same_cases(self):
        for ref, issue, expected in BRANCH_CASES:
            with self.subTest(ref=ref, issue=issue):
                pr = {"number": 1, "head": {"ref": ref}, "body": ""}
                self.assertEqual(ac.prs_linking_issue([pr], issue), [1] if expected else [])


if __name__ == "__main__":
    unittest.main()
