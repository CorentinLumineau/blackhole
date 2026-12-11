import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';

// Issue #679/#680/#681: forge CLI spawns only in forge-adapter/*-cli.ts. A forge CLI file may hold
// both a blocking `spawnSync` and a non-blocking `spawn` site (`gh`: `runGh`, `runGhAsync`); the
// pattern below flags either form outside the allowlisted file.

const SCRIPTS_DIR = path.join(root, 'scripts');

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

type CliName = 'gh' | 'gt' | 'glab';

const CLI_ALLOWLIST: Record<CliName, string> = {
  gh: path.join(root, 'scripts', 'lib', 'forge-adapter', 'cli.ts'),
  gt: path.join(root, 'scripts', 'lib', 'forge-adapter', 'gt-cli.ts'),
  glab: path.join(root, 'scripts', 'lib', 'forge-adapter', 'glab-cli.ts'),
};

/** `tea` is retired (ADR-066): no file may spawn it, the former wrapper's name included. */
const BANNED_CLIS = ['tea'] as const;

const spawnPattern = (cli: string): RegExp => new RegExp(`\\bspawn(?:Sync)?\\(\\s*['"]${cli}['"]`);

export const findBareForgeCliSpawns = (files: string[]): string[] => {
  const violations: string[] = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    for (const cli of Object.keys(CLI_ALLOWLIST) as CliName[]) {
      if (file === CLI_ALLOWLIST[cli]) continue;
      if (spawnPattern(cli).test(content)) violations.push(`${path.relative(root, file)} (${cli})`);
    }
    for (const cli of BANNED_CLIS) {
      if (spawnPattern(cli).test(content)) violations.push(`${path.relative(root, file)} (${cli})`);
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
  const scriptFiles = walkTsFiles(SCRIPTS_DIR).filter(
    (f) => !f.includes(`${path.sep}checks${path.sep}`),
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

export const findBareGhSpawns = findBareForgeCliSpawns;
