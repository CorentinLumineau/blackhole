import { describe, expect, test } from "bun:test";
import ts from "typescript";
import {
  catchBlockSurfacesError,
  isAssignmentStatement,
  isCollectorCall,
  isErrorSurfacingAssignment,
  isErrorSurfacingCall,
  isErrorSurfacingReturn,
  isLogReceiverCall,
  isSurfacingIdentifierCall,
  isSurfacingPropertyCall,
} from "./silent-catch-ts-predicates.ts";

function parseStatement(source: string): ts.Statement {
  const sf = ts.createSourceFile("snippet.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const stmt = sf.statements[0];
  if (!stmt) throw new Error(`No statement parsed from: ${source}`);
  return stmt;
}

function parseCall(exprSource: string): ts.CallExpression {
  const stmt = parseStatement(`${exprSource};`);
  if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) {
    throw new Error(`Expected call expression: ${exprSource}`);
  }
  return stmt.expression;
}

function parseReturn(returnSource: string): ts.ReturnStatement {
  const fn = parseStatement(`function f() { ${returnSource} }`);
  if (!ts.isFunctionDeclaration(fn) || !fn.body) {
    throw new Error("Expected function declaration");
  }
  const stmt = fn.body.statements[0];
  if (!stmt || !ts.isReturnStatement(stmt)) {
    throw new Error(`Expected return statement: ${returnSource}`);
  }
  return stmt;
}

function parseCatchStatements(catchBody: string): ts.NodeArray<ts.Statement> {
  const sf = ts.createSourceFile(
    "snippet.ts",
    `function f() { try { work(); } catch (e) { ${catchBody} } }`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let found: ts.CatchClause | null = null;
  const visit = (node: ts.Node): void => {
    if (ts.isCatchClause(node)) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!found) throw new Error("No catch clause found");
  return (found as ts.CatchClause).block.statements;
}

describe("isLogReceiverCall", () => {
  test.each([
    ["console", "error", true],
    ["CONSOLE", "warn", true],
    ["logger", "info", true],
    ["process.stderr", "write", true],
    ["process.stdout", "write", true],
    ["this.auditLog", "debug", true],
    ["appTelemetry", "exception", true],
    ["console", "time", false],
    ["queue", "error", false],
  ])("(%s, %s) -> %p", (recv, method, expected) => {
    expect(isLogReceiverCall(recv, method)).toBe(expected);
  });
});

describe("isCollectorCall", () => {
  test.each([
    ["errors.push('x')", "errors", "push", null, true],
    ["failedSet.add('x')", "failedSet", "add", null, true],
    ["issueMap.set('k', 1)", "issueMap", "set", null, true],
    ["rows.push(e)", "rows", "push", "e", true],
    ["rows.push('static')", "rows", "push", "e", false],
    ["errors.pop()", "errors", "pop", "e", false],
  ])("%s -> %p", (expr, recv, method, catchVar, expected) => {
    expect(isCollectorCall(parseCall(expr), recv, method, catchVar)).toBe(expected);
  });
});

describe("isSurfacingIdentifierCall & isSurfacingPropertyCall & isErrorSurfacingCall", () => {
  test.each([
    ["captureException(1)", null, true],
    ["reject(e)", "e", true],
    ["recordFailure(e)", "e", true],
    ["recordFailure('static')", "e", false],
    ["track(e)", "e", false],
  ])("identifier call %s (catchVar=%p) -> %p", (expr, catchVar, expected) => {
    const call = parseCall(expr);
    expect(ts.isIdentifier(call.expression)).toBe(true);
    expect(isSurfacingIdentifierCall(call, call.expression as ts.Identifier, catchVar)).toBe(expected);
    expect(isErrorSurfacingCall(call, catchVar)).toBe(expected);
  });

  test.each([
    ["sentry.captureException(1)", null, true],
    ["Response.json({ ok: false })", null, true],
    ["NextResponse.json({ ok: false })", null, true],
    ["response.json({ ok: false })", null, false],
    ["process.exit(1)", null, true],
    ["worker.exit(1)", null, false],
    ["this.logger.warn(e)", "e", true],
    ["findings.add('bad')", null, true],
    ["cache.set('k', e)", "e", true],
    ["cache.set('k', 1)", "e", false],
  ])("property call %s (catchVar=%p) -> %p", (expr, catchVar, expected) => {
    const call = parseCall(expr);
    expect(ts.isPropertyAccessExpression(call.expression)).toBe(true);
    expect(
      isSurfacingPropertyCall(call, call.expression as ts.PropertyAccessExpression, catchVar),
    ).toBe(expected);
    expect(isErrorSurfacingCall(call, catchVar)).toBe(expected);
  });

  test("returns false for dynamic calls whose callee is neither identifier nor property access", () => {
    expect(isErrorSurfacingCall(parseCall("getHandler()(e)"), "e")).toBe(false);
  });
});

describe("isErrorSurfacingReturn", () => {
  test.each([
    ["return;", "e", false],
    ["return null;", "e", false],
    ["return { ok: false, error: 'boom' };", null, true],
    ["return { 'probe_error': 1 };", null, true],
    ["return { issues };", null, true],
    ["return { ok: false, [key]: 1 };", null, false],
    ["return String(e);", "e", true],
    ["return 'fallback';", "e", false],
  ])("%s (catchVar=%p) -> %p", (src, catchVar, expected) => {
    expect(isErrorSurfacingReturn(parseReturn(src), catchVar)).toBe(expected);
  });
});

describe("isAssignmentStatement & isErrorSurfacingAssignment", () => {
  test("recognizes plain equals assignments and excludes compound assignments", () => {
    expect(isAssignmentStatement(parseStatement("ok = false;"))).toBe(true);
    expect(isAssignmentStatement(parseStatement("count += 1;"))).toBe(false);
    expect(isAssignmentStatement(parseStatement("const ok = false;"))).toBe(false);
  });

  test.each([
    ["state = { error: true };", null, true],
    ["lastError = e;", "e", true],
    ["lastError = 'static';", "e", false],
    ["state = e;", "e", false],
    ["lastError += e;", "e", false],
  ])("%s (catchVar=%p) -> %p", (src, catchVar, expected) => {
    expect(isErrorSurfacingAssignment(parseStatement(src), catchVar)).toBe(expected);
  });
});

describe("catchBlockSurfacesError", () => {
  test("detects throws, nested surfacing calls, returns, and assignments while skipping nested scopes", () => {
    expect(catchBlockSurfacesError(parseCatchStatements("throw e;"), "e")).toBe(true);
    expect(catchBlockSurfacesError(parseCatchStatements("if (x) { console.error(e); }"), "e")).toBe(true);
    expect(catchBlockSurfacesError(parseCatchStatements("return { err: 1 };"), "e")).toBe(true);
    expect(catchBlockSurfacesError(parseCatchStatements("lastErr = e;"), "e")).toBe(true);
    expect(
      catchBlockSurfacesError(
        parseCatchStatements(
          "const fn = () => { throw e; }; function g() { console.error(e); } class C { m() { throw e; } }",
        ),
        "e",
      ),
    ).toBe(false);
  });
});
