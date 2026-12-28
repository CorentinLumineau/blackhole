import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { defaultGit } from './lib/merged-branch-cleanup.ts';
import { worktreeStart } from './lib/worktree-start.ts';
import { gitCommonDir, realDeps, type RegistryDeps } from './peer-campaigns.ts';

// Resolves an issue's worktree path, `<root>/wt-<issue>`, and refuses one another clone owns.
//
//   bun run scripts/worktree-path.ts --issue <n> [--campaign-dir <abs repo-root>/.blackhole]
//   bun run scripts/worktree-path.ts --issue <n> --branch <name> --base <ref> [--fresh] [--campaign-dir <dir>]
//
// `<root>` is `config.json` → `scratchpad_dir` when set (a relative value anchors on the main worktree), else `defaultWorktreeRoot`. The worktree
// name carries only the issue number, so two repos sharing one root would both claim `wt-12`; the
// ownership check (git common dir equality) is what keeps a campaign from stashing, resetting or
// removing another project's worktree. Prints the absolute path on stdout.
// With `--branch` and `--base` it prints how to open that worktree instead, one JSON line `{path, branch, from, args}` (`worktreeStart`): an earlier
// worker's worktree or branch is continued, never started over; `--fresh` starts over under the next free branch name. `args` is what to pass to `git`.
// Exit 0: the path is free, empty, or a worktree of this clone; 1: it belongs to another clone or
// is a file or a non-empty non-git directory, or this campaign dir is not in a git repo; 2: usage error.

const USAGE = 'Usage: bun run scripts/worktree-path.ts --issue <n> [--branch <name> --base <ref> [--fresh]] [--campaign-dir <dir>]';

/** The per-repo worktree root used when `scratchpad_dir` is unset: `<tmp>/blackhole/<owner>-<name>`. */
export function defaultWorktreeRoot(repo: string | undefined, cloneTop: string, tmp: string = os.tmpdir()): string {
  const raw = repo && repo.trim() ? repo : path.basename(cloneTop);
  const slug = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').replace(/\.{2,}/g, '.') || 'repo';
  return path.join(tmp, 'blackhole', slug);
}

/**
 * The main worktree's top when `base` is a linked worktree of a standard `.git` clone, else null. A
 * relative `scratchpad_dir` anchored here keeps `wt-<n>` out of a run worktree, which would otherwise
 * hold it nested and be refused as `contains-worktree`.
 */
export function mainWorktreeTop(base: string, git: RegistryDeps['git']): string | null {
  const common = gitCommonDir(base, git);
  if (common === null || path.basename(common) !== '.git') return null;
  const top = path.dirname(common);
  return top === base ? null : top;
}

/**
 * The worktree root for a campaign: `scratchpad_dir` resolved against `mainTop` when given, else the
 * clone top, else the per-repo default.
 */
export function resolveWorktreeRoot(
  config: { repo?: unknown; scratchpad_dir?: unknown },
  campaignDir: string,
  tmp: string = os.tmpdir(),
  mainTop: string | null = null,
): string {
  const base = path.dirname(campaignDir);
  const explicit = typeof config.scratchpad_dir === 'string' && config.scratchpad_dir.trim() ? config.scratchpad_dir : null;
  return explicit ? path.resolve(mainTop ?? base, explicit) : defaultWorktreeRoot(typeof config.repo === 'string' ? config.repo : undefined, base, tmp);
}

type Result = { code: number; out?: string; err?: string };

const realOrSelf = (p: string): string => (fs.existsSync(p) ? fs.realpathSync(p) : p);

export function run(argv: string[], tmp: string = os.tmpdir()): Result {
  const flags = parseFlags(argv);
  const issue = flags.issue;
  if (typeof issue !== 'string' || !/^[1-9]\d*$/.test(issue)) return { code: 2, err: USAGE };
  const { branch, base: from } = flags;
  const isStart = branch !== undefined || from !== undefined || flags.fresh !== undefined;
  if (isStart && (typeof branch !== 'string' || typeof from !== 'string' || (flags.fresh !== undefined && flags.fresh !== true))) return { code: 2, err: USAGE };
  const campaignDir = path.resolve(typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  const base = path.dirname(campaignDir);
  const mine = gitCommonDir(base, realDeps.git);
  if (mine === null) return { code: 1, err: `worktree-path: ${base} is not inside a git repository` };

  const configFile = path.join(campaignDir, 'config.json');
  const config = (fs.existsSync(configFile) ? readJsonFile(configFile, configFile) : {}) as { repo?: unknown; scratchpad_dir?: unknown };
  const root = resolveWorktreeRoot(config, campaignDir, tmp, mainWorktreeTop(base, realDeps.git));
  const wt = path.join(root, `wt-${issue}`);

  if (fs.existsSync(wt) && !fs.statSync(wt).isDirectory()) return { code: 1, err: `worktree-path: ${wt} exists and is not a directory; refusing to use it` };
  if (fs.existsSync(wt) && fs.readdirSync(wt).length > 0) {
    // Git walks up from a plain directory to the repo around it, so only a path that is its own top level is a checkout.
    const top = realDeps.git(wt, ['rev-parse', '--show-toplevel']);
    const theirs = top.status === 0 && realOrSelf(top.stdout) === realOrSelf(wt) ? gitCommonDir(wt, realDeps.git) : null;
    if (theirs === null) return { code: 1, err: `worktree-path: ${wt} exists and is not a git checkout; refusing to use it` };
    if (realOrSelf(theirs) !== realOrSelf(mine)) {
      return {
        code: 1,
        err: `worktree-path: ${wt} belongs to another clone (${theirs}); refusing to touch it. Set a scratchpad_dir of this repo's own in .blackhole/config.json, or unset it for the per-repo default.`,
      };
    }
  }
  if (!isStart) return { code: 0, out: wt };
  const start = worktreeStart({ repoRoot: base, wt, branch: branch as string, base: from as string, isFresh: flags.fresh === true, git: defaultGit });
  return 'error' in start ? { code: 1, err: `worktree-path: ${start.error}` } : { code: 0, out: JSON.stringify(start) };
}

if (import.meta.main) {
  const r = run(process.argv.slice(2));
  if (r.out) console.log(r.out);
  if (r.err) console.error(r.err);
  process.exit(r.code);
}
