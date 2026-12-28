#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { readJsonFile } from './lib/fs.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { resolveDocsGovernanceActive } from './lib/carry-staged-artifacts.ts';
import { resolveTargetBranch } from './lib/plan-base.ts';
import { evaluatePreMergeStagedGate, sweepStaged } from './lib/staged-promotion-sweep.ts';

// Read-only, advisory post-merge sweep and pre-merge gate of `.blackhole/staged/*` (V-AUTO-02). It
// never writes queue.json or the ledger (single-writer invariant); the orchestrator applies rows.
// Invoke with Bun's own `--cwd <abs repo-root>`, which pins module resolution to the worktree.
const KNOWN_KEYS = ['campaign-dir', 'repo-root', 'ref', 'package-root', 'issue', 'check', 'config'];

export type GitTargetCommandResult = { status: number | null; stdout: string };
export type GitTargetRunner = (args: string[]) => GitTargetCommandResult;

const defaultGitTargetRunner = (repoRoot: string): GitTargetRunner => (args) => {
  const r = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) return { status: null, stdout: '' };
  return { status: r.status, stdout: r.stdout ?? '' };
};

const normalizeGitTargetPath = (target: string): string | null => {
  const normalized = path.posix.normalize(target.replace(/\\/g, '/'));
  return normalized === '' || normalized === '.' ? null : normalized;
};

/**
 * Batched & memoized git target reader for a single `sweepStaged` run:
 * - Lazily lists all paths in `ref` once via `git ls-tree -r -z --name-only <ref>` for O(1)
 *   `targetExists` lookups (falling back to memoized `git cat-file -e` if `ls-tree` fails).
 * - Memoizes `readTarget` (`git show <ref>:<target>`) per target path so shared targets (e.g.,
 *   `append_row` indexes) are read at most once per sweep.
 */
export const createGitTargetReader = (
  repoRoot: string,
  ref: string,
  runGit: GitTargetRunner = defaultGitTargetRunner(repoRoot),
): { targetExists: (target: string) => boolean; readTarget: (target: string) => string | null } => {
  let treeLoaded = false;
  let treePaths: Set<string> | null = null;
  const existsCache = new Map<string, boolean>();
  const readCache = new Map<string, string | null>();

  const loadTree = (): Set<string> | null => {
    if (!treeLoaded) {
      treeLoaded = true;
      const r = runGit(['ls-tree', '-r', '-z', '--name-only', ref]);
      treePaths = r.status === 0 ? new Set(r.stdout.split('\0').filter(Boolean)) : null;
    }
    return treePaths;
  };

  const targetExists = (target: string): boolean => {
    const normalized = normalizeGitTargetPath(target);
    if (normalized === null) return false;
    const paths = loadTree();
    if (paths !== null) return paths.has(normalized);
    const cached = existsCache.get(normalized);
    if (cached !== undefined) return cached;
    const ok = runGit(['cat-file', '-e', `${ref}:${normalized}`]).status === 0;
    existsCache.set(normalized, ok);
    return ok;
  };

  const readTarget = (target: string): string | null => {
    const normalized = normalizeGitTargetPath(target);
    if (normalized === null) return null;
    if (readCache.has(normalized)) return readCache.get(normalized)!;
    if (treeLoaded && treePaths !== null && !treePaths.has(normalized)) {
      readCache.set(normalized, null);
      return null;
    }
    const r = runGit(['show', `${ref}:${normalized}`]);
    const body = r.status === 0 ? r.stdout : null;
    readCache.set(normalized, body);
    return body;
  };

  return { targetExists, readTarget };
};

function usage(): never {
  console.error(
    'Usage: bun run --cwd <abs repo-root> scripts/staged-promotion-sweep.ts --campaign-dir <abs .blackhole> --repo-root <abs> [--ref <ref, default origin/<target_branch>>] [--package-root <dir>] [--issue <N>] [--check] [--config <abs config.json>]',
  );
  process.exit(2);
}

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  if (typeof flags['campaign-dir'] !== 'string' || typeof flags['repo-root'] !== 'string') usage();
  if ('check' in flags && flags.check !== true) usage();
  if ('issue' in flags && (typeof flags.issue !== 'string' || !/^[1-9]\d*$/.test(flags.issue))) {
    console.error('staged-promotion-sweep: --issue must be a positive integer');
    usage();
  }
  if (flags.check === true && typeof flags.issue !== 'string') {
    console.error('staged-promotion-sweep: --check requires --issue <N> (an unscoped gate would let one issue block every merge)');
    usage();
  }
  if ('config' in flags && typeof flags.config !== 'string') usage();
  if ('ref' in flags && typeof flags.ref !== 'string') usage();
  if ('package-root' in flags && typeof flags['package-root'] !== 'string') usage();
  const campaignDir = flags['campaign-dir'] as string;
  const repoRoot = flags['repo-root'] as string;
  let ref: string;
  try {
    ref = typeof flags.ref === 'string' ? flags.ref : `origin/${resolveTargetBranch(campaignDir)}`;
  } catch (error) {
    console.error(`staged-promotion-sweep: cannot read the target branch: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const packageRoot = typeof flags['package-root'] === 'string' ? flags['package-root'] : undefined;
  const checkMode = flags.check === true;

  if (checkMode) {
    const configPath = typeof flags.config === 'string' ? flags.config : path.join(campaignDir, 'config.json');
    if (fs.existsSync(configPath)) {
      let active: boolean;
      try {
        active = resolveDocsGovernanceActive(configPath);
      } catch (error) {
        console.error(`staged-promotion-sweep: cannot read ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      }
      if (!active) {
        process.stdout.write('[]\n');
        return;
      }
    }
  }

  const issueFilter = typeof flags.issue === 'string' ? flags.issue : undefined;
  const stagedRoot = path.join(campaignDir, 'staged');
  const dirs = fs.existsSync(stagedRoot) ? fs.readdirSync(stagedRoot).filter((d) => /^\d+$/.test(d) && (issueFilter === undefined || d === issueFilter)) : [];
  const manifests = dirs.map((d) => {
    const file = path.join(stagedRoot, d, 'manifest.json');
    let manifest: unknown = null;
    try {
      manifest = readJsonFile(file, 'staged manifest');
    } catch {
      /* absent or unparseable: classified as manifest_unreadable */
    }
    return { issue: Number(d), manifest };
  });

  let queue: Record<string, { status?: string }> = {};
  const queuePath = path.join(campaignDir, 'queue.json');
  if (fs.existsSync(queuePath)) {
    try {
      queue = ((readJsonFile(queuePath, 'queue.json') as { issues?: typeof queue }).issues ?? {});
    } catch (error) {
      console.error(`staged-promotion-sweep: cannot read ${queuePath}: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }

  const { targetExists, readTarget } = createGitTargetReader(repoRoot, ref);
  const stagedPathExists = (staged: string): boolean => fs.existsSync(path.resolve(path.dirname(campaignDir), staged));
  const readStaged = (staged: string): string | null => {
    try {
      return fs.readFileSync(path.resolve(path.dirname(campaignDir), staged), 'utf-8');
    } catch {
      return null;
    }
  };

  const rows = sweepStaged({ manifests, queue, targetExists, stagedPathExists, readTarget, readStaged, packageRoot, repoRoot });
  process.stdout.write(`${JSON.stringify(rows)}\n`);
  if (checkMode) {
    const gate = evaluatePreMergeStagedGate(rows);
    for (const notice of gate.notices) console.error(`staged-promotion-sweep: ${notice}`);
    if (!gate.ok) {
      for (const message of gate.messages) {
        console.error(`staged-promotion-sweep: ${message}`);
      }
      process.exit(1);
    }
  }
}

if (import.meta.main) {
  main();
}
