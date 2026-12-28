#!/usr/bin/env python3
"""Fixture-based unit tests for scripts/metrics/scan_python_silent_except.py."""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scan_python_silent_except as scanner  # noqa: E402


def _write_file(root: str, rel_path: str, content: str | bytes) -> str:
    full = os.path.join(root, *rel_path.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    if isinstance(content, bytes):
        with open(full, "wb") as fh:
            fh.write(content)
    else:
        with open(full, "w", encoding="utf-8") as fh:
            fh.write(content)
    return full


class TestPythonSilentExceptScanner(unittest.TestCase):
    def test_detects_silent_pass(self) -> None:
        src = """
def emit():
    try:
        do_work()
    except Exception:
        pass
"""
        findings = scanner.scan_python_source(src, "fixture/pass.py")
        self.assertEqual(findings, [{"path": "fixture/pass.py", "line": 5, "kind": "python_except_pass"}])

    def test_detects_bare_except_pass(self) -> None:
        src = """
def f():
    try:
        do_work()
    except:
        pass
"""
        findings = scanner.scan_python_source(src, "fixture/bare.py")
        self.assertEqual(findings, [{"path": "fixture/bare.py", "line": 5, "kind": "python_except_pass"}])

    def test_detects_return_none(self) -> None:
        src = """
def tzinfo(name):
    try:
        return ZoneInfo(name)
    except Exception:
        return None
"""
        findings = scanner.scan_python_source(src, "fixture/return_none.py")
        self.assertEqual(findings, [{"path": "fixture/return_none.py", "line": 5, "kind": "python_except_return_none"}])

    def test_detects_fallback_assignment(self) -> None:
        src = """
def status():
    try:
        ok = check()
    except Exception:
        ok = False
    return ok
"""
        findings = scanner.scan_python_source(src, "fixture/fallback_assign.py")
        self.assertEqual(
            findings,
            [{"path": "fixture/fallback_assign.py", "line": 5, "kind": "python_except_fallback_assign"}],
        )

    def test_detects_fallback_return(self) -> None:
        src = """
def rank():
    try:
        return compute()
    except Exception:
        return 0
"""
        findings = scanner.scan_python_source(src, "fixture/fallback_return.py")
        self.assertEqual(
            findings,
            [{"path": "fixture/fallback_return.py", "line": 5, "kind": "python_except_return_fallback"}],
        )

    def test_excludes_logged_error(self) -> None:
        src = """
def run():
    try:
        do_work()
    except Exception as e:
        log.warning("failed: %s", e)
        return None
"""
        self.assertEqual(scanner.scan_python_source(src, "fixture/logged.py"), [])

    def test_excludes_log_failure_helper(self) -> None:
        src = """
class Svc:
    def fetch(self):
        try:
            return call()
        except Exception:
            self._log_failure("fetch", "failed")
            return None
"""
        self.assertEqual(scanner.scan_python_source(src, "fixture/log_helper.py"), [])

    def test_excludes_rethrown_exception(self) -> None:
        src = """
def cleanup():
    try:
        do_work()
    except BaseException:
        cleanup_temp()
        raise
"""
        self.assertEqual(scanner.scan_python_source(src, "fixture/reraise.py"), [])

    def test_excludes_health_err_helper(self) -> None:
        src = """
def get_health(self):
    try:
        return health_ok(self.name)
    except Exception as e:
        return health_err(self.name, e)
"""
        self.assertEqual(scanner.scan_python_source(src, "fixture/health_err.py"), [])

    def test_excludes_narrow_exception_types(self) -> None:
        src = """
def parse(val):
    try:
        return int(val)
    except ValueError:
        return None
"""
        self.assertEqual(scanner.scan_python_source(src, "fixture/narrow.py"), [])

    def test_nested_raise_does_not_exempt_outer_except(self) -> None:
        src = """
def outer():
    try:
        do_work()
    except Exception:
        def inner():
            raise RuntimeError("boom")
        return None
"""
        findings = scanner.scan_python_source(src, "fixture/nested.py")
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0]["line"], 5)

    def test_detects_ellipsis_pass(self) -> None:
        src = """
def noop():
    try:
        do_work()
    except Exception:
        ...
"""
        findings = scanner.scan_python_source(src, "fixture/ellipsis.py")
        self.assertEqual(findings, [{"path": "fixture/ellipsis.py", "line": 5, "kind": "python_except_pass"}])

    def test_detects_continue_and_break(self) -> None:
        src = """
def loop(items):
    for item in items:
        try:
            process(item)
        except Exception:
            continue
    for item in items:
        try:
            process(item)
        except Exception:
            break
"""
        findings = scanner.scan_python_source(src, "fixture/continue_break.py")
        self.assertEqual(
            findings,
            [
                {"path": "fixture/continue_break.py", "line": 6, "kind": "python_except_continue"},
                {"path": "fixture/continue_break.py", "line": 11, "kind": "python_except_continue"},
            ],
        )

    def test_detects_silent_other(self) -> None:
        src = """
def run():
    try:
        do_work()
    except (ValueError, Exception):
        cleanup_cache()
"""
        findings = scanner.scan_python_source(src, "fixture/other.py")
        self.assertEqual(findings, [{"path": "fixture/other.py", "line": 5, "kind": "python_except_silent_other"}])

    def test_syntax_error_returns_empty_findings(self) -> None:
        self.assertEqual(scanner.scan_python_source("def broken(:\n    pass\n", "fixture/bad.py"), [])

    def test_excludes_error_dict_return_and_collector_append(self) -> None:
        src = """
def collect(errors):
    try:
        do_work()
    except Exception as exc:
        errors.append(str(exc))

def payload():
    try:
        return work()
    except Exception:
        return {"error": "failed"}
"""
        self.assertEqual(scanner.scan_python_source(src, "fixture/surface.py"), [])


class TestPythonFileDiscoveryAndCli(unittest.TestCase):
    SILENT_PASS = "try:\n    work()\nexcept Exception:\n    pass\n"
    CLEAN_CODE = "x = 1\n"

    def test_discover_python_files_plain_directory_walk(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _write_file(tmp, "app/mod.py", self.CLEAN_CODE)
            _write_file(tmp, "app/test_mod.py", self.CLEAN_CODE)
            _write_file(tmp, "app/mod_test.py", self.CLEAN_CODE)
            _write_file(tmp, "tests/helper.py", self.CLEAN_CODE)
            _write_file(tmp, "node_modules/pkg/ignored.py", self.CLEAN_CODE)
            _write_file(tmp, "dist/bundled.py", self.CLEAN_CODE)
            _write_file(tmp, "app/readme.txt", "not python")

            self.assertEqual(scanner.discover_python_files(tmp, include_tests=False), ["app/mod.py"])
            self.assertEqual(
                scanner.discover_python_files(tmp, include_tests=True),
                ["app/mod.py", "app/mod_test.py", "app/test_mod.py", "tests/helper.py"],
            )

    def test_discover_python_files_git_repo_tracked_deleted_and_untracked(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "init", "-q"], cwd=tmp, check=True)
            _write_file(tmp, "src/b.py", self.CLEAN_CODE)
            _write_file(tmp, "src/a.py", self.CLEAN_CODE)
            _write_file(tmp, "src/deleted.py", self.CLEAN_CODE)
            _write_file(tmp, "tests/test_a.py", self.CLEAN_CODE)
            _write_file(tmp, "vendor/dep.py", self.CLEAN_CODE)
            subprocess.run(["git", "add", "."], cwd=tmp, check=True)
            # Remove a tracked file from disk and add an untracked file
            os.remove(os.path.join(tmp, "src", "deleted.py"))
            _write_file(tmp, "src/untracked.py", self.CLEAN_CODE)

            self.assertEqual(scanner.discover_python_files(tmp, include_tests=False), ["src/a.py", "src/b.py"])
            self.assertEqual(
                scanner.discover_python_files(tmp, include_tests=True),
                ["src/a.py", "src/b.py", "tests/test_a.py"],
            )

    def test_discover_python_files_falls_back_to_walk_when_git_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            os.mkdir(os.path.join(tmp, ".git"))
            _write_file(tmp, "pkg/worker.py", self.CLEAN_CODE)
            with mock.patch.object(
                scanner.subprocess,
                "check_output",
                side_effect=subprocess.CalledProcessError(128, ["git"]),
            ):
                self.assertEqual(scanner.discover_python_files(tmp), ["pkg/worker.py"])

    def test_scan_files_sorts_skips_missing_and_handles_non_utf8(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _write_file(tmp, "z/last.py", self.SILENT_PASS)
            _write_file(tmp, "a/first.py", b"# \xff\xfe non-utf8 comment\n" + self.SILENT_PASS.encode("utf-8"))

            findings = scanner.scan_files(tmp, ["z/last.py", "missing/file.py", "a/first.py"])
            self.assertEqual(
                findings,
                [
                    {"path": "a/first.py", "line": 4, "kind": "python_except_pass"},
                    {"path": "z/last.py", "line": 3, "kind": "python_except_pass"},
                ],
            )

    def test_main_root_and_include_tests(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _write_file(tmp, "src/app.py", self.SILENT_PASS)
            _write_file(tmp, "tests/test_app.py", self.SILENT_PASS)

            buf = io.StringIO()
            with mock.patch.object(sys, "stdout", buf):
                rc = scanner.main(["--root", tmp])
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertEqual(payload["method_version"], scanner.METHOD_VERSION)
            self.assertEqual(payload["findings"], [{"path": "src/app.py", "line": 3, "kind": "python_except_pass"}])

            buf_all = io.StringIO()
            with mock.patch.object(sys, "stdout", buf_all):
                rc_all = scanner.main(["--root", tmp, "--include-tests"])
            self.assertEqual(rc_all, 0)
            payload_all = json.loads(buf_all.getvalue())
            self.assertEqual(
                [item["path"] for item in payload_all["findings"]],
                ["src/app.py", "tests/test_app.py"],
            )

    def test_main_stdin_files_normalizes_paths_and_ignores_blank_lines(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _write_file(tmp, "pkg/one.py", self.SILENT_PASS)
            _write_file(tmp, "pkg/two.py", self.CLEAN_CODE)

            stdin_buf = io.StringIO("\n  pkg\\one.py \n\npkg/two.py\n")
            stdout_buf = io.StringIO()
            with mock.patch.object(sys, "stdin", stdin_buf), mock.patch.object(sys, "stdout", stdout_buf):
                rc = scanner.main(["--root", tmp, "--stdin-files"])
            self.assertEqual(rc, 0)
            payload = json.loads(stdout_buf.getvalue())
            self.assertEqual(payload["findings"], [{"path": "pkg/one.py", "line": 3, "kind": "python_except_pass"}])


if __name__ == "__main__":
    unittest.main()
