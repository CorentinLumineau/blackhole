#!/usr/bin/env python3
"""Fixture-based unit tests for scripts/metrics/scan_python_silent_except.py."""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scan_python_silent_except as scanner  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
