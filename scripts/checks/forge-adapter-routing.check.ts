import * as fs from 'fs';
import * as path from 'path';
import { isSourceFile } from '../lib/check-common.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { findDynamicWrappers, tokensHaveBareForgeCliSpawn } from '../lib/forge-adapter-routing-tokens.ts';
import { tokenizeTsSource } from '../lib/ts-tokens.ts';
import { root, type CheckResult } from './check-utils.ts';

// Issue #679/#680/#681/#2548: forge CLI spawns only in forge-adapter/*-cli.ts. Outside the
// allowlisted file, V-FORGE-01 flags direct spawns (`spawn`, `spawnSync`, `Bun.spawn`,
// `Bun.spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync`) and local dynamic-spawn
// wrappers invoked with a forge CLI, skipping comments and prose strings.

const SCRIPTS_DIR = path.join(root, 'scripts');

type CliName = 'gh' | 'gt' | 'glab';

const CLI_ALLOWLIST: Record<CliName, string> = {
  gh: path.join(root, 'scripts', 'lib', 'forge-adapter', 'cli.ts'),
  gt: path.join(root, 'scripts', 'lib', 'forge-adapter', 'gt-cli.ts'),
  glab: path.join(root, 'scripts', 'lib', 'forge-adapter', 'glab-cli.ts'),
};

/** `tea` is retired (ADR-066): no file may spawn it, the former wrapper's name included. */
const BANNED_CLIS = ['tea'] as const;

export const findBareForgeCliSpawns = (files: string[]): string[] => {
  const violations: string[] = [];
  for (const file of files) {
    const tokens = tokenizeTsSource(fs.readFileSync(file, 'utf-8'));
    const wrappers = findDynamicWrappers(tokens);
    for (const cli of Object.keys(CLI_ALLOWLIST) as CliName[]) {
      if (file !== CLI_ALLOWLIST[cli] && tokensHaveBareForgeCliSpawn(tokens, wrappers, cli)) violations.push(`${path.relative(root, file)} (${cli})`);
    }
    for (const cli of BANNED_CLIS) {
      if (tokensHaveBareForgeCliSpawn(tokens, wrappers, cli)) violations.push(`${path.relative(root, file)} (${cli})`);
    }
  }
  return violations;
};

/** A missing allowlist file is a violation: a skipped CLI would let every spawn of it through. */
export const findMissingAllowlists = (allowlist: Record<string, string> = CLI_ALLOWLIST): string[] =>
  Object.entries(allowlist)
    .filter(([, file]) => !fs.existsSync(file))
    .map(([cli, file]) => `${path.relative(root, file)} (${cli} allowlist missing)`);

const checkBareForgeCliSpawns = (): CheckResult => {
  const scriptFiles = walkFilesAbs(SCRIPTS_DIR).filter(
    (f) => isSourceFile(f) && !f.includes(`${path.sep}checks${path.sep}`),
  );
  const violations = [...findMissingAllowlists(), ...findBareForgeCliSpawns(scriptFiles)];
  if (violations.length > 0) {
    return {
      id: 'V-FORGE-01',
      ok: false,
      detail: `bare forge CLI spawn outside forge-adapter/*-cli.ts, or a missing wrapper: ${violations.join(', ')}`,
    };
  }
  return { id: 'V-FORGE-01', ok: true };
};

export function runChecks(): CheckResult[] {
  return [checkBareForgeCliSpawns()];
}
