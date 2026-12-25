"""AST error-surfacing and broad-handler predicates for Python silent-except scanning."""

from __future__ import annotations

import ast
from typing import Iterable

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

_COLLECTOR_MUTATOR_METHODS = frozenset({"append", "add", "extend", "setdefault"})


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


def _contains_collector_token(text: str) -> bool:
    lowered = text.lower()
    return any(tok in lowered for tok in ERROR_COLLECTOR_TOKENS)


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


def _is_log_method_name(name: str) -> bool:
    return name in LOG_METHOD_NAMES or name.startswith("_log") or name.startswith("log_")


def _is_bare_error_call(call: ast.Call, name: str, exc_name: str | None) -> bool:
    if name in LOG_FUNCTION_NAMES:
        return True
    if not (exc_name and _references_name(call, exc_name)):
        return False
    # Passing caught exception to a callback/helper (e.g. on_error(exc))
    return _contains_collector_token(name)


def _is_method_error_call(
    call: ast.Call,
    receiver: str,
    name: str,
    exc_name: str | None,
) -> bool:
    if _is_log_method_name(name):
        return True
    if name not in _COLLECTOR_MUTATOR_METHODS:
        return False
    if _contains_collector_token(receiver):
        return True
    return bool(exc_name and _references_name(call, exc_name))


def _is_error_surfacing_call(call: ast.Call, exc_name: str | None) -> bool:
    receiver, name = _call_name(call)
    if not name:
        return False
    if name in EXPLICIT_ERROR_HELPERS or name in ERROR_RESPONSE_CALLS:
        return True
    if receiver is None:
        return _is_bare_error_call(call, name, exc_name)
    return _is_method_error_call(call, receiver, name, exc_name)


def _extract_assign_parts(stmt: ast.AST) -> tuple[list[ast.expr], ast.expr] | None:
    if isinstance(stmt, ast.Assign):
        return stmt.targets, stmt.value
    if isinstance(stmt, ast.AnnAssign) and stmt.value is not None:
        return [stmt.target], stmt.value
    return None


def _is_error_subscript_target(target: ast.AST) -> bool:
    if not isinstance(target, ast.Subscript):
        return False
    sl = target.slice
    return isinstance(sl, ast.Constant) and isinstance(sl.value, str) and sl.value in ERROR_DICT_KEYS


def _is_error_name_target(target: ast.AST, value: ast.expr, exc_name: str | None) -> bool:
    if not isinstance(target, ast.Name):
        return False
    lowered = target.id.lower()
    if "error" not in lowered and "err" not in lowered:
        return False
    return _references_name(value, exc_name)


def _is_error_surfacing_assign(stmt: ast.AST, exc_name: str | None) -> bool:
    parts = _extract_assign_parts(stmt)
    if parts is None:
        return False
    targets, value = parts
    if _expr_contains_error_dict(value):
        return True
    return any(
        _is_error_subscript_target(target) or _is_error_name_target(target, value, exc_name)
        for target in targets
    )


def _is_error_surfacing_return(stmt: ast.Return, exc_name: str | None) -> bool:
    if stmt.value is None:
        return False
    if _expr_contains_error_dict(stmt.value) or _references_name(stmt.value, exc_name):
        return True
    val = stmt.value
    return isinstance(val, ast.Constant) and isinstance(val.value, str) and val.value.lower() == "error"


def _node_surfaces_error(node: ast.AST, exc_name: str | None) -> bool:
    if isinstance(node, ast.Raise):
        return True
    if isinstance(node, ast.Call):
        return _is_error_surfacing_call(node, exc_name)
    if isinstance(node, (ast.Assign, ast.AnnAssign)):
        return _is_error_surfacing_assign(node, exc_name)
    if isinstance(node, ast.Return):
        return _is_error_surfacing_return(node, exc_name)
    return False


def handler_surfaces_error(handler: ast.ExceptHandler) -> bool:
    """Return True if any AST node inside the handler body surfaces the caught error."""
    exc_name = handler.name
    return any(_node_surfaces_error(node, exc_name) for node in _iter_handler_nodes(handler.body))
