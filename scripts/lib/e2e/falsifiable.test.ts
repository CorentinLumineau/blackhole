import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDirAsync } from '../test-fixtures.ts';
import { findHostDependent, type ScenarioOutput } from './golden.ts';
import {
  evaluateExpect,
  FALSIFIABLE_PROBE_KEY,
  formatFailure,
  invertExpect,
  needsUncheckedRun,
  perturbGoldenText,
  perturbGoldenValue,
  proveFalsifiable,
} from './falsifiable.ts';

const write = (root: string, rel: string, content: string): void => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
};

const baseOutput = (over: Partial<ScenarioOutput> = {}): ScenarioOutput => ({
  'queue.json': { issues: { '7': { status: 'ready' } } },
  'forge-writes.jsonl': [{ op: 'pr-create', pr: 14, base: 'main' }],
  'trace.json': [{ step: 1, kind: 'run', name: 'forge-sync', args: [], exit: 0, stdout: 'synced 1 issue\n' }],
  ...over,
});

const writeGoldenFixture = (root: string, id: string, output: ScenarioOutput, scenarioExtra: Record<string, unknown> = {}): void => {
  const dir = `e2e/scenarios/${id}`;
  write(
    root,
    `${dir}/scenario.json`,
    JSON.stringify({ id, forge: 'github', repo: 'acme/widgets', steps: [{ run: 'forge-sync' }], ...scenarioExtra }, null, 2),
  );
  write(root, `${dir}/golden/queue.json`, `${JSON.stringify(output['queue.json'], null, 2)}\n`);
  write(
    root,
    `${dir}/golden/forge-writes.jsonl`,
    output['forge-writes.jsonl'].map((row) => `${JSON.stringify(row)}\n`).join(''),
  );
  write(root, `${dir}/golden/trace.json`, `${JSON.stringify(output['trace.json'], null, 2)}\n`);
  if (output['outputs.json'] !== undefined) {
    write(root, `${dir}/golden/outputs.json`, `${JSON.stringify(output['outputs.json'], null, 2)}\n`);
  }
};

describe('perturbGoldenValue and perturbGoldenText', () => {
  test('mutates every JSON value type to a strictly different value', () => {
    const cases: unknown[] = [
      { a: 1 },
      { [FALSIFIABLE_PROBE_KEY]: true },
      [1, 2],
      [],
      'hello',
      42,
      true,
      false,
      null,
    ];
    for (const value of cases) {
      expect(JSON.stringify(perturbGoldenValue(value))).not.toBe(JSON.stringify(value));
    }
  });

  test('perturbed JSON and JSONL text stay host-independent', () => {
    for (const [file, text] of [
      ['queue.json', '{"issues":{}}\n'],
      ['queue.json', 'null\n'],
      ['trace.json', '[{"step":1}]\n'],
      ['forge-writes.jsonl', ''],
      ['forge-writes.jsonl', '{"op":"pr-create"}\n'],
    ] as const) {
      const perturbed = perturbGoldenText(file, text);
      expect(perturbed).not.toBe(text);
      expect(findHostDependent(perturbed)).toEqual([]);
    }
  });
});

describe('evaluateExpect and invertExpect', () => {
  const actual = baseOutput();

  test('concrete expectations pass before inversion and fail after inversion', () => {
    const specs = [
      { exit: 0 },
      { step: 'forge-sync', exit: 0, stdout_has: 'synced 1' },
      { forge_write: 'pr-create', pr: 14, base: 'main' },
    ];
    for (const spec of specs) {
      expect(evaluateExpect(spec, actual)).toBe(true);
      expect(evaluateExpect(invertExpect(spec), actual)).toBe(false);
    }
  });

  test('vacuous expectations still pass after inversion', () => {
    const vacuous: unknown[] = [{}, { always: true }, { step: 'forge-sync' }, { stdout_has: '' }, true, null];
    for (const spec of vacuous) {
      expect(evaluateExpect(spec, actual)).toBe(true);
      expect(evaluateExpect(invertExpect(spec), actual)).toBe(true);
    }
  });

  test('exit and stdout_has must match on the same trace entry', () => {
    const multiStep = baseOutput({
      'trace.json': [
        { step: 1, kind: 'run', name: 'a', args: [], exit: 0, stdout: 'first\n' },
        { step: 2, kind: 'run', name: 'b', args: [], exit: 1, stdout: 'second\n' },
      ],
    });
    expect(evaluateExpect({ exit: 0, stdout_has: 'first' }, multiStep)).toBe(true);
    expect(evaluateExpect({ exit: 0, stdout_has: 'second' }, multiStep)).toBe(false);
  });
});

describe('proveFalsifiable', () => {
  test('falsifiable golden assertions pass and leave committed goldens untouched', async () => {
    await withTempDirAsync('falsifiable-golden-ok', async (root) => {
      const output = baseOutput({ 'outputs.json': { 'overview.json': { open: 1 } } });
      writeGoldenFixture(root, 's-golden', output, {
        outputs: ['overview.json'],
        assert: [
          { golden: 'queue.json', covers: ['behaviour:demo.queue'] },
          { golden: 'forge-writes.jsonl', covers: ['behaviour:demo.writes'] },
          { golden: 'trace.json', covers: ['behaviour:demo.trace'] },
          { golden: 'outputs.json', covers: ['behaviour:demo.outputs'] },
        ],
      });
      const before = fs.readFileSync(path.join(root, 'e2e/scenarios/s-golden/golden/queue.json'), 'utf8');

      const report = await proveFalsifiable(root, { runScenario: async () => output });
      expect(report).toEqual({ checkedAssertions: 4, checkedTags: 4, failures: [] });
      expect(fs.readFileSync(path.join(root, 'e2e/scenarios/s-golden/golden/queue.json'), 'utf8')).toBe(before);
    });
  });

  test('empty forge-writes.jsonl and null queue.json goldens are still falsifiable', async () => {
    await withTempDirAsync('falsifiable-empty-golden', async (root) => {
      const output = baseOutput({ 'queue.json': null, 'forge-writes.jsonl': [] });
      writeGoldenFixture(root, 's-empty', output, {
        assert: [
          { golden: 'queue.json', covers: ['behaviour:demo.null-queue'] },
          { golden: 'forge-writes.jsonl', covers: ['behaviour:demo.empty-writes'] },
        ],
      });
      const report = await proveFalsifiable(root, { runScenario: async () => output });
      expect(report).toEqual({ checkedAssertions: 2, checkedTags: 2, failures: [] });
    });
  });

  test('flags a golden assertion that cannot fail (uncompared golden file or vacuous comparator)', async () => {
    await withTempDirAsync('falsifiable-golden-uncompared', async (root) => {
      const output = baseOutput();
      writeGoldenFixture(root, 's-uncompared', output, {
        assert: [
          { golden: 'outputs.json', covers: ['behaviour:demo.unproduced', 'script:ghost'] },
          { golden: 'notes.json', covers: ['behaviour:demo.ignored'] },
        ],
      });

      const report = await proveFalsifiable(root, { runScenario: async () => output });
      expect(report.checkedAssertions).toBe(2);
      expect(report.checkedTags).toBe(3);
      expect(report.failures.map(formatFailure)).toEqual([
        's-uncompared assertion 1 (behaviour:demo.unproduced): perturbed golden "outputs.json" still passed',
        's-uncompared assertion 1 (script:ghost): perturbed golden "outputs.json" still passed',
        's-uncompared assertion 2 (behaviour:demo.ignored): perturbed golden "notes.json" still passed',
      ]);

      // Even a valid golden name is flagged if the comparator itself cannot fail.
      writeGoldenFixture(root, 's-vacuous-cmp', output, {
        assert: [{ golden: 'queue.json', covers: ['behaviour:demo.vacuous-cmp'] }],
      });
      const vacuousReport = await proveFalsifiable(root, {
        runScenario: async () => output,
        compareGolden: () => [],
      });
      expect(vacuousReport.failures.map(formatFailure)).toContain(
        's-vacuous-cmp assertion 1 (behaviour:demo.vacuous-cmp): perturbed golden "queue.json" still passed',
      );
    });
  });

  test('flags an assertion with neither golden nor expect without needing scenario execution', async () => {
    await withTempDirAsync('falsifiable-unbacked', async (root) => {
      let ran = false;
      writeGoldenFixture(root, 's-unbacked', baseOutput(), {
        assert: [{ covers: ['behaviour:demo.unbacked'] }],
      });
      const report = await proveFalsifiable(root, {
        runScenario: async () => {
          ran = true;
          return baseOutput();
        },
      });
      expect(ran).toBe(false);
      expect(report.failures.map(formatFailure)).toEqual([
        's-unbacked assertion 1 (behaviour:demo.unbacked): assertion has neither golden nor expect and cannot fail',
      ]);
    });
  });

  test('distinguishes falsifiable expect assertions from vacuous and masked-vacuous expect assertions', async () => {
    await withTempDirAsync('falsifiable-expect', async (root) => {
      const output = baseOutput();
      writeGoldenFixture(root, 's-expect', output, {
        assert: [
          { expect: { exit: 0, step: 'forge-sync' }, covers: ['behaviour:demo.real-expect'] },
          { expect: {}, covers: ['behaviour:demo.empty-expect'] },
          { expect: { always: true }, covers: ['behaviour:demo.unknown-expect'] },
          { expect: { stdout_has: '' }, covers: ['behaviour:demo.empty-substr'] },
          { expect: { exit: 0, stdout_has: '' }, covers: ['behaviour:demo.masked-empty-substr'] },
          { expect: { exit: 0, always: true }, covers: ['behaviour:demo.masked-unknown'] },
        ],
      });
      const report = await proveFalsifiable(root, { runScenario: async () => output });
      expect(report.checkedAssertions).toBe(6);
      expect(report.checkedTags).toBe(6);
      expect(report.failures.map(formatFailure)).toEqual([
        's-expect assertion 2 (behaviour:demo.empty-expect): inverted expectation still passed',
        's-expect assertion 3 (behaviour:demo.unknown-expect): inverted expectation clause(s) [always] still passed',
        's-expect assertion 4 (behaviour:demo.empty-substr): inverted expectation clause(s) [stdout_has] still passed',
        's-expect assertion 5 (behaviour:demo.masked-empty-substr): inverted expectation clause(s) [stdout_has] still passed',
        's-expect assertion 6 (behaviour:demo.masked-unknown): inverted expectation clause(s) [always] still passed',
      ]);
    });
  });

  test('records runner and comparator errors as falsifiability failures instead of aborting', async () => {
    await withTempDirAsync('falsifiable-errors', async (root) => {
      const output = baseOutput();
      writeGoldenFixture(root, 's-runner-err', output, {
        assert: [{ golden: 'queue.json', covers: ['behaviour:demo.runner-err'] }],
      });
      writeGoldenFixture(root, 's-cmp-err', output, {
        assert: [{ golden: 'queue.json', covers: ['behaviour:demo.cmp-err'] }],
      });

      const report = await proveFalsifiable(root, {
        runScenario: async (dir) => {
          if (path.basename(dir) === 's-runner-err') throw new Error('boom-run');
          return output;
        },
        compareGolden: () => {
          throw new Error('boom-compare');
        },
      });
      expect(report.failures.map(formatFailure)).toEqual([
        's-cmp-err assertion 1 (behaviour:demo.cmp-err): baseline golden could not be compared: boom-compare',
        's-runner-err assertion 1 (behaviour:demo.runner-err): scenario failed to run: boom-run',
      ]);
    });
  });

  test('needsUncheckedRun detects expect and non-standard golden assertions', () => {
    expect(needsUncheckedRun({ id: 'a', assert: [{ golden: 'queue.json' }] })).toBe(false);
    expect(needsUncheckedRun({ id: 'b', outputs: ['x.json'], assert: [{ golden: 'outputs.json' }] })).toBe(false);
    expect(needsUncheckedRun({ id: 'c', assert: [{ golden: 'outputs.json' }] })).toBe(true);
    expect(needsUncheckedRun({ id: 'd', assert: [{ expect: { exit: 0 } }] })).toBe(true);
  });

  test('flags a broken baseline rather than reporting a false falsifiable pass', async () => {
    await withTempDirAsync('falsifiable-broken-base', async (root) => {
      const output = baseOutput();
      writeGoldenFixture(root, 's-red-golden', baseOutput({ 'queue.json': { issues: {} } }), {
        assert: [{ golden: 'queue.json', covers: ['behaviour:demo.red-golden'] }],
      });
      writeGoldenFixture(root, 's-red-expect', output, {
        assert: [{ expect: { exit: 1 }, covers: ['behaviour:demo.red-expect'] }],
      });

      const report = await proveFalsifiable(root, { runScenario: async () => output });
      expect(report.failures.map((f) => `${f.scenarioId}:${f.tag}`)).toEqual([
        's-red-expect:behaviour:demo.red-expect',
        's-red-golden:behaviour:demo.red-golden',
      ]);
      expect(report.failures[0].reason).toContain('baseline expectation already fails');
      expect(report.failures[1].reason).toContain('baseline golden mismatch');
    });
  });

  test('refuses a golden path that escapes golden/ and skips untagged scenarios', async () => {
    await withTempDirAsync('falsifiable-escape-and-skip', async (root) => {
      const ranIds: string[] = [];
      const output = baseOutput();
      writeGoldenFixture(root, 's-untagged', output, {});
      writeGoldenFixture(root, 's-escape', output, {
        assert: [{ golden: '../scenario.json', covers: ['behaviour:demo.escape'] }],
      });

      const report = await proveFalsifiable(root, {
        runScenario: async (dir) => {
          ranIds.push(path.basename(dir));
          return output;
        },
      });
      expect(ranIds).toEqual(['s-escape']);
      expect(report.failures.map(formatFailure)).toEqual([
        's-escape assertion 1 (behaviour:demo.escape): golden path "../scenario.json" is invalid or escapes golden/',
      ]);
    });
  });
});
