import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDirAsync } from '../test-fixtures.ts';
import type { ScenarioOutput } from './golden.ts';
import { formatFailure, proveFalsifiable } from './falsifiable.ts';
import { SCENARIOS_DIR } from './scenarios.ts';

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

const prove = async (
  output: ScenarioOutput,
  assert: unknown[],
  over: { steps?: unknown[]; stubbed?: (stub: ReadonlySet<string>) => ScenarioOutput; seedQueue?: unknown; extra?: Record<string, unknown> } = {},
) => {
  let lines: string[] = [];
  await withTempDirAsync('falsifiable', async (root) => {
    writeGoldenFixture(root, 's', output, { assert, ...(over.steps ? { steps: over.steps } : {}), ...over.extra });
    if (over.seedQueue !== undefined) write(root, 'e2e/scenarios/s/seed/.blackhole/queue.json', JSON.stringify(over.seedQueue));
    const report = await proveFalsifiable(root, {
      runScenario: async (_dir, options) => (options?.stub ? (over.stubbed?.(options.stub) ?? output) : output),
    });
    lines = report.failures.map(formatFailure);
  });
  return lines;
};

const run = (name: string, stdout: string, exit = 0) => ({ step: 1, kind: 'run', name, args: [], exit, stdout });

describe('proveFalsifiable links each tag to the behaviour', () => {
  test('#2904 unrelated tags on an empty golden of a real scenario are all refused', async () => {
    await withTempDirAsync('falsifiable-unrelated', async (root) => {
      const dir = path.join(root, 'e2e/scenarios/owner-rulings');
      fs.cpSync(path.join(SCENARIOS_DIR, 'owner-rulings'), dir, { recursive: true });
      const file = path.join(dir, 'scenario.json');
      const scenario = JSON.parse(fs.readFileSync(file, 'utf8'));
      scenario.assert = [{ golden: 'forge-writes.jsonl', covers: ['vcode:V-SOLID-01#trigger', 'vcode:V-SOLID-01#near-miss', 'script:merge-train', 'behaviour:anything.at-all'] }];
      fs.writeFileSync(file, JSON.stringify(scenario));
      const report = await proveFalsifiable(root);
      expect(report.failures.map((f) => f.tag)).toEqual(scenario.assert[0].covers);
    });
  });

  test('a vcode trigger needs its id in a step output; a near-miss needs the same script quiet in another step', async () => {
    const output = baseOutput({ 'trace.json': [run('gate', 'V-AAA-01: bad\n', 1), run('gate', ''), run('other', 'fine\n')] });
    expect(await prove(output, [{ golden: 'trace.json', covers: ['vcode:V-AAA-01#trigger', 'vcode:V-AAA-01#near-miss'] }])).toEqual([]);
    expect(await prove(output, [{ golden: 'trace.json', covers: ['vcode:V-AAA-02#trigger', 'vcode:V-AAA-02#near-miss'] }])).toEqual([
      's assertion 1 (vcode:V-AAA-02#trigger): no step output in trace.json reports V-AAA-02',
      's assertion 1 (vcode:V-AAA-02#near-miss): no script that reports V-AAA-02 also runs without reporting it in trace.json',
    ]);
  });

  test('a longer code id or an argument does not count, and a trigger and near-miss cannot share one observation', async () => {
    const output = baseOutput({ 'trace.json': [{ ...run('gate', 'V-AAA-010\n'), args: ['V-AAA-01'] }] });
    expect(await prove(output, [{ golden: 'trace.json', covers: ['vcode:V-AAA-01#trigger'] }])).toHaveLength(1);
    const single = baseOutput({ 'trace.json': [run('gate', 'V-AAA-01: bad\n', 1)] });
    expect(await prove(single, [{ golden: 'trace.json', covers: ['vcode:V-AAA-01#near-miss'] }])).toHaveLength(1);
  });

  test('a script tag on trace.json needs a step of that script that printed something', async () => {
    const output = baseOutput({ 'trace.json': [run('gate', 'ok\n'), run('mute', '')] });
    expect(await prove(output, [{ golden: 'trace.json', covers: ['script:gate'] }], { steps: [{ run: 'gate' }, { run: 'mute' }] })).toEqual([]);
    expect(await prove(output, [{ golden: 'trace.json', covers: ['script:mute', 'script:ghost'] }], { steps: [{ run: 'gate' }, { run: 'mute' }] })).toEqual([
      's assertion 1 (script:mute): trace.json is unchanged without mute',
      's assertion 1 (script:ghost): no step runs ghost',
    ]);
  });

  test('a script tag on another golden needs that golden to change when the script is stubbed', async () => {
    const output = baseOutput();
    const steps = [{ run: 'writer' }, { run: 'reader' }];
    const stubbed = (stub: ReadonlySet<string>) => (stub.has('writer') ? baseOutput({ 'forge-writes.jsonl': [] }) : output);
    expect(await prove(output, [{ golden: 'forge-writes.jsonl', covers: ['script:writer', 'script:reader'] }], { steps, stubbed })).toEqual([
      's assertion 1 (script:reader): forge-writes.jsonl is unchanged without reader',
    ]);
  });

  test('a behaviour tag needs a golden its steps produce', async () => {
    const output = baseOutput();
    const stubbed = () => baseOutput({ 'forge-writes.jsonl': [] });
    expect(await prove(output, [{ golden: 'forge-writes.jsonl', covers: ['behaviour:a.b'] }], { stubbed })).toEqual([]);
    expect(await prove(output, [{ golden: 'queue.json', covers: ['behaviour:a.b'] }], { stubbed })).toEqual([
      's assertion 1 (behaviour:a.b): queue.json is unchanged without forge-sync',
    ]);
    expect(await prove(baseOutput({ 'forge-writes.jsonl': [] }), [{ golden: 'forge-writes.jsonl', covers: ['behaviour:a.b'] }])).toEqual([
      's assertion 1 (behaviour:a.b): golden "forge-writes.jsonl" is empty',
    ]);
  });

  test('a transition tag needs an issue that moved along that edge between seed and golden queue', async () => {
    const output = baseOutput();
    const seedQueue = { issues: { '7': { status: 'blocked' } } };
    expect(await prove(output, [{ golden: 'queue.json', covers: ['transition:blocked->ready', 'transition:ready->merged'] }], { seedQueue })).toEqual([
      's assertion 1 (transition:ready->merged): no queue entry moves ready->merged from seed to golden queue.json',
    ]);
  });

  test('a hook tag needs its pattern id reported with that decision', async () => {
    const output = baseOutput({ 'trace.json': [run('e2e-hook-replay', '  env: 2 deny, 0 allow\n')] });
    expect(await prove(output, [{ golden: 'trace.json', covers: ['hook:env#deny', 'hook:env#allow', 'hook:pem#deny'] }])).toEqual([
      's assertion 1 (hook:env#allow): no step output in trace.json reports a env allow',
      's assertion 1 (hook:pem#deny): no step output in trace.json reports a pem deny',
    ]);
  });

  test('a malformed tag, an unbacked assertion and an escaping golden are refused', async () => {
    const output = baseOutput();
    expect(await prove(output, [{ golden: 'queue.json', covers: ['nonsense'] }, { covers: ['behaviour:a.b'] }, { golden: '../scenario.json', covers: ['behaviour:a.b'] }])).toEqual([
      's assertion 1 (nonsense): malformed tag',
      's assertion 2 (behaviour:a.b): assertion names no golden file of this scenario',
      's assertion 3 (behaviour:a.b): assertion names no golden file of this scenario',
    ]);
  });

  test('a golden mismatch or a scenario that cannot run is a failure, not an abort', async () => {
    await withTempDirAsync('falsifiable-errors', async (root) => {
      const output = baseOutput();
      writeGoldenFixture(root, 's-red', baseOutput({ 'queue.json': { issues: {} } }), { assert: [{ golden: 'queue.json', covers: ['behaviour:a.b'] }] });
      writeGoldenFixture(root, 's-throws', output, { assert: [{ golden: 'queue.json', covers: ['behaviour:a.b'] }] });
      writeGoldenFixture(root, 's-untagged', output, {});
      const ran: string[] = [];
      const report = await proveFalsifiable(root, {
        runScenario: async (dir) => {
          ran.push(path.basename(dir));
          if (path.basename(dir) === 's-throws') throw new Error('boom-run');
          return output;
        },
      });
      expect(ran).toEqual(['s-red', 's-throws']);
      expect(report.failures.map((f) => `${f.scenarioId}: ${f.reason.split(':')[0]}`)).toEqual([
        's-red: golden mismatch',
        's-throws: scenario failed to run',
      ]);
    });
  });
});
