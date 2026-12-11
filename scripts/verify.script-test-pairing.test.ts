import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { checkScriptTestPairing, findUnpairedScriptModules, runChecks } from './checks/script-test-pairing.check.ts';

describe('script-test-pairing.check', () => {
  test('passes on the current repository with zero unpaired script modules', () => {
    expect(findUnpairedScriptModules()).toEqual([]);
    const results = runChecks();
    expect(results).toEqual([{ id: 'V-TEST-01', ok: true }]);
  });

  test('flags unpaired .ts modules while accepting paired modules and types.ts', () => {
    const dir = makeTempDir('script-test-pairing');
    try {
      fs.mkdirSync(path.join(dir, 'scripts', 'lib', 'forge-adapter'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'scripts', 'paired.ts'), 'export const a = 1;\n');
      fs.writeFileSync(path.join(dir, 'scripts', 'paired.test.ts'), 'export {};\n');
      fs.writeFileSync(path.join(dir, 'scripts', 'orphan.ts'), 'export const b = 2;\n');
      fs.writeFileSync(path.join(dir, 'scripts', 'lib', 'forge-adapter', 'types.ts'), 'export type T = string;\n');
      fs.writeFileSync(path.join(dir, 'scripts', 'lib', 'forge-adapter', 'missing.ts'), 'export const c = 3;\n');

      const unpaired = findUnpairedScriptModules(dir);
      expect(unpaired).toEqual(['scripts/lib/forge-adapter/missing.ts', 'scripts/orphan.ts']);

      const result = checkScriptTestPairing(dir);
      expect(result.id).toBe('V-TEST-01');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('scripts/orphan.ts');
      expect(result.detail).toContain('scripts/lib/forge-adapter/missing.ts');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
