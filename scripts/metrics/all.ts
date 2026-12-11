#!/usr/bin/env bun
/**
 * Runs all deterministic AST metrics for CorentinLumineau/blackhole and emits a canonical JSON envelope.
 */

import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { parseFlags } from "../lib/argv-flags.ts";
import { measureSilentCatch, REPO_NAME } from "./silent-catch.ts";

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

export function runAllMetrics(root: string = process.cwd()) {
  const resolved = path.resolve(root);
  const silentCatch = measureSilentCatch({ root: resolved });

  return {
    repo: REPO_NAME,
    commit_sha: getCommitSha(resolved),
    metrics: {
      [silentCatch.metric_id]: silentCatch,
    },
  };
}

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const root = typeof flags.root === "string" ? flags.root : process.cwd();
  process.stdout.write(JSON.stringify(runAllMetrics(root), null, 2) + "\n");
}
