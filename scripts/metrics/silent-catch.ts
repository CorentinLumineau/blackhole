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
import { fileURLToPath } from "node:url";
import { parseFlags } from "../lib/argv-flags.ts";
import { asciiCompare, discoverFiles, getCommitSha } from "./repo-files.ts";
import {
  classifyCatchClause,
  scanTypeScriptSource,
  sortFindings,
  type MetricFinding,
} from "./silent-catch-ts.ts";

export { classifyCatchClause, scanTypeScriptSource, sortFindings, type MetricFinding };

export const METRIC_ID = "silent-error-catch-blocks";
export const REPO_NAME = "CorentinLumineau/blackhole";
export const METHOD_VERSION = "1.0.0";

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

export function pythonScannerPath(moduleUrl: string = import.meta.url): string {
  return path.resolve(
    path.dirname(fileURLToPath(moduleUrl)),
    "scan_python_silent_except.py",
  );
}

function runPythonScanner(root: string, pyFiles: string[]): MetricFinding[] {
  if (pyFiles.length === 0) return [];
  const scriptPath = pythonScannerPath();
  const out = execFileSync("python3", ["-B", scriptPath, "--root", root, "--stdin-files"], {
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
