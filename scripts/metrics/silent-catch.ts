#!/usr/bin/env bun
/**
 * Deterministic AST metric runner for `silent-error-catch-blocks` in CorentinLumineau/blackhole.
 *
 * Parses TypeScript/JavaScript files with the TypeScript Compiler API under Bun and
 * delegates Python files to `scripts/metrics/scan_python_silent_except.py` (stdlib `ast`).
 *
 * Usage:
 *   bun run scripts/metrics/silent-catch.ts [--root <dir>] [--include-tests]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import ts from "typescript";
import { parseFlags } from "../lib/argv-flags.ts";

export const METRIC_ID = "silent-error-catch-blocks";
export const REPO_NAME = "CorentinLumineau/blackhole";
export const METHOD_VERSION = "1.0.0";

export interface MetricFinding {
  path: string;
  line: number;
  kind: string;
}

export interface SilentCatchReport {
  metric_id: string;
  repo: string;
  commit_sha: string;
  method_version: string;
  value: number;
  breakdown: {
    typescript: number;
    python: number;
    by_kind: Record<string, number>;
  };
  findings: MetricFinding[];
}

const TS_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

const EXCLUDED_DIRS = new Set([
  ".git",
  ".next",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "coverage",
  "fixtures",
  "__tests__",
  "tests",
  "e2e",
  "plugins",
  ".agents",
  ".claude",
  ".cursor",
  ".blackhole",
  "codex-skills",
  "skills",
]);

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

function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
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

function isExcludedPath(relPath: string, includeTests: boolean): boolean {
  const parts = relPath.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (includeTests && (part === "tests" || part === "__tests__" || part === "fixtures" || part === "e2e")) {
      continue;
    }
    if (EXCLUDED_DIRS.has(part)) return true;
  }
  const base = parts[parts.length - 1];
  if (base.endsWith(".d.ts") || base.endsWith(".min.js")) return true;
  if (!includeTests) {
    if (
      base.includes(".test.") ||
      base.includes(".spec.") ||
      base.startsWith("test_") ||
      base.endsWith("_test.py")
    ) {
      return true;
    }
  }
  return false;
}

function discoverFiles(root: string, includeTests: boolean): { tsFiles: string[]; pyFiles: string[] } {
  const allPaths: string[] = [];
  const gitDir = path.join(root, ".git");
  let usedGit = false;

  if (fs.existsSync(gitDir)) {
    try {
      const out = execFileSync("git", ["-C", root, "ls-files"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      usedGit = true;
      for (const line of out.split("\n")) {
        const rel = line.trim().replaceAll("\\", "/");
        if (!rel || isExcludedPath(rel, includeTests)) continue;
        if (fs.existsSync(path.join(root, rel))) {
          allPaths.push(rel);
        }
      }
    } catch {
      usedGit = false;
    }
  }

  if (!usedGit) {
    const walk = (dir: string): void => {
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => asciiCompare(a.name, b.name));
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full).replaceAll("\\", "/");
        if (entry.isDirectory()) {
          if (
            EXCLUDED_DIRS.has(entry.name) &&
            !(includeTests && (entry.name === "tests" || entry.name === "__tests__" || entry.name === "fixtures" || entry.name === "e2e"))
          ) {
            continue;
          }
          walk(full);
        } else if (entry.isFile() && !isExcludedPath(rel, includeTests)) {
          allPaths.push(rel);
        }
      }
    };
    walk(root);
  }

  allPaths.sort(asciiCompare);

  const tsFiles: string[] = [];
  const pyFiles: string[] = [];
  for (const rel of allPaths) {
    const ext = path.extname(rel).toLowerCase();
    if (TS_EXTENSIONS.has(ext)) tsFiles.push(rel);
    else if (ext === ".py") pyFiles.push(rel);
  }
  return { tsFiles, pyFiles };
}

function getCommitSha(root: string): string {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function runPythonScanner(root: string, pyFiles: string[]): MetricFinding[] {
  if (pyFiles.length === 0) return [];
  const scriptPath = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    "scan_python_silent_except.py",
  );
  const out = execFileSync("python3", [scriptPath, "--root", root, "--stdin-files"], {
    input: pyFiles.join("\n") + "\n",
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const parsed = JSON.parse(out) as { findings: MetricFinding[] };
  return parsed.findings ?? [];
}

export function measureSilentCatch(options: {
  root?: string;
  includeTests?: boolean;
  repo?: string;
} = {}): SilentCatchReport {
  const root = path.resolve(options.root ?? process.cwd());
  const includeTests = Boolean(options.includeTests);
  const { tsFiles, pyFiles } = discoverFiles(root, includeTests);

  const tsFindings: MetricFinding[] = [];
  for (const rel of tsFiles) {
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    tsFindings.push(...scanTypeScriptSource(source, rel));
  }

  const pyFindings = runPythonScanner(root, pyFiles);
  const findings = sortFindings([...tsFindings, ...pyFindings]);

  const byKindUnsorted: Record<string, number> = {};
  for (const finding of findings) {
    byKindUnsorted[finding.kind] = (byKindUnsorted[finding.kind] ?? 0) + 1;
  }
  const byKind: Record<string, number> = {};
  for (const key of Object.keys(byKindUnsorted).sort(asciiCompare)) {
    byKind[key] = byKindUnsorted[key];
  }

  return {
    metric_id: METRIC_ID,
    repo: options.repo ?? REPO_NAME,
    commit_sha: getCommitSha(root),
    method_version: METHOD_VERSION,
    value: findings.length,
    breakdown: {
      typescript: tsFindings.length,
      python: pyFindings.length,
      by_kind: byKind,
    },
    findings,
  };
}

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const root = typeof flags.root === "string" ? flags.root : process.cwd();
  const includeTests = flags["include-tests"] === true;
  const report = measureSilentCatch({ root, includeTests });
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}
