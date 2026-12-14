import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { checkStateWrite, type StateKind } from './lib/repo-state-kind.ts';

// Run before every campaign state write (blackhole-state.md § Write protocol step 0). Defaults:
// the current directory, with `repo` and `target_branch` read from its `.blackhole/config.json`;
// an explicit flag wins. Exit 0 writable, 1 refused, 2 usage.

const USAGE =
  'Usage: bun run scripts/repo-state-guard.ts check [--repo <owner/name>] [--path <dir>] ' +
  '[--target-branch <branch>] [--kind tracked|local] [--remote <name>]';

const configDefaults = (repoPath: string): { repo?: string; targetBranch?: string } => {
  const configPath = path.join(repoPath, '.blackhole', 'config.json');
  if (!fs.existsSync(configPath)) return {};
  const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
  return {
    repo: typeof config.repo === 'string' ? config.repo : undefined,
    targetBranch: typeof config.target_branch === 'string' ? config.target_branch : undefined,
  };
};

const main = (): number => {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, ['repo', 'path', 'target-branch', 'kind', 'remote']);
  const str = (key: string): string | undefined => (typeof flags[key] === 'string' ? (flags[key] as string) : undefined);
  const kind = str('kind');
  const badValue = (key: string): boolean => flags[key] !== undefined && !str(key);
  if (
    command !== 'check' ||
    unknown.length ||
    ['repo', 'path', 'target-branch', 'remote'].some(badValue) ||
    (flags.kind !== undefined && kind !== 'tracked' && kind !== 'local')
  ) {
    console.error(USAGE);
    return 2;
  }

  const repoPath = path.resolve(str('path') ?? process.cwd());
  const defaults = configDefaults(repoPath);
  const repo = str('repo') ?? defaults.repo;
  const targetBranch = str('target-branch') ?? defaults.targetBranch;
  if (!repo || !targetBranch) {
    console.error(USAGE);
    return 2;
  }

  const result = checkStateWrite({
    repo,
    path: repoPath,
    targetBranch,
    kind: kind as StateKind | undefined,
    remote: str('remote'),
  });
  if (!result.ok) {
    console.error(result.message);
    return 1;
  }
  console.log(`State: ${repo} ${result.kind}, writable.`);
  return 0;
};

if (import.meta.main) process.exit(main());
