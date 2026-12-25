#!/usr/bin/env python3
"""Unit tests for scripts/metrics/python_silent_except_predicates.py."""

from __future__ import annotations

import ast
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import python_silent_except_predicates as pred  # noqa: E402
import scan_python_silent_except as scanner  # noqa: E402


def _parse_handler(code: str) -> ast.ExceptHandler:
    tree = ast.parse(code)
    for node in ast.walk(tree):
        if isinstance(node, ast.ExceptHandler):
            return node
    raise AssertionError("No ExceptHandler found in snippet")


def _parse_expr(expr: str) -> ast.expr:
    node = ast.parse(expr, mode="eval").body
    return node


def _parse_stmt(stmt: str) -> ast.stmt:
    return ast.parse(stmt).body[0]


class TestBroadHandlerAndAstHelpers(unittest.TestCase):
    def test_is_broad_handler_cases(self) -> None:
        cases = [
            ("try:\n pass\nexcept:\n pass\n", True),
            ("try:\n pass\nexcept Exception:\n pass\n", True),
            ("try:\n pass\nexcept BaseException:\n pass\n", True),
            ("try:\n pass\nexcept (ValueError, Exception):\n pass\n", True),
            ("try:\n pass\nexcept ValueError:\n pass\n", False),
            ("try:\n pass\nexcept pkg.CustomError:\n pass\n", False),
        ]
        for snippet, expected in cases:
            with self.subTest(snippet=snippet):
                self.assertEqual(pred._is_broad_handler(_parse_handler(snippet)), expected)

    def test_call_name_handles_bare_attribute_and_dynamic(self) -> None:
        self.assertEqual(pred._call_name(_parse_expr("print('x')")), (None, "print"))  # type: ignore[arg-type]
        self.assertEqual(pred._call_name(_parse_expr("self.logger.warning('x')")), ("self.logger", "warning"))  # type: ignore[arg-type]
        self.assertEqual(pred._call_name(_parse_expr("get_fn()()")), (None, None))  # type: ignore[arg-type]

    def test_iter_handler_nodes_skips_nested_scopes(self) -> None:
        handler = _parse_handler(
            "try:\n pass\nexcept Exception:\n def f():\n  raise ValueError()\n class C:\n  raise RuntimeError()\n g = lambda: print(1)\n pass\n"
        )
        nodes = list(pred._iter_handler_nodes(handler.body))
        self.assertFalse(any(isinstance(n, ast.Raise) for n in nodes))
        self.assertFalse(any(isinstance(n, ast.Call) for n in nodes))


class TestErrorSurfacingCallPredicates(unittest.TestCase):
    def test_explicit_helpers_and_responses(self) -> None:
        for expr in ("health_err('a', e)", "alert('boom')", "JSONResponse({'ok': False})", "json_response({})"):
            call = _parse_expr(expr)
            assert isinstance(call, ast.Call)
            self.assertTrue(pred._is_error_surfacing_call(call, "e"), expr)

    def test_bare_calls_log_and_callback_with_exc(self) -> None:
        cases = [
            ("print('err')", None, True),
            ("on_error(exc)", "exc", True),
            ("on_error(other)", "exc", False),
            ("track(exc)", "exc", False),
            ("get_fn()()", "exc", False),
        ]
        for expr, exc_name, expected in cases:
            call = _parse_expr(expr)
            assert isinstance(call, ast.Call)
            with self.subTest(expr=expr):
                self.assertEqual(pred._is_error_surfacing_call(call, exc_name), expected)

    def test_method_calls_logging_and_collectors(self) -> None:
        cases = [
            ("logger.warning('fail')", None, True),
            ("self._log_failure('x')", None, True),
            ("self.log_event('x')", None, True),
            ("sys.stderr.write('x')", None, True),
            ("errors.append('bad')", None, True),
            ("results.setdefault('k', exc)", "exc", True),
            ("items.append('fallback')", "exc", False),
            ("items.pop(exc)", "exc", False),
        ]
        for expr, exc_name, expected in cases:
            call = _parse_expr(expr)
            assert isinstance(call, ast.Call)
            with self.subTest(expr=expr):
                self.assertEqual(pred._is_error_surfacing_call(call, exc_name), expected)


class TestErrorSurfacingAssignAndReturnPredicates(unittest.TestCase):
    def test_assign_and_ann_assign_surfacing(self) -> None:
        cases = [
            ("res = {'error': 'boom'}", None, True),
            ("res: dict = {'probe_error': 'x'}", None, True),
            ("res: dict", "exc", False),
            ("payload['errors'] = ['x']", None, True),
            ("payload['ok'] = False", None, False),
            ("last_err = str(exc)", "exc", True),
            ("last_err = 'static'", "exc", False),
            ("state = exc", "exc", False),
        ]
        for stmt_src, exc_name, expected in cases:
            with self.subTest(stmt=stmt_src):
                self.assertEqual(pred._is_error_surfacing_assign(_parse_stmt(stmt_src), exc_name), expected)

    def test_return_surfacing(self) -> None:
        cases = [
            ("return", "exc", False),
            ("return None", "exc", False),
            ("return {'issues': ['a']}", None, True),
            ("return str(exc)", "exc", True),
            ("return 'ERROR'", None, True),
            ("return 'fallback'", None, False),
        ]
        for stmt_src, exc_name, expected in cases:
            stmt = _parse_stmt(stmt_src)
            assert isinstance(stmt, ast.Return)
            with self.subTest(stmt=stmt_src):
                self.assertEqual(pred._is_error_surfacing_return(stmt, exc_name), expected)


class TestClassifyExceptHandler(unittest.TestCase):
    def test_handler_surfaces_error(self) -> None:
        self.assertTrue(pred.handler_surfaces_error(_parse_handler("try:\n work()\nexcept Exception:\n raise\n")))
        self.assertTrue(pred.handler_surfaces_error(_parse_handler("try:\n work()\nexcept Exception as e:\n print(e)\n")))
        self.assertFalse(pred.handler_surfaces_error(_parse_handler("try:\n work()\nexcept Exception:\n pass\n")))

    def test_silent_body_kinds(self) -> None:
        cases = [
            ("try:\n work()\nexcept Exception:\n pass\n", "python_except_pass"),
            ("try:\n work()\nexcept Exception:\n ...\n", "python_except_pass"),
            ("try:\n work()\nexcept Exception:\n return\n", "python_except_return_none"),
            ("try:\n work()\nexcept Exception:\n return None\n", "python_except_return_none"),
            ("try:\n work()\nexcept Exception:\n return 42\n", "python_except_return_fallback"),
            ("try:\n work()\nexcept Exception:\n continue\n", "python_except_continue"),
            ("try:\n work()\nexcept Exception:\n break\n", "python_except_continue"),
            ("try:\n work()\nexcept Exception:\n x: int = 0\n y += 1\n", "python_except_fallback_assign"),
            ("try:\n work()\nexcept Exception:\n cleanup()\n return None\n", "python_except_return_fallback"),
            ("try:\n work()\nexcept Exception:\n cleanup()\n", "python_except_silent_other"),
        ]
        for snippet, expected in cases:
            with self.subTest(expected=expected, snippet=snippet):
                self.assertEqual(scanner.classify_except_handler(_parse_handler(snippet)), expected)

    def test_non_silent_handlers_return_none(self) -> None:
        snippets = [
            "try:\n work()\nexcept ValueError:\n pass\n",
            "try:\n work()\nexcept Exception:\n raise\n",
            "try:\n work()\nexcept Exception as e:\n print(e)\n",
            "try:\n work()\nexcept Exception as e:\n err = str(e)\n",
            "try:\n work()\nexcept Exception as e:\n return e\n",
        ]
        for snippet in snippets:
            with self.subTest(snippet=snippet):
                self.assertIsNone(scanner.classify_except_handler(_parse_handler(snippet)))


if __name__ == "__main__":
    unittest.main()
