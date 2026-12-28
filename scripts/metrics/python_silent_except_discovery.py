"""Deterministic Python file discovery and exclusion rules for silent-except scanning."""

from __future__ import annotations

import os
import subprocess
from typing import Iterable

TEST_EXCLUDED_DIRS = frozenset({
    "tests",
    "__tests__",
    "fixtures",
    "e2e",
})

EXCLUDED_DIRS = frozenset({
    ".git",
    ".venv",
    "venv",
    "__pycache__",
    "node_modules",
    "vendor",
    "dist",
    "build",
    ".next",
    "coverage",
    "fixtures",
    "__tests__",
    "tests",
    "e2e",
})


def _is_test_filename(base: str) -> bool:
    return base.startswith("test_") or base.endswith("_test.py")


def _is_excluded_dir(name: str, include_tests: bool) -> bool:
    if include_tests and name in TEST_EXCLUDED_DIRS:
        return False
    return name in EXCLUDED_DIRS


def _is_excluded_path(rel_path: str, include_tests: bool) -> bool:
    parts = rel_path.split("/")
    if any(_is_excluded_dir(part, include_tests) for part in parts[:-1]):
        return True
    return not include_tests and _is_test_filename(parts[-1])


def _filter_existing_python_paths(
    root: str,
    lines: Iterable[str],
    include_tests: bool,
) -> list[str]:
    files: list[str] = []
    for line in lines:
        rel = line.strip().replace("\\", "/")
        if not rel or _is_excluded_path(rel, include_tests):
            continue
        if os.path.isfile(os.path.join(root, rel)):
            files.append(rel)
    files.sort()
    return files


def _discover_git_python_files(root: str, include_tests: bool) -> list[str] | None:
    """List tracked .py files via git ls-files, or return None if git discovery cannot run."""
    if not os.path.exists(os.path.join(root, ".git")):
        return None
    try:
        out = subprocess.check_output(
            ["git", "-C", root, "ls-files", "*.py"],
            text=True,
            stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    return _filter_existing_python_paths(root, out.splitlines(), include_tests)


def _walk_python_files(root: str, include_tests: bool) -> list[str]:
    files: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not _is_excluded_dir(d, include_tests))
        for fname in sorted(filenames):
            if not fname.endswith(".py"):
                continue
            full = os.path.join(dirpath, fname)
            rel = os.path.relpath(full, root).replace("\\", "/")
            if not _is_excluded_path(rel, include_tests):
                files.append(rel)
    files.sort()
    return files


def discover_python_files(root: str, include_tests: bool = False) -> list[str]:
    """Discover .py files deterministically (git ls-files when available, else sorted walk)."""
    git_files = _discover_git_python_files(root, include_tests)
    if git_files is not None:
        return git_files
    return _walk_python_files(root, include_tests)
