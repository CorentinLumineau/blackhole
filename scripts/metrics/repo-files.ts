/**
 * Deterministic repository file discovery and git HEAD helpers for metric runners.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";

export const TS_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

export const EXCLUDED_DIRS = new Set([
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
  "skills",
]);

export function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function isExcludedPath(relPath: string, includeTests: boolean): boolean {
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

export function discoverFiles(root: string, includeTests: boolean): { tsFiles: string[]; pyFiles: string[] } {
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

export function getCommitSha(root: string): string {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}
