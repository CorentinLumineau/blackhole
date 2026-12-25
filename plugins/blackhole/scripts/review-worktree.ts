#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { defaultGit, type GitRunner } from './lib/merged-branch-cleanup.ts';

// Checks out a commit somebody else wrote, the head of a pull request, in a throwaway detached worktree where no hook runs.
// Git resolves a relative `core.hooksPath` (`.husky`, `.githooks`) against the checkout it runs in, so a plain `git worktree add`
// runs the hook files of that commit before anyone has read them. A hook command or a file monitor that the config names by such
// a path does the same. So the worktree is created empty, all of them are turned off in the config of this worktree alone, and only then are
// the files written: every other checkout keeps its hooks.
// Prints the path; the caller removes it with `git worktree remove`.
// Exit 0 created, 1 refused or failed (stderr, no worktree left behind), 2 bad usage. A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = 'usage: bun run --cwd <plugin root> scripts/review-worktree.ts --repo <abs repo-root> --commit <sha or ref> --path <abs new directory>';

/** Not a directory, so git finds no hook under it, and nobody can put one there. */
const NO_HOOKS = '/dev/null';

/** The settings that keep git from starting a hook or a file monitor, with one for each hook the config of the person defines (`hook.<name>.command`, git-hook(1)). */
const settingsOff = (repo: string, git: GitRunner): [key: string, value: string][] => {
  const commands = git(repo, ['config', '--null', '--name-only', '--get-regexp', '^hook\\..*\\.command$']).stdout.split('\0').filter(Boolean);
  return [
    ['core.hooksPath', NO_HOOKS],
    ['core.fsmonitor', 'false'],
    ...[...new Set(commands)].map((key): [string, string] => [key.replace(/command$/, 'enabled'), 'false']),
  ];
};

type Result = { code: 0 | 1 | 2; out?: string; err?: string };

/** The setting that git would apply to the new worktree too: once `extensions.worktreeConfig` is on, it reads these two from the shared config for every worktree (git-worktree(1), CONFIGURATION FILE). */
const sharedSettingInTheWay = (repo: string, git: GitRunner): string | null => {
  if (git(repo, ['config', '--local', '--type=bool', 'core.bare']).stdout.trim() === 'true') return 'core.bare';
  return git(repo, ['config', '--local', 'core.worktree']).ok ? 'core.worktree' : null;
};

export function run(argv: string[], git: GitRunner = defaultGit): Result {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['repo', 'commit', 'path']);
  const { repo, commit, path: dir } = flags;
  if (unknown.length > 0) return { code: 2, err: `unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${USAGE}` };
  if (typeof repo !== 'string' || !path.isAbsolute(repo) || typeof dir !== 'string' || !path.isAbsolute(dir)) return { code: 2, err: `--repo and --path need an absolute directory\n${USAGE}` };
  if (typeof commit !== 'string' || !/^[^-]/.test(commit)) return { code: 2, err: `--commit needs a commit\n${USAGE}` };

  const setting = sharedSettingInTheWay(repo, git);
  if (setting) return { code: 1, err: `${repo} sets ${setting} in its shared config, so a worktree with its own hook settings would not work; move it to the config of its own worktree (git-worktree(1), CONFIGURATION FILE), or read the commit with \`git show\` or the forge. Do not check it out by hand` };
  const enabled = git(repo, ['config', '--local', 'extensions.worktreeConfig', 'true']);
  if (!enabled.ok) return { code: 1, err: `could not turn on the config of single worktrees: ${enabled.stderr.trim()}` };
  // Keeps the person's own hooks quiet. It protects from nothing: `-c` cannot name a hook whose name holds an equals sign.
  const quiet = settingsOff(repo, git).flatMap(([key, value]) => ['-c', `${key}=${value}`]);
  const added = git(repo, [...quiet, 'worktree', 'add', '--detach', '--no-checkout', '--quiet', dir, commit]);
  if (!added.ok) return { code: 1, err: `could not check out ${commit}: ${added.stderr.trim()}` };
  const removed = (reason: string): Result => {
    git(repo, [...quiet, 'worktree', 'remove', '--force', dir]);
    return { code: 1, err: `${reason}, so ${dir} was removed` };
  };
  // Read in the new worktree: the config can include a file for linked worktrees only.
  for (const [key, value] of settingsOff(dir, git)) {
    const set = git(dir, ['config', '--worktree', key, value]);
    if (!set.ok) return removed(`could not turn the hooks off: ${set.stderr.trim()}`);
    // Git copies the worktree config of `repo`, and a file that one includes wins over what was just written.
    if (git(dir, ['config', key]).stdout.trim() !== value) return removed(`${key} stays on, since another config wins over the one of the worktree (\`git config --show-origin ${key}\`)`);
  }
  // Like a plain `git worktree add`, it leaves submodules alone: with `submodule.recurse` git would fail on one that is not there yet.
  const written = git(dir, [...quiet, 'reset', '--hard', '--no-recurse-submodules', '--quiet']);
  return written.ok ? { code: 0, out: dir } : removed(`could not write the files of ${commit}: ${written.stderr.trim()}`);
}

if (import.meta.main) {
  const r = run(process.argv.slice(2));
  if (r.out) console.log(r.out);
  if (r.err) console.error(`review-worktree: ${r.err}`);
  process.exit(r.code);
}
