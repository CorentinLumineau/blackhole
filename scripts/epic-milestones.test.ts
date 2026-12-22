import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { makeTempDir } from './lib/fs.ts';

const dir = makeTempDir('epic-milestones');
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const SCRIPT = path.join(import.meta.dir, 'epic-milestones.ts');

const write = (name: string, body: unknown): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(body));
  return file;
};

const run = (...args: string[]) => {
  const result = Bun.spawnSync(['bun', 'run', SCRIPT, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
};

const sharedGoal = {
  epic: 10,
  children: [
    { number: 11, goal: 'same' },
    { number: 12, goal: 'same', depends_on: [11] },
  ],
};

describe('epic-milestones CLI', () => {
  test('inactive PR-sizing engine yields issue mode, one plan per child with a null id', () => {
    // The input asks for milestone mode (one plan for the shared goal); only an applied inactive --config yields two.
    const input = write('shared.json', { ...sharedGoal, mode: 'milestone' });
    const config = write('inactive-config.json', {});
    const { code, out } = run('--input', input, '--config', config);
    expect(code).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.mode).toBe('issue');
    expect(parsed.plans).toHaveLength(2);
    expect(parsed.plans.map((p: { milestone_plan_id: string | null }) => p.milestone_plan_id)).toEqual([null, null]);
    expect(parsed.plans.map((p: { lead: number }) => p.lead)).toEqual([11, 12]);
  });

  test('missing --input exits 2 with usage', () => {
    const { code, err } = run();
    expect(code).toBe(2);
    expect(err).toContain('epic-milestones: missing required flag --input');
    expect(err).toContain('Usage:');
  });

  test('milestone cycle exits 1 and names the milestone ids', () => {
    const input = write('cycle.json', {
      epic: 10,
      mode: 'milestone',
      children: [
        { number: 11, goal: 'A' },
        { number: 12, goal: 'B', depends_on: [11] },
        { number: 13, goal: 'A', depends_on: [12] },
      ],
    });
    const { code, err } = run('--input', input);
    expect(code).toBe(1);
    expect(err).toContain('10-m1');
    expect(err).toContain('10-m2');
  });

  test('--config without a value is rejected with usage', () => {
    const input = write('ok.json', sharedGoal);
    const { code, err } = run('--input', input, '--config');
    expect(code).toBe(2);
    expect(err).toContain('Usage:');
  });

  test('an invalid input mode is rejected', () => {
    const input = write('bad-mode.json', { ...sharedGoal, mode: 'bogus' });
    const { code, err } = run('--input', input);
    expect(code).toBe(1);
    expect(err).toContain("mode must be 'issue' or 'milestone'");
  });
});
