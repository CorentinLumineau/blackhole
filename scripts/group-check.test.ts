import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runGroupCheck } from './group-check.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const SCRIPT = path.resolve(import.meta.dir, 'group-check.ts');
const fixture = (name: string): string => path.join(import.meta.dir, 'lib', 'fixtures', 'group-plans', name);

const run = (args: string[]) => {
  const r = Bun.spawnSync(['bun', 'run', SCRIPT, ...args], { cwd: import.meta.dir });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

describe('runGroupCheck', () => {
  const planText = fs.readFileSync(fixture('missing-member.md'), 'utf-8');

  test('fewer than two members is a singleton and never refused', () => {
    expect(runGroupCheck({ planText, members: [12], config: {} })).toEqual({ ok: true, findings: [], skipped: 'singleton' });
  });

  test('budgets come from the config', () => {
    const config = { wave_scheduling: { pr_sizing: { max_loc: 50 } } };
    const result = runGroupCheck({ planText: fs.readFileSync(fixture('complete.md'), 'utf-8'), members: [12, 13], config });
    expect(result.findings.map((f) => f.message)).toEqual(['loc 340 exceeds 50 (wave_scheduling.pr_sizing.max_loc)']);
  });
});

describe('group-check CLI', () => {
  test('the complete fixture exits 0 with ok: true', () => {
    const r = run(['--plan-file', fixture('complete.md'), '--members', '12,13']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).ok).toBe(true);
  });

  test('a missing member exits 1 and the message names #13', () => {
    const r = run(['--plan-file', fixture('missing-member.md'), '--members', '12,13']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('#13');
  });

  test('an unmapped criterion exits 1 and names #12.2', () => {
    const r = run(['--plan-file', fixture('unmapped-criterion.md'), '--members', '12,13']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('#12.2');
  });

  test('an over-budget plan names loc and max_loc', () => {
    const r = run(['--plan-file', fixture('over-budget.md'), '--members', '12,13']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('loc 9000');
    expect(r.err).toContain('max_loc');
  });

  test('members come from the lead issue group_members in a queue', () => {
    withTempDir('group-check-', (dir) => {
      const queue = path.join(dir, 'queue.json');
      fs.writeFileSync(queue, JSON.stringify({ issues: { '12': { group_members: [12, 13] } } }));
      const r = run(['--plan-file', fixture('missing-member.md'), '--queue', queue, '--issue', '12']);
      expect(r.code).toBe(1);
      expect(r.err).toContain('#13');
    });
  });

  test('a lead issue absent from the queue exits 2', () => {
    withTempDir('group-check-', (dir) => {
      const queue = path.join(dir, 'queue.json');
      fs.writeFileSync(queue, JSON.stringify({ issues: { '12': { group_members: [12, 13] } } }));
      const r = run(['--plan-file', fixture('complete.md'), '--queue', queue, '--issue', '99']);
      expect(r.code).toBe(2);
      expect(r.err).toContain('#99');
    });
  });

  test('a present lead entry with fewer than two members is a skipped singleton', () => {
    withTempDir('group-check-', (dir) => {
      const queue = path.join(dir, 'queue.json');
      fs.writeFileSync(queue, JSON.stringify({ issues: { '12': {} } }));
      const r = run(['--plan-file', fixture('complete.md'), '--queue', queue, '--issue', '12']);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).skipped).toBe('singleton');
    });
  });

  test('neither or both member sources exit 2', () => {
    expect(run(['--plan-file', fixture('complete.md')]).code).toBe(2);
    expect(run(['--plan-file', fixture('complete.md'), '--members', '1,2', '--queue', 'q.json']).code).toBe(2);
  });

  test('an unreadable plan exits 2', () => {
    expect(run(['--plan-file', '/nonexistent/plan.md', '--members', '12,13']).code).toBe(2);
  });
});
