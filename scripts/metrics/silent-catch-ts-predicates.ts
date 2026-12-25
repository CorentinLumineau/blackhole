/**
 * AST error-surfacing predicates for TypeScript/JavaScript silent catch classification.
 */

import ts from "typescript";

const LOG_RECEIVERS = new Set(["console", "logger", "log", "stderr", "stdout"]);
const LOG_METHODS = new Set([
  "error",
  "warn",
  "warning",
  "log",
  "info",
  "debug",
  "trace",
  "fatal",
  "write",
  "exception",
]);

const ERROR_HELPER_NAMES = new Set([
  "captureException",
  "reportError",
  "recordError",
  "logError",
  "emitError",
  "onError",
  "notifyError",
  "clientError",
  "jsonError",
  "errorResponse",
  "health_err",
  "fail",
  "die",
  "reject",
]);

const ERROR_COLLECTOR_TOKENS = ["error", "err", "fail", "issue", "problem", "finding"];
const ERROR_PROP_NAMES = new Set(["error", "errors", "err", "probe_error", "issues"]);
const RESPONSE_RECEIVERS = new Set(["Response", "NextResponse"]);
const COLLECTOR_MUTATION_METHODS = new Set(["push", "add", "set"]);

function hasErrorCollectorToken(text: string): boolean {
  const lower = text.toLowerCase();
  return ERROR_COLLECTOR_TOKENS.some((tok) => lower.includes(tok));
}

function isNestedFunctionOrClass(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isClassExpression(node)
  );
}

function subtreeReferencesName(root: ts.Node, name: string | null): boolean {
  if (!name) return false;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === name) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

function getObjectPropertyName(prop: ts.ObjectLiteralElementLike): string | null {
  if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
    return null;
  }
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) {
    return prop.name.text;
  }
  return null;
}

function hasErrorProperty(obj: ts.ObjectLiteralExpression): boolean {
  return obj.properties.some((prop) => {
    const name = getObjectPropertyName(prop);
    return name !== null && ERROR_PROP_NAMES.has(name);
  });
}

function objectLiteralHasErrorKey(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isObjectLiteralExpression(n) && hasErrorProperty(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function isLogReceiver(recvLower: string): boolean {
  return (
    LOG_RECEIVERS.has(recvLower) ||
    recvLower.endsWith(".stderr") ||
    recvLower.endsWith(".stdout") ||
    recvLower.includes("log") ||
    recvLower.includes("telemetry")
  );
}

function isResponseOrExitCall(recvText: string, methodName: string): boolean {
  return (
    (RESPONSE_RECEIVERS.has(recvText) && methodName === "json") ||
    (recvText === "process" && methodName === "exit")
  );
}

export function isLogReceiverCall(recv: string, methodName: string): boolean {
  return LOG_METHODS.has(methodName) && isLogReceiver(recv.toLowerCase());
}

export function isCollectorCall(
  call: ts.CallExpression,
  recv: string,
  methodName: string,
  catchVar: string | null,
): boolean {
  if (!COLLECTOR_MUTATION_METHODS.has(methodName)) return false;
  if (hasErrorCollectorToken(recv)) return true;
  return Boolean(catchVar && subtreeReferencesName(call, catchVar));
}

export function isSurfacingIdentifierCall(
  call: ts.CallExpression,
  expr: ts.Identifier,
  catchVar: string | null,
): boolean {
  const fnName = expr.text;
  if (ERROR_HELPER_NAMES.has(fnName)) return true;
  if (!catchVar || !subtreeReferencesName(call, catchVar)) return false;
  return hasErrorCollectorToken(fnName);
}

export function isSurfacingPropertyCall(
  call: ts.CallExpression,
  expr: ts.PropertyAccessExpression,
  catchVar: string | null,
): boolean {
  const methodName = expr.name.text;
  const recvText = expr.expression.getText();
  return (
    ERROR_HELPER_NAMES.has(methodName) ||
    isLogReceiverCall(recvText, methodName) ||
    isResponseOrExitCall(recvText, methodName) ||
    isCollectorCall(call, recvText, methodName, catchVar)
  );
}

export function isErrorSurfacingCall(call: ts.CallExpression, catchVar: string | null): boolean {
  const expr = call.expression;
  if (ts.isIdentifier(expr)) {
    return isSurfacingIdentifierCall(call, expr, catchVar);
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return isSurfacingPropertyCall(call, expr, catchVar);
  }
  return false;
}

export function isErrorSurfacingReturn(stmt: ts.ReturnStatement, catchVar: string | null): boolean {
  const expr = stmt.expression;
  if (!expr) return false;
  if (objectLiteralHasErrorKey(expr)) return true;
  return Boolean(catchVar && subtreeReferencesName(expr, catchVar));
}

export function isAssignmentStatement(stmt: ts.Statement): boolean {
  return (
    ts.isExpressionStatement(stmt) &&
    ts.isBinaryExpression(stmt.expression) &&
    stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

export function isErrorSurfacingAssignment(stmt: ts.Statement, catchVar: string | null): boolean {
  if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return false;
  if (stmt.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const { left, right } = stmt.expression;
  if (objectLiteralHasErrorKey(right)) return true;
  if (!catchVar || !hasErrorCollectorToken(left.getText())) return false;
  return subtreeReferencesName(right, catchVar);
}

function nodeSurfacesError(node: ts.Node, catchVar: string | null): boolean {
  if (ts.isThrowStatement(node)) return true;
  if (ts.isCallExpression(node)) return isErrorSurfacingCall(node, catchVar);
  if (ts.isReturnStatement(node)) return isErrorSurfacingReturn(node, catchVar);
  if (ts.isStatement(node)) return isErrorSurfacingAssignment(node, catchVar);
  return false;
}

export function catchBlockSurfacesError(
  stmts: ts.NodeArray<ts.Statement>,
  catchVar: string | null,
): boolean {
  let handled = false;
  const visit = (node: ts.Node): void => {
    if (handled) return;
    if (nodeSurfacesError(node, catchVar)) {
      handled = true;
      return;
    }
    if (isNestedFunctionOrClass(node)) {
      return;
    }
    ts.forEachChild(node, visit);
  };

  for (const stmt of stmts) {
    visit(stmt);
    if (handled) return true;
  }
  return false;
}
