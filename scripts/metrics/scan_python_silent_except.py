#!/usr/bin/env python3
"""Deterministic Python AST scanner for silent broad `except` handlers.

Method version: 1.0.0

Classification rules:
  1. Broad handlers only: bare `except:`, `except Exception`, `except BaseException`,
     or a tuple containing `Exception` or `BaseException`.
  2. Excluded (NOT silent):
     - Re-raises an exception (`raise`) in the handler body (excluding nested defs/classes).
     - Invokes an explicit error helper (`health_err`, `alert`, `record_error`,
       `report_error`, `emit_error`, `_emit_stderr`).
     - Logs, prints, or emits diagnostics (e.g. `log.warning`, `logger.exception`,
       `sys.stderr.write`, `print`, `self.act`, `notify`).
     - Appends/records into an error collector (e.g. `errors.append`, `ko.append`,
       `findings.append`, `tried.append`) or invokes a callback passing the caught
       exception variable.
     - Surfaces an explicit error payload: returns `json_response`/`JSONResponse`,
       returns a dict containing an error key (`error`, `errors`, `probe_error`, `issues`),
       returns the caught exception variable, or assigns an error payload using the
       caught exception variable.
  3. Included (silent) kinds:
     - `python_except_pass`: body is solely `pass` (or `...`).
     - `python_except_return_none`: body is solely `return` or `return None`.
     - `python_except_continue`: body is solely `continue` or `break`.
     - `python_except_fallback_assign`: body only assigns fallback values.
     - `python_except_return_fallback`: body returns a non-None fallback value.
     - `python_except_silent_other`: any other broad handler without error surfacing.
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import subprocess  # noqa: F401 - re-exported for callers/tests patching scanner.subprocess
import sys
from typing import Callable

if __package__:
    from . import python_silent_except_discovery as _discovery
    from . import python_silent_except_predicates as _predicates
else:
    import python_silent_except_discovery as _discovery
    import python_silent_except_predicates as _predicates

METHOD_VERSION = "1.0.0"

BROAD_EXCEPTION_NAMES = _predicates.BROAD_EXCEPTION_NAMES
EXPLICIT_ERROR_HELPERS = _predicates.EXPLICIT_ERROR_HELPERS
LOG_METHOD_NAMES = _predicates.LOG_METHOD_NAMES
LOG_FUNCTION_NAMES = _predicates.LOG_FUNCTION_NAMES
ERROR_RESPONSE_CALLS = _predicates.ERROR_RESPONSE_CALLS
ERROR_DICT_KEYS = _predicates.ERROR_DICT_KEYS
ERROR_COLLECTOR_TOKENS = _predicates.ERROR_COLLECTOR_TOKENS
EXCLUDED_DIRS = _discovery.EXCLUDED_DIRS

_iter_handler_nodes = _predicates._iter_handler_nodes
_is_broad_handler = _predicates._is_broad_handler
_references_name = _predicates._references_name
_dict_has_error_key = _predicates._dict_has_error_key
_expr_contains_error_dict = _predicates._expr_contains_error_dict
_call_name = _predicates._call_name
_is_error_surfacing_call = _predicates._is_error_surfacing_call
_is_error_surfacing_assign = _predicates._is_error_surfacing_assign
_is_error_surfacing_return = _predicates._is_error_surfacing_return
_is_excluded_path = _discovery._is_excluded_path
_discover_git_python_files = _discovery._discover_git_python_files
discover_python_files = _discovery.discover_python_files

__all__ = [
    "METHOD_VERSION",
    "BROAD_EXCEPTION_NAMES",
    "EXPLICIT_ERROR_HELPERS",
    "LOG_METHOD_NAMES",
    "LOG_FUNCTION_NAMES",
    "ERROR_RESPONSE_CALLS",
    "ERROR_DICT_KEYS",
    "ERROR_COLLECTOR_TOKENS",
    "EXCLUDED_DIRS",
    "classify_except_handler",
    "scan_python_source",
    "discover_python_files",
    "scan_files",
    "main",
]


def _is_pass_or_ellipsis(stmt: ast.stmt) -> bool:
    if isinstance(stmt, ast.Pass):
        return True
    return isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant) and stmt.value.value is Ellipsis


def _is_return_none_stmt(stmt: ast.stmt) -> bool:
    if not isinstance(stmt, ast.Return):
        return False
    val = stmt.value
    return val is None or (isinstance(val, ast.Constant) and val.value is None)


def _classify_single_return(body: list[ast.stmt]) -> str | None:
    if len(body) != 1 or not isinstance(body[0], ast.Return):
        return None
    if _is_return_none_stmt(body[0]):
        return "python_except_return_none"
    return "python_except_return_fallback"


def _is_pass_body(body: list[ast.stmt]) -> bool:
    return all(_is_pass_or_ellipsis(s) for s in body)


def _is_continue_body(body: list[ast.stmt]) -> bool:
    return all(isinstance(s, (ast.Continue, ast.Break)) for s in body)


def _is_fallback_assign_body(body: list[ast.stmt]) -> bool:
    return all(isinstance(s, (ast.Assign, ast.AnnAssign, ast.AugAssign)) for s in body)


def _has_any_return(body: list[ast.stmt]) -> bool:
    return any(isinstance(s, ast.Return) for s in body)


_SILENT_BODY_RULES: tuple[tuple[Callable[[list[ast.stmt]], bool], str], ...] = (
    (_is_continue_body, "python_except_continue"),
    (_is_fallback_assign_body, "python_except_fallback_assign"),
    (_has_any_return, "python_except_return_fallback"),
)


def _classify_silent_body(body: list[ast.stmt]) -> str:
    if _is_pass_body(body):
        return "python_except_pass"
    single_return = _classify_single_return(body)
    if single_return is not None:
        return single_return
    for predicate, kind in _SILENT_BODY_RULES:
        if predicate(body):
            return kind
    return "python_except_silent_other"


def classify_except_handler(handler: ast.ExceptHandler) -> str | None:
    """Return a silent finding kind string, or None if the handler is not silent."""
    if not _is_broad_handler(handler):
        return None
    if _predicates.handler_surfaces_error(handler):
        return None
    return _classify_silent_body(handler.body)


def scan_python_source(source: str, rel_path: str) -> list[dict[str, object]]:
    """Parse Python source with stdlib ast and return sorted findings."""
    try:
        tree = ast.parse(source, filename=rel_path)
    except SyntaxError:
        return []

    findings: list[dict[str, object]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ExceptHandler):
            kind = classify_except_handler(node)
            if kind is not None:
                findings.append({
                    "path": rel_path,
                    "line": int(node.lineno),
                    "kind": kind,
                })

    findings.sort(key=lambda item: (str(item["path"]), int(item["line"]), str(item["kind"])))
    return findings


def scan_files(root: str, rel_paths: list[str]) -> list[dict[str, object]]:
    all_findings: list[dict[str, object]] = []
    for rel in sorted(rel_paths):
        full = os.path.join(root, rel)
        if not os.path.isfile(full):
            continue
        with open(full, "r", encoding="utf-8", errors="replace") as fh:
            source = fh.read()
        all_findings.extend(scan_python_source(source, rel))
    all_findings.sort(key=lambda item: (str(item["path"]), int(item["line"]), str(item["kind"])))
    return all_findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Deterministic Python AST silent except scanner")
    parser.add_argument("--root", default=".", help="Repository or directory root to scan")
    parser.add_argument("--include-tests", action="store_true", help="Include test and fixture files")
    parser.add_argument("--stdin-files", action="store_true", help="Read relative file paths from stdin")
    args = parser.parse_args(argv)

    root = os.path.abspath(args.root)
    if args.stdin_files:
        rel_paths = [line.strip().replace("\\", "/") for line in sys.stdin if line.strip()]
    else:
        rel_paths = discover_python_files(root, include_tests=args.include_tests)

    findings = scan_files(root, rel_paths)
    sys.stdout.write(json.dumps({"method_version": METHOD_VERSION, "findings": findings}, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
