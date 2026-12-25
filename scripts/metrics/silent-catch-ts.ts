/**
 * TypeScript/JavaScript AST classifier for silent catch clauses.
 */

import * as path from "node:path";
import ts from "typescript";
import { asciiCompare } from "./repo-files.ts";
import { catchBlockSurfacesError, isAssignmentStatement } from "./silent-catch-ts-predicates.ts";

export interface MetricFinding {
  path: string;
  line: number;
  kind: string;
}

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

function getCatchVarName(catchClause: ts.CatchClause): string | null {
  const decl = catchClause.variableDeclaration;
  if (!decl) return null;
  if (ts.isIdentifier(decl.name)) return decl.name.text;
  return null;
}

function isNullishReturn(stmt: ts.ReturnStatement): boolean {
  const expr = stmt.expression;
  if (!expr) return true;
  if (expr.kind === ts.SyntaxKind.NullKeyword) return true;
  return ts.isIdentifier(expr) && expr.text === "undefined";
}

function classifySilentCatchBody(stmts: ts.NodeArray<ts.Statement>): string {
  if (stmts.length === 1 && ts.isReturnStatement(stmts[0])) {
    return isNullishReturn(stmts[0]) ? "ts_catch_return_null" : "ts_catch_return_fallback";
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

export function classifyCatchClause(catchClause: ts.CatchClause): string | null {
  const stmts = catchClause.block.statements;
  if (stmts.length === 0) {
    return "ts_catch_empty";
  }

  const catchVar = getCatchVarName(catchClause);
  if (catchBlockSurfacesError(stmts, catchVar)) {
    return null;
  }

  return classifySilentCatchBody(stmts);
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
