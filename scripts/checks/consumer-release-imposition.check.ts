import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { walkMdFiles } from '../lib/check-common.ts';
import { CWD_CLAUSE } from '../lib/script-invocations.ts';

// V-RELEASE-01 (ADR-063 Slice 5): consumer-facing prompt and reference prose (`src/agents/**`,
// `src/references/**`) must stay free of Blackhole-only release scripts, skill names, artifact
// directories, and release aliases so consumer repos are never steered into Blackhole's own
// maintainer release process. Generic release tooling and `scripts/release-claims.ts` remain valid.

const SWEEP_DIRS = ['src/agents', 'src/references'] as const;

const FORBIDDEN_RELEASE_RE = new RegExp(
  String.raw`\bbun\s+run\s+(?:${CWD_CLAUSE}\s+)?release(?:-cadence)?(?![\w-])|\.github\/releases\b|\b(?:prj|git)-create-release\b|(?:scripts\/(?:lib\/)?)?(?<![\w-])release(?:-cadence)?\.ts\b`,
);

/** Returns `label:line` locations where `content` embeds a Blackhole-only release imposition. */
export const findConsumerReleaseImpositions = (content: string, label: string): string[] => {
  const hits: string[] = [];
  content.split('\n').forEach((line, idx) => {
    if (FORBIDDEN_RELEASE_RE.test(line)) hits.push(`${label}:${idx + 1}`);
  });
  return hits;
};

const readRelFile = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/** Sweeps `sweepDirs` for forbidden Blackhole release impositions, failing closed on empty/missing dirs. */
export const checkConsumerReleaseImposition = (
  sweepDirs: readonly string[] = SWEEP_DIRS,
  listMdFiles: (dir: string) => string[] = walkMdFiles,
  readFile: (rel: string) => string = readRelFile,
): CheckResult => {
  const violations: string[] = [];
  for (const dir of sweepDirs) {
    const files = listMdFiles(dir);
    if (files.length === 0) {
      return { id: 'V-RELEASE-01', ok: false, detail: `sweep dir ${dir} is missing or has no .md files` };
    }
    for (const file of files) {
      violations.push(...findConsumerReleaseImpositions(readFile(file), file));
    }
  }
  if (violations.length) return { id: 'V-RELEASE-01', ok: false, detail: violations.join('; ') };
  return { id: 'V-RELEASE-01', ok: true };
};

/** Domain entrypoint: glob-discovered by `scripts/verify.ts`. */
export const runChecks = (): CheckResult[] => [checkConsumerReleaseImposition()];
