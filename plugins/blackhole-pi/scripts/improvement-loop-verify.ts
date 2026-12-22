#!/usr/bin/env bun
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { makeTempDir } from './lib/fs.ts';
import { cleanGitEnv } from './lib/git-env-guard.ts';
import { median } from './lib/improvement-loop/gate.ts';
import type { LoopManifest } from './lib/improvement-loop/manifest.ts';
import { verifyImprovementLoops, type Measurement, type Side, type VerifyIo } from './lib/improvement-loop/verify.ts';

// Usage: bun run scripts/improvement-loop-verify.ts --base <rev> --head <rev> [--repo-root <dir>] [--body-file <pr-body.md>]
// Re-measures every improvement the change claims (kept lines added to `.blackhole/metrics/*.jsonl`) on
// the merge-base and on the head, each in its own clean worktree, and prints one JSON result.
// Contract: src/references/improvement-loop.md. Exit 0 when every claim holds or none is made, 1 when
// one does not, 2 on a usage or git error. It runs the head's code, as any CI test does: give it no secrets.
const USAGE = 'usage: improvement-loop-verify.ts --base <rev> --head <rev> [--repo-root <dir>] [--body-file <pr-body.md>]';
const MAX_BUFFER = 256 * 1024 * 1024;

export function gitIo(repoRoot: string, baseRev: string, headRev: string): VerifyIo & { dispose: () => void } {
  const env = cleanGitEnv();
  const tryGit = (args: string[]) => spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', env, maxBuffer: MAX_BUFFER });
  const git = (...args: string[]): string => {
    const r = tryGit(args);
    if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? r.stderr.trim()}`);
    return r.stdout;
  };
  const commit = (rev: string): string => git('rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`).trim();
  const head = commit(headRev);
  const sha: Record<Side, string> = { base: git('merge-base', commit(baseRev), head).trim(), head };

  const trees: Partial<Record<Side, string>> = {};
  const prepared = new Set<string>();
  const run = (cwd: string, command: string, minutes: number) =>
    spawnSync('sh', ['-c', command], { cwd, env, encoding: 'utf8', timeout: minutes * 60_000, maxBuffer: MAX_BUFFER });
  const treeOf = (side: Side, m: LoopManifest): string => {
    let dir = trees[side];
    if (!dir) {
      dir = path.join(makeTempDir('improvement-loop'), side);
      trees[side] = dir;
      git('worktree', 'add', '--detach', '--quiet', dir, sha[side]);
    }
    const key = `${side}\0${m.setup_cmd}`;
    if (m.setup_cmd && !prepared.has(key)) {
      const r = run(dir, m.setup_cmd, m.max_budget.minutes);
      if (r.status !== 0) throw new Error(`setup_cmd failed on ${side}: ${(r.stderr || r.error?.message || '').trim().slice(-500)}`);
      prepared.add(key);
    }
    return dir;
  };
  const measureOnce = (side: Side, m: LoopManifest): Measurement => {
    const r = run(treeOf(side, m), m.metric_cmd, m.max_budget.minutes);
    if (r.status !== 0) throw new Error(`metric_cmd failed on ${side}: ${(r.stderr || r.error?.message || '').trim().slice(-500)}`);
    let out: Record<string, unknown> | null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      throw new Error(`metric_cmd printed no JSON envelope on ${side}`);
    }
    const { metric_id, commit_sha, method_version, value } = out ?? {};
    if (typeof metric_id !== 'string' || typeof method_version !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`metric_cmd envelope on ${side} needs metric_id, commit_sha, method_version and a numeric value`);
    }
    if (commit_sha !== sha[side]) throw new Error(`metric_cmd measured ${String(commit_sha)} on ${side}, expected ${sha[side]}`);
    return { value, method_version };
  };

  return {
    list: (side, dir) => git('ls-tree', '--name-only', '-z', sha[side], `${dir}/`).split('\0').filter(Boolean).map((f) => path.posix.basename(f)),
    read: (side, file) => {
      const r = tryGit(['show', `${sha[side]}:${file}`]);
      return r.status === 0 ? r.stdout : '';
    },
    nameStatus: () => git('-c', 'core.quotePath=false', 'diff', '--name-status', '-M', sha.base, sha.head),
    diff: () => git('-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-color', '-M', '-U50', sha.base, sha.head),
    measure: (side, m) => {
      const samples = Array.from({ length: m.runs }, () => measureOnce(side, m));
      return { value: median(samples.map((s) => s.value)), method_version: samples[0].method_version };
    },
    guard: (m, command) => run(treeOf('head', m), command, m.max_budget.minutes).status ?? 1,
    dispose: () => {
      for (const dir of Object.values(trees)) {
        tryGit(['worktree', 'remove', '--force', dir]);
        try {
          fs.rmSync(path.dirname(dir), { recursive: true, force: true });
        } catch (error) {
          console.error(`improvement-loop-verify: left ${dir} behind: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    },
  };
}

function main(argv: string[]): number {
  let io: ReturnType<typeof gitIo> | undefined;
  try {
    const flags = parseFlags(argv);
    const unknown = unknownFlagKeys(flags, ['base', 'head', 'repo-root', 'body-file']);
    if (unknown.length) throw new Error(`unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    const [base, head] = [requireFlag(flags, 'base'), requireFlag(flags, 'head')];
    const body = flags['body-file'] === undefined ? null : fs.readFileSync(requireFlag(flags, 'body-file'), 'utf8');
    io = gitIo(typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : process.cwd(), base, head);
    const result = verifyImprovementLoops(io, body);
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(`improvement-loop-verify: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  } finally {
    io?.dispose();
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
