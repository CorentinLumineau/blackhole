#!/usr/bin/env python3
"""Unit tests for scripts/metrics/python_silent_except_discovery.py."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import python_silent_except_discovery as discovery  # noqa: E402


def _write_text(root: str, rel_path: str, content: str = "x = 1\n") -> str:
    full = os.path.join(root, *rel_path.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as fh:
        fh.write(content)
    return full


class TestExclusionPredicates(unittest.TestCase):
    def test_is_excluded_dir_respects_include_tests(self) -> None:
        self.assertTrue(discovery._is_excluded_dir(".git", include_tests=False))
        self.assertTrue(discovery._is_excluded_dir("node_modules", include_tests=True))
        self.assertTrue(discovery._is_excluded_dir("tests", include_tests=False))
        self.assertFalse(discovery._is_excluded_dir("tests", include_tests=True))
        self.assertFalse(discovery._is_excluded_dir("fixtures", include_tests=True))
        self.assertFalse(discovery._is_excluded_dir("src", include_tests=False))

    def test_is_excluded_path_filters_dirs_and_test_filenames(self) -> None:
        cases = [
            ("app/mod.py", False, False),
            ("app/test_mod.py", False, True),
            ("app/mod_test.py", False, True),
            ("app/test_mod.py", True, False),
            ("tests/helper.py", False, True),
            ("tests/helper.py", True, False),
            ("vendor/pkg/a.py", True, True),
            ("dist/out.py", False, True),
        ]
        for rel_path, include_tests, expected in cases:
            with self.subTest(rel_path=rel_path, include_tests=include_tests):
                self.assertEqual(discovery._is_excluded_path(rel_path, include_tests), expected)


class TestDiscoveryHelpers(unittest.TestCase):
    def test_filter_existing_python_paths_normalizes_and_sorts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _write_text(tmp, "b/mod.py")
            _write_text(tmp, "a/mod.py")
            _write_text(tmp, "a/test_mod.py")
            lines = ["", "  b\\mod.py ", "missing/file.py", "a/test_mod.py", "a/mod.py"]

            self.assertEqual(
                discovery._filter_existing_python_paths(tmp, lines, include_tests=False),
                ["a/mod.py", "b/mod.py"],
            )
            self.assertEqual(
                discovery._filter_existing_python_paths(tmp, lines, include_tests=True),
                ["a/mod.py", "a/test_mod.py", "b/mod.py"],
            )

    def test_discover_git_python_files_returns_none_without_git_or_on_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(discovery._discover_git_python_files(tmp, include_tests=False))

            os.mkdir(os.path.join(tmp, ".git"))
            with mock.patch.object(
                discovery.subprocess,
                "check_output",
                side_effect=OSError("git missing"),
            ):
                self.assertIsNone(discovery._discover_git_python_files(tmp, include_tests=False))

    def test_discover_python_files_walks_and_uses_git_when_available(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _write_text(tmp, "pkg/a.py")
            _write_text(tmp, "fixtures/f.py")
            _write_text(tmp, "node_modules/skip.py")
            _write_text(tmp, "pkg/readme.md", "hi")

            self.assertEqual(discovery.discover_python_files(tmp, include_tests=False), ["pkg/a.py"])
            self.assertEqual(
                discovery.discover_python_files(tmp, include_tests=True),
                ["fixtures/f.py", "pkg/a.py"],
            )

            subprocess.run(["git", "init", "-q"], cwd=tmp, check=True)
            subprocess.run(["git", "add", "pkg/a.py"], cwd=tmp, check=True)
            _write_text(tmp, "pkg/untracked.py")
            self.assertEqual(discovery.discover_python_files(tmp, include_tests=False), ["pkg/a.py"])


if __name__ == "__main__":
    unittest.main()
