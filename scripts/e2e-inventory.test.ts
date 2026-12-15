import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './e2e-inventory.ts';
import type { ScenarioOutput } from './lib/e2e/golden.ts';
import { withTempDirAsync } from './lib/test-fixtures.ts';

const write = (root: string, rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
};

const fixtureRoot = (root: string) => {
  write(root, 'scripts/alpha.ts', '');
  write(root, 'src/references/blackhole-vcodes.md', '| V-AAA-01 | rule | BLOCK | site |\n');
  write(root, 'templates/hooks/pretooluse/patterns/file-patterns.json', '{"sensitiveFiles":[{"id":"env"}]}');
  write(root, 'e2e/behaviours.md', '| dispatch.one | x |\n');
  write(root, 'e2e/scenarios/s1/scenario.json', '{"id":"s1","steps":[{"run":"alpha"}]}');
};

const captureOutput = async (fn: () => Promise<number>): Promise<{ code: number; out: string[]; err: string[] }> => {
  const origLog = console.log;
  const origErr = console.error;
  const out: string[] = [];
  const err: string[] = [];
  console.log = (...args: unknown[]) => void out.push(args.join(' '));
  console.error = (...args: unknown[]) => void err.push(args.join(' '));
  try {
    return { code: await fn(), out, err };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
};

describe('e2e-inventory --write-baseline', () => {
  test('rewrites the baseline with the uncovered units', async () => {
    await withTempDirAsync('e2e-inventory', async (root) => {
      fixtureRoot(root);
      write(root, 'e2e/coverage-baseline.json', '{"version":1,"uncovered":["stale:x"]}');
      expect(await runCli(['--write-baseline'], root)).toBe(0);
      const written = JSON.parse(fs.readFileSync(path.join(root, 'e2e/coverage-baseline.json'), 'utf8'));
      expect(written.uncovered).toContain('hook:env');
      expect(written.uncovered).toContain('vcode:V-AAA-01');
      expect(written.uncovered).not.toContain('script:alpha');
      expect(written.uncovered).not.toContain('stale:x');
    });
  });

  test('without the flag the baseline is left untouched', async () => {
    await withTempDirAsync('e2e-inventory-ro', async (root) => {
      fixtureRoot(root);
      write(root, 'e2e/coverage-baseline.json', '{"version":1,"uncovered":["stale:x"]}');
      expect(await runCli([], root)).toBe(0);
      expect(fs.readFileSync(path.join(root, 'e2e/coverage-baseline.json'), 'utf8')).toContain('stale:x');
    });
  });
});

describe('e2e-inventory --prove-falsifiable', () => {
  const sampleOutput: ScenarioOutput = {
    'queue.json': { issues: { '1': { status: 'ready' } } },
    'forge-writes.jsonl': [],
    'trace.json': [{ step: 1, kind: 'run', name: 'alpha', args: [], exit: 0, stdout: 'ok\n' }],
  };

  const writeScenario = (root: string, id: string, assert: unknown[]) => {
    write(root, `e2e/scenarios/${id}/scenario.json`, JSON.stringify({ id, forge: 'github', repo: 'a/b', steps: [{ run: 'alpha' }], assert }));
    write(root, `e2e/scenarios/${id}/golden/queue.json`, `${JSON.stringify(sampleOutput['queue.json'], null, 2)}\n`);
    write(root, `e2e/scenarios/${id}/golden/forge-writes.jsonl`, '');
    write(root, `e2e/scenarios/${id}/golden/trace.json`, `${JSON.stringify(sampleOutput['trace.json'], null, 2)}\n`);
  };

  test('exits 0 when every tagged fixture assertion is falsifiable', async () => {
    await withTempDirAsync('e2e-inv-falsifiable-ok', async (root) => {
      writeScenario(root, 'falsifiable-fixture', [
        { golden: 'queue.json', covers: ['behaviour:dispatch.one'] },
        { expect: { exit: 0, step: 'alpha' }, covers: ['script:alpha'] },
      ]);
      const { code, out, err } = await captureOutput(() =>
        runCli(['--prove-falsifiable'], root, { runScenario: async () => sampleOutput }),
      );
      expect(code).toBe(0);
      expect(err).toEqual([]);
      expect(out).toEqual(['falsifiable: 2 assertion(s), 2 tag(s) verified']);
    });
  });

  test('exits 1 naming scenario id and tag when a fixture assertion cannot fail', async () => {
    await withTempDirAsync('e2e-inv-falsifiable-fail', async (root) => {
      writeScenario(root, 'unfalsifiable-fixture', [
        { golden: 'queue.json', covers: ['behaviour:dispatch.good'] },
        { golden: 'outputs.json', covers: ['behaviour:dispatch.uncompared'] },
        { expect: {}, covers: ['behaviour:dispatch.vacuous'] },
      ]);
      const { code, err } = await captureOutput(() =>
        runCli(['--prove-falsifiable'], root, { runScenario: async () => sampleOutput }),
      );
      expect(code).toBe(1);
      expect(err).toEqual([
        'unfalsifiable-fixture assertion 2 (behaviour:dispatch.uncompared): perturbed golden "outputs.json" still passed',
        'unfalsifiable-fixture assertion 3 (behaviour:dispatch.vacuous): inverted expectation still passed',
      ]);
    });
  });

  test('exits 2 when --prove-falsifiable is given a value or combined with another mode flag', async () => {
    await withTempDirAsync('e2e-inv-falsifiable-bad-flag', async (root) => {
      const extra = await captureOutput(() => runCli(['--prove-falsifiable', 'extra'], root));
      expect(extra.code).toBe(2);
      expect(extra.err.join('\n')).toContain('--prove-falsifiable takes no value');

      const conflict = await captureOutput(() => runCli(['--prove-falsifiable', '--write-baseline'], root));
      expect(conflict.code).toBe(2);
      expect(conflict.err.join('\n')).toContain('Conflicting flags');

      const missingArg = await captureOutput(() => runCli(['--baseline-growth'], root));
      expect(missingArg.code).toBe(2);
      expect(missingArg.err.join('\n')).toContain('--baseline-growth needs a file path');
    });
  });
});
