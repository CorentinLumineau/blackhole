/**
 * TypeScript/JavaScript AST classifier for silent catch clauses.
 */

import * as path from "node:path";
import ts from "typescript";
import { asciiCompare } from "./repo-files.ts";

export interface MetricFinding {
  path: string;
  line: number;
  kind: string;
}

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

export function sortFindings(findings: MetricFinding[]): MetricFinding[] {
  return [...findings].sort((a, b) => {
    const pathCmp = asciiCompare(a.path, b.path);
    if (pathCmp !== 0) return pathCmp;
    if (a.line !== b.line) return a.line - b.line;
    return asciiCompare(a.kind, b.kind);
  });
}

function scriptKindFor(relPath: string): ts.ScriptKind {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx") return ts.ScriptKind.JSX;
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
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

function getCatchVarName(catchClause: ts.CatchClause): string | null {
  const decl = catchClause.variableDeclaration;
  if (!decl) return null;
  if (ts.isIdentifier(decl.name)) return decl.name.text;
  return null;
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

function objectLiteralHasErrorKey(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isObjectLiteralExpression(n)) {
      for (const prop of n.properties) {
        if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
          const propName = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : "";
          if (ERROR_PROP_NAMES.has(propName)) {
            found = true;
            return;
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function isErrorSurfacingCall(call: ts.CallExpression, catchVar: string | null): boolean {
  const expr = call.expression;

  if (ts.isIdentifier(expr)) {
    const fnName = expr.text;
    if (ERROR_HELPER_NAMES.has(fnName)) return true;
    if (catchVar && subtreeReferencesName(call, catchVar)) {
      const lower = fnName.toLowerCase();
      if (ERROR_COLLECTOR_TOKENS.some((tok) => lower.includes(tok))) return true;
    }
    return false;
  }

  if (ts.isPropertyAccessExpression(expr)) {
    const methodName = expr.name.text;
    const recvText = expr.expression.getText();
    const recvLower = recvText.toLowerCase();

    if (ERROR_HELPER_NAMES.has(methodName)) return true;

    if (
      (LOG_RECEIVERS.has(recvLower) || recvLower.endsWith(".stderr") || recvLower.endsWith(".stdout")) &&
      LOG_METHODS.has(methodName)
    ) {
      return true;
    }

    if ((recvText === "Response" || recvText === "NextResponse") && methodName === "json") {
      return true;
    }

    if (recvText === "process" && methodName === "exit") {
      return true;
    }

    if (methodName === "push" || methodName === "add" || methodName === "set") {
      if (ERROR_COLLECTOR_TOKENS.some((tok) => recvLower.includes(tok))) return true;
      if (catchVar && subtreeReferencesName(call, catchVar)) return true;
    }

    if (LOG_METHODS.has(methodName) && (recvLower.includes("log") || recvLower.includes("telemetry"))) {
      return true;
    }
  }

  return false;
}

function isErrorSurfacingReturn(stmt: ts.ReturnStatement, catchVar: string | null): boolean {
  const expr = stmt.expression;
  if (!expr) return false;
  if (objectLiteralHasErrorKey(expr)) return true;
  if (catchVar && subtreeReferencesName(expr, catchVar)) return true;
  return false;
}

function isAssignmentStatement(stmt: ts.Statement): boolean {
  if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
    return stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  }
  return false;
}

function isErrorSurfacingAssignment(stmt: ts.Statement, catchVar: string | null): boolean {
  if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression)) return false;
  if (stmt.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const leftText = stmt.expression.left.getText().toLowerCase();
  const right = stmt.expression.right;
  if (objectLiteralHasErrorKey(right)) return true;
  if (ERROR_COLLECTOR_TOKENS.some((tok) => leftText.includes(tok)) && catchVar && subtreeReferencesName(right, catchVar)) {
    return true;
  }
  return false;
}

export function classifyCatchClause(catchClause: ts.CatchClause): string | null {
  const stmts = catchClause.block.statements;
  const catchVar = getCatchVarName(catchClause);

  if (stmts.length === 0) {
    return "ts_catch_empty";
  }

  let handled = false;
  const visit = (node: ts.Node): void => {
    if (handled) return;
    if (ts.isThrowStatement(node)) {
      handled = true;
      return;
    }
    if (ts.isCallExpression(node) && isErrorSurfacingCall(node, catchVar)) {
      handled = true;
      return;
    }
    if (ts.isReturnStatement(node) && isErrorSurfacingReturn(node, catchVar)) {
      handled = true;
      return;
    }
    if (ts.isStatement(node) && isErrorSurfacingAssignment(node, catchVar)) {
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
    if (handled) return null;
  }

  if (stmts.length === 1 && ts.isReturnStatement(stmts[0])) {
    const expr = stmts[0].expression;
    if (
      !expr ||
      expr.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(expr) && expr.text === "undefined")
    ) {
      return "ts_catch_return_null";
    }
    return "ts_catch_return_fallback";
  }

  if (stmts.every((s) => ts.isContinueStatement(s) || ts.isBreakStatement(s))) {
    return "ts_catch_continue";
  }

  if (stmts.every((s) => isAssignmentStatement(s))) {
    return "ts_catch_fallback_assign";
  }

  if (stmts.some((s) => ts.isReturnStatement(s))) {
    return "ts_catch_return_fallback";
  }

  return "ts_catch_silent_other";
}

export function scanTypeScriptSource(source: string, relPath: string): MetricFinding[] {
  const sourceFile = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(relPath),
  );

  const findings: MetricFinding[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCatchClause(node)) {
      const kind = classifyCatchClause(node);
      if (kind !== null) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        findings.push({
          path: relPath,
          line: line + 1,
          kind,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return sortFindings(findings);
}
