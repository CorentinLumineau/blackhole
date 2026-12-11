import * as fs from 'fs';
import * as path from 'path';

// Repository-wide verification check ensuring every runtime script module in `scripts/` and
// `scripts/lib/forge-adapter/` has a paired test file. Auto-discovered by `scripts/verify.ts`.
// Reuses V-TEST-01 (no new V-code).

type CheckResult = { id: string; ok: boolean; detail?: string };

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

export const SCRIPT_PAIRING_DIRS = ['scripts', 'scripts/lib/forge-adapter'] as const;

const LEGACY_TEST_PAIRS: Record<string, string> = {
  'scripts/verify.ts': 'scripts/verify.runner.test.ts',
};

const isExcludedSource = (name: string): boolean =>
  !name.endsWith('.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts') || name === 'types.ts';

const hasPairedTest = (baseRoot: string, relFile: string): boolean => {
  const colocated = relFile.replace(/\.ts$/, '.test.ts');
  if (fs.existsSync(path.join(baseRoot, colocated))) return true;
  const legacy = LEGACY_TEST_PAIRS[relFile];
  return Boolean(legacy && fs.existsSync(path.join(baseRoot, legacy)));
};

export const findUnpairedScriptModules = (
  baseRoot = repoRoot,
  dirs: readonly string[] = SCRIPT_PAIRING_DIRS,
): string[] => {
  const unpaired: string[] = [];
  for (const dir of dirs) {
    const absDir = path.join(baseRoot, dir);
    if (!fs.existsSync(absDir)) continue;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isFile() || isExcludedSource(entry.name)) continue;
      const rel = `${dir}/${entry.name}`;
      if (!hasPairedTest(baseRoot, rel)) unpaired.push(rel);
    }
  }
  return unpaired.sort();
};

export const checkScriptTestPairing = (
  baseRoot = repoRoot,
  dirs: readonly string[] = SCRIPT_PAIRING_DIRS,
): CheckResult => {
  const unpaired = findUnpairedScriptModules(baseRoot, dirs);
  if (unpaired.length > 0) {
    return {
      id: 'V-TEST-01',
      ok: false,
      detail: `script modules without a paired test file (${unpaired.length}): ${unpaired.join(', ')}`,
    };
  }
  return { id: 'V-TEST-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkScriptTestPairing()];
