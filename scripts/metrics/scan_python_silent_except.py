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
import subprocess
import sys
from typing import Iterable

METHOD_VERSION = "1.0.0"

BROAD_EXCEPTION_NAMES = frozenset({"Exception", "BaseException"})

EXPLICIT_ERROR_HELPERS = frozenset({
    "health_err",
    "alert",
    "record_error",
    "report_error",
    "emit_error",
    "_emit_stderr",
})

LOG_METHOD_NAMES = frozenset({
    "debug",
    "info",
    "warning",
    "warn",
    "error",
    "exception",
    "critical",
    "fatal",
    "log",
    "write",
    "writelines",
    "act",
    "notify",
})

LOG_FUNCTION_NAMES = frozenset({
    "print",
    "log",
    "warn",
    "error",
    "debug",
    "info",
    "warning",
})

ERROR_RESPONSE_CALLS = frozenset({
    "json_response",
    "JSONResponse",
})

ERROR_DICT_KEYS = frozenset({
    "error",
    "errors",
    "probe_error",
    "issues",
})

ERROR_COLLECTOR_TOKENS = (
    "error",
    "err",
    "fail",
    "ko",
    "finding",
    "issue",
    "tried",
    "problem",
)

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


def _iter_handler_nodes(stmts: list[ast.stmt]) -> Iterable[ast.AST]:
    """Yield AST nodes in handler statements without descending into nested defs/classes/lambdas."""
    stack: list[ast.AST] = list(stmts)
    while stack:
        node = stack.pop()
        yield node
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        stack.extend(ast.iter_child_nodes(node))


def _is_broad_handler(handler: ast.ExceptHandler) -> bool:
    if handler.type is None:
        return True
    if isinstance(handler.type, ast.Name):
        return handler.type.id in BROAD_EXCEPTION_NAMES
    if isinstance(handler.type, ast.Tuple):
        return any(
            isinstance(elt, ast.Name) and elt.id in BROAD_EXCEPTION_NAMES
            for elt in handler.type.elts
        )
    return False


def _references_name(node: ast.AST, name: str | None) -> bool:
    if not name:
        return False
    for child in ast.walk(node):
        if isinstance(child, ast.Name) and child.id == name:
            return True
    return False


def _dict_has_error_key(node: ast.AST) -> bool:
    if not isinstance(node, ast.Dict):
        return False
    for key in node.keys:
        if isinstance(key, ast.Constant) and isinstance(key.value, str):
            if key.value in ERROR_DICT_KEYS:
                return True
    return False


def _expr_contains_error_dict(node: ast.AST) -> bool:
    for child in ast.walk(node):
        if _dict_has_error_key(child):
            return True
    return False


def _call_name(call: ast.Call) -> tuple[str | None, str | None]:
    """Return (receiver_text, attr_or_func_name)."""
    if isinstance(call.func, ast.Name):
        return None, call.func.id
    if isinstance(call.func, ast.Attribute):
        try:
            receiver = ast.unparse(call.func.value)
        except Exception:
            receiver = ""
        return receiver, call.func.attr
    return None, None


def _is_error_surfacing_call(call: ast.Call, exc_name: str | None) -> bool:
    receiver, name = _call_name(call)
    if not name:
        return False

    if name in EXPLICIT_ERROR_HELPERS:
        return True
    if name in ERROR_RESPONSE_CALLS:
        return True

    if receiver is None:
        if name in LOG_FUNCTION_NAMES:
            return True
        if exc_name and _references_name(call, exc_name):
            # Passing caught exception to a callback/helper (e.g. on_error(exc))
            if any(tok in name.lower() for tok in ERROR_COLLECTOR_TOKENS):
                return True
    else:
        if name in LOG_METHOD_NAMES or name.startswith("_log") or name.startswith("log_"):
            return True
        if name in ("append", "add", "extend", "setdefault"):
            recv_lower = receiver.lower()
            if any(tok in recv_lower for tok in ERROR_COLLECTOR_TOKENS):
                return True
            if exc_name and _references_name(call, exc_name):
                return True

    return False


def _is_error_surfacing_assign(stmt: ast.AST, exc_name: str | None) -> bool:
    if isinstance(stmt, ast.Assign):
        targets = stmt.targets
        value = stmt.value
    elif isinstance(stmt, ast.AnnAssign) and stmt.value is not None:
        targets = [stmt.target]
        value = stmt.value
    else:
        return False

    if _expr_contains_error_dict(value):
        return True

    for target in targets:
        if isinstance(target, ast.Subscript):
            sl = target.slice
            if isinstance(sl, ast.Constant) and isinstance(sl.value, str) and sl.value in ERROR_DICT_KEYS:
                return True
        if isinstance(target, ast.Name) and any(tok in target.id.lower() for tok in ("error", "err")):
            if _references_name(value, exc_name):
                return True

    return False


def _is_error_surfacing_return(stmt: ast.Return, exc_name: str | None) -> bool:
    if stmt.value is None:
        return False
    if _expr_contains_error_dict(stmt.value):
        return True
    if _references_name(stmt.value, exc_name):
        return True
    if isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, str):
        if stmt.value.value.lower() == "error":
            return True
    return False


def classify_except_handler(handler: ast.ExceptHandler) -> str | None:
    """Return a silent finding kind string, or None if the handler is not silent."""
    if not _is_broad_handler(handler):
        return None

    exc_name = handler.name

    for node in _iter_handler_nodes(handler.body):
        if isinstance(node, ast.Raise):
            return None
        if isinstance(node, ast.Call) and _is_error_surfacing_call(node, exc_name):
            return None
        if isinstance(node, (ast.Assign, ast.AnnAssign)) and _is_error_surfacing_assign(node, exc_name):
            return None
        if isinstance(node, ast.Return) and _is_error_surfacing_return(node, exc_name):
            return None

    body = handler.body
    if all(
        isinstance(s, ast.Pass)
        or (isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant) and s.value.value is Ellipsis)
        for s in body
    ):
        return "python_except_pass"

    if len(body) == 1 and isinstance(body[0], ast.Return):
        val = body[0].value
        if val is None or (isinstance(val, ast.Constant) and val.value is None):
            return "python_except_return_none"
        return "python_except_return_fallback"

    if all(isinstance(s, (ast.Continue, ast.Break)) for s in body):
        return "python_except_continue"

    if all(isinstance(s, (ast.Assign, ast.AnnAssign, ast.AugAssign)) for s in body):
        return "python_except_fallback_assign"

    if any(isinstance(s, ast.Return) for s in body):
        return "python_except_return_fallback"

    return "python_except_silent_other"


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


def _is_excluded_path(rel_path: str, include_tests: bool) -> bool:
    parts = rel_path.split("/")
    for part in parts[:-1]:
        if include_tests and part in ("tests", "__tests__", "fixtures", "e2e"):
            continue
        if part in EXCLUDED_DIRS:
            return True
    if not include_tests:
        base = parts[-1]
        if base.startswith("test_") or base.endswith("_test.py"):
            return True
    return False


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

    files: list[str] = []
    for line in out.splitlines():
        rel = line.strip().replace("\\", "/")
        if not rel or _is_excluded_path(rel, include_tests):
            continue
        if not os.path.isfile(os.path.join(root, rel)):
            continue
        files.append(rel)
    files.sort()
    return files


def discover_python_files(root: str, include_tests: bool = False) -> list[str]:
    """Discover .py files deterministically (git ls-files when available, else sorted walk)."""
    git_files = _discover_git_python_files(root, include_tests)
    if git_files is not None:
        return git_files

    files: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in EXCLUDED_DIRS or (include_tests and d in ("tests", "__tests__", "fixtures", "e2e"))
        )
        for fname in sorted(filenames):
            if not fname.endswith(".py"):
                continue
            full = os.path.join(dirpath, fname)
            rel = os.path.relpath(full, root).replace("\\", "/")
            if not _is_excluded_path(rel, include_tests):
                files.append(rel)

    files.sort()
    return files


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
