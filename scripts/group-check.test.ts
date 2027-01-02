import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runGroupCheck } from './group-check.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const SCRIPT = path.resolve(import.meta.dir, 'group-check.ts');
const fixture = (name: string): string => path.join(import.meta.dir, 'lib', 'fixtures', 'group-plans', name);

const run = (args: string[], cwd: string = import.meta.dir) => {
  const r = Bun.spawnSync(['bun', 'run', SCRIPT, ...args], { cwd });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

describe('runGroupCheck', () => {
  const planText = fs.readFileSync(fixture('missing-member.md'), 'utf-8');

  test('fewer than two members is a singleton and never refused', () => {
    expect(runGroupCheck({ planText, members: [12], config: {} })).toEqual({ ok: true, findings: [], skipped: 'singleton' });
  });

  test('a retired budget in the config is ignored and the fixed budget wins', () => {
    const config = { wave_scheduling: { pr_sizing: { max_loc: 50 } } };
    const result = runGroupCheck({ planText: fs.readFileSync(fixture('complete.md'), 'utf-8'), members: [12, 13], config });
    expect(result.findings).toEqual([]);
  });
});

describe('runGroupCheck per-initiative budget', () => {
  const complete = fs.readFileSync(fixture('complete.md'), 'utf-8');
  const withLoc = (loc: number) => complete.replace('- loc: 340', `- loc: ${loc}`);
  const config = { wave_scheduling: { pr_sizing: { initiatives: { x: { max_loc: 1000 }, tight: { max_loc: 300 } } } } };
  const codes = (r: ReturnType<typeof runGroupCheck>) => r.findings.map((f) => f.message).join('\n');

  test('a looser override accepts a plan over the global max_loc', () => {
    expect(runGroupCheck({ planText: withLoc(900), members: [12, 13], config }).ok).toBe(false);
    expect(runGroupCheck({ planText: withLoc(900), members: [12, 13], config, initiative: 'x' })).toEqual({ ok: true, findings: [] });
  });

  test('a tighter override refuses a plan the global budget allows', () => {
    expect(runGroupCheck({ planText: complete, members: [12, 13], config }).ok).toBe(true);
    const tight = runGroupCheck({ planText: complete, members: [12, 13], config, initiative: 'tight' });
    expect(tight.ok).toBe(false);
    expect(codes(tight)).toContain('max_loc');
  });

  test('an initiative with no override keeps the global result', () => {
    expect(runGroupCheck({ planText: complete, members: [12, 13], config, initiative: 'other' }).ok).toBe(true);
  });
});

describe('group-check CLI', () => {
  test('the lead entry initiative selects its override', () => {
    withTempDir('group-check-', (dir) => {
      const queue = path.join(dir, 'queue.json');
      const configPath = path.join(dir, 'config.json');
      fs.writeFileSync(configPath, JSON.stringify({ wave_scheduling: { pr_sizing: { initiatives: { tight: { max_loc: 300 } } } } }));
      const plan = path.join(dir, 'plan.md');
      fs.writeFileSync(plan, fs.readFileSync(fixture('complete.md'), 'utf-8').replace('- loc: 340', '- loc: 400'));
      const check = (initiative?: string) => {
        fs.writeFileSync(queue, JSON.stringify({ issues: { '12': { group_members: [12, 13], ...(initiative ? { initiative, milestone_id: 'M1' } : {}) } } }));
        return run(['--plan-file', plan, '--queue', queue, '--issue', '12', '--config', configPath]);
      };
      expect(check('tight').code).toBe(1);
      expect(check('tight').err).toContain('max_loc');
      expect(check().code).toBe(0);
    });
  });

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

  test('explicit nonexistent --config exits 2 instead of degrading to {} and bypassing solo_paths', () => {
    withTempDir('group-check-', (dir) => {
      const plan = path.join(dir, 'plan.md');
      fs.writeFileSync(
        plan,
        '## Touch-Paths\n- `db/users.ts`\n- `src/c.md`\n## Issues\n### #12\n- #12.1: x - test: `a.test.ts`\n### #13\n- #13.1: z - test: `a.test.ts`\n## Group Size\n- loc: 10\n- files: 2\n- domains: 2\n'
      );
      const realConfig = path.join(dir, 'config.json');
      fs.writeFileSync(realConfig, JSON.stringify({ wave_scheduling: { pr_sizing: { solo_paths: ['db/**'] } } }));
      const enforced = run(['--plan-file', plan, '--members', '12,13', '--config', realConfig]);
      expect(enforced.code).toBe(1);
      expect(enforced.err).toContain('solo-path');

      const missingConfig = path.join(dir, 'does-not-exist.json');
      const missing = run(['--plan-file', plan, '--members', '12,13', '--config', missingConfig]);
      expect(missing.code).toBe(2);
      expect(missing.err).toContain(missingConfig);
    });
  });

  test('--queue reads the labels of the members against solo_labels', () => {
    withTempDir('group-check-', (dir) => {
      const config = path.join(dir, 'config.json');
      fs.writeFileSync(config, JSON.stringify({ wave_scheduling: { pr_sizing: { solo_labels: ['release'] } } }));
      const queue = path.join(dir, 'queue.json');
      fs.writeFileSync(queue, JSON.stringify({ issues: { '12': { group_members: [12, 13] }, '13': { labels: ['release'] } } }));
      const result = run(['--plan-file', fixture('complete.md'), '--queue', queue, '--issue', '12', '--config', config]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('solo-label');
    });
  });

  test('explicit --config with malformed or non-object JSON exits 2', () => {
    withTempDir('group-check-', (dir) => {
      const badJson = path.join(dir, 'bad.json');
      fs.writeFileSync(badJson, '{not-json');
      expect(run(['--plan-file', fixture('complete.md'), '--members', '12,13', '--config', badJson]).code).toBe(2);

      const arrayJson = path.join(dir, 'array.json');
      fs.writeFileSync(arrayJson, '[]');
      const arrResult = run(['--plan-file', fixture('complete.md'), '--members', '12,13', '--config', arrayJson]);
      expect(arrResult.code).toBe(2);
      expect(arrResult.err).toContain('expected a JSON object');

      const nullJson = path.join(dir, 'null.json');
      fs.writeFileSync(nullJson, 'null');
      expect(run(['--plan-file', fixture('complete.md'), '--members', '12,13', '--config', nullJson]).code).toBe(2);
    });
  });

  test('omitted --config allows absent default .blackhole/config.json and loads it when present', () => {
    withTempDir('group-check-', (dir) => {
      const plan = path.join(dir, 'plan.md');
      fs.writeFileSync(
        plan,
        '## Touch-Paths\n- `db/users.ts`\n- `src/c.md`\n## Issues\n### #12\n- #12.1: x - test: `a.test.ts`\n### #13\n- #13.1: z - test: `a.test.ts`\n## Group Size\n- loc: 10\n- files: 2\n- domains: 2\n'
      );
      expect(run(['--plan-file', plan, '--members', '12,13'], dir).code).toBe(0);

      fs.mkdirSync(path.join(dir, '.blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'config.json'),
        JSON.stringify({ wave_scheduling: { pr_sizing: { solo_paths: ['db/**'] } } })
      );
      const enforced = run(['--plan-file', plan, '--members', '12,13'], dir);
      expect(enforced.code).toBe(1);
      expect(enforced.err).toContain('solo-path');
    });
  });

  test('unknown flags, valueless flags, empty values, and positional args exit 2', () => {
    withTempDir('group-check-', (dir) => {
      const plan = fixture('complete.md');
      const cfg = path.join(dir, 'config.json');
      fs.writeFileSync(cfg, '{}');

      const cases: string[][] = [
        ['--plan-file', plan, '--members', '12,13', '--confg', cfg],
        ['--plan-file', plan, '--members', '12,13', '--unknown'],
        ['--plan-file', plan, '--members', '12,13', `--config=${cfg}`],
        ['--plan-file', plan, '--members', '12,13', '--config'],
        ['--plan-file', plan, '--config', '--members', '12,13'],
        ['--plan-file', plan, '--config', '--config', cfg, '--members', '12,13'],
        ['--plan-file', plan, '--members', '12,13', '--config', ''],
        ['--plan-file', plan, '--members', '12,13', '--config', '   '],
        ['--plan-file', '   ', '--members', '12,13'],
        ['--plan-file', plan, '--members', '   '],
        ['--plan-file', plan, '--members'],
        ['--plan-file', '--members', '12,13'],
        ['--plan-file', plan, '--members', '12,13', 'extra-positional'],
        ['--plan-file', plan, '--members', '12,13', '-c', cfg],
        ['--plan-file', plan, '--members', '12,13', '--'],
      ];
      for (const args of cases) {
        const r = run(args, dir);
        expect(r.code, `expected exit 2 for ${JSON.stringify(args)}`).toBe(2);
      }
    });
  });

  test('conflicting --members/--queue/--issue combinations and valueless --queue/--issue exit 2', () => {
    withTempDir('group-check-', (dir) => {
      const plan = fixture('complete.md');
      const queue = path.join(dir, 'queue.json');
      fs.writeFileSync(queue, JSON.stringify({ issues: { '12': { group_members: [12, 13] } } }));

      const cases: string[][] = [
        ['--plan-file', plan, '--members', '12,13', '--queue'],
        ['--plan-file', plan, '--members', '12,13', '--issue', '12'],
        ['--plan-file', plan, '--members', '12,13', '--issue'],
        ['--plan-file', plan, '--members', '12,13', '--queue', queue, '--issue', '12'],
        ['--plan-file', plan, '--queue', queue],
        ['--plan-file', plan, '--queue', queue, '--issue'],
        ['--plan-file', plan, '--queue', queue, '--issue', '   '],
        ['--plan-file', plan, '--issue', '12'],
      ];
      for (const args of cases) {
        const r = run(args, dir);
        expect(r.code, `expected exit 2 for ${JSON.stringify(args)}`).toBe(2);
      }
    });
  });
});
