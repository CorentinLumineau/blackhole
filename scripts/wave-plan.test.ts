import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.join(import.meta.dir, 'wave-plan.ts');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const p = (gain: number, effort: number) => ({ gain, effort, priority: gain * (11 - effort) });
function campaign(queue: unknown, config: unknown = { repo: 'o/a', parallel_max: 4 }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-plan-'));
  dirs.push(dir);
  if (queue !== null) fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(queue));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  return dir;
}
const run = (...args: string[]) => {
  const r = Bun.spawnSync(['bun', SCRIPT, ...args], { stderr: 'pipe', stdout: 'pipe' });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
};
const GATES = [
  '--pace', JSON.stringify({ verdict: 'HOLD', concurrency: 4, reasons: [], wake_at: null }),
  '--usage', JSON.stringify({ verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null }),
  '--resource', JSON.stringify({ verdict: 'go', batch_size: 4, reasons: [] }),
];
const light = { issues: { '1': { status: 'ready', pareto: p(8, 5) }, '2': { status: 'ready', pareto: p(10, 1) } } };
const heavy = { issues: { '1': { status: 'ready', phase: 'implement', pareto: p(8, 5), route: { task_type: 'feature' } } } };

describe('wave-plan plan', () => {
  test('a heavy candidate without --resource exits 2 naming the flag, printing no plan', () => {
    const r = run('plan', '--campaign-dir', campaign(heavy), '--pace', GATES[1], '--usage', GATES[3]);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    const line = r.err.split('\n').find((l) => l.startsWith('wave-plan:')) ?? '';
    expect(line).toContain('missing --resource');
    expect(line).not.toContain('--pace');
    expect(line).not.toContain('--usage');
  });

  test('all three gates given: exit 0 and a parsable plan', () => {
    const r = run('plan', '--campaign-dir', campaign(heavy), ...GATES);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ slots: 4, units: [{ id: 'o/a#1', step: 'implement', weight: 'heavy' }], missingGates: [] });
  });

  test('a gate flag may be a file path', () => {
    const file = path.join(campaign(null), 'resource.json');
    fs.writeFileSync(file, GATES[5]);
    const r = run('plan', '--campaign-dir', campaign(heavy), GATES[0], GATES[1], GATES[2], GATES[3], '--resource', file);
    expect(r.code).toBe(0);
  });

  test('light-only candidates need no gates, and open slots with nothing to spawn print idle', () => {
    const r = run('plan', '--campaign-dir', campaign(light));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).units.map((u: { issue: number }) => u.issue)).toEqual([2, 1]);
    const idle = JSON.parse(run('plan', '--campaign-dir', campaign({ issues: { '1': { status: 'ready' } } })).out);
    expect(idle).toMatchObject({ idle: true, units: [] });
  });

  test('an unknown flag, a bad --parallel-max or no subcommand exits 2 with the usage line', () => {
    const dir = campaign(light);
    for (const args of [['plan', '--bogus'], ['plan', '--parallel-max', 'x'], ['--campaign-dir', dir]]) {
      const r = run(...args, '--campaign-dir', dir);
      expect(r.code).toBe(2);
      expect(r.err).toContain('Usage:');
    }
  });

  test('a missing queue exits 1 naming the path', () => {
    const dir = campaign(null);
    const r = run('plan', '--campaign-dir', dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain(path.join(dir, 'queue.json'));
  });

  test('config wave_scheduling.hot_files_max_one_per_wave holds the second unit touching a hot file', () => {
    const queue = { issues: {
      '1': { status: 'ready', pareto: p(9, 1), touch_paths: ['*.ts'] },
      '2': { status: 'ready', pareto: p(8, 1), touch_paths: ['x.*'] },
    } };
    const config = { repo: 'o/a', parallel_max: 4, wave_scheduling: { hot_files_max_one_per_wave: ['x.ts'] } };
    const r = run('plan', '--campaign-dir', campaign(queue, config));
    expect(JSON.parse(r.out).units.map((u: { issue: number }) => u.issue)).toEqual([1]);
    expect(r.err).toContain('held o/a#2: hot-file');
    const noHot = run('plan', '--campaign-dir', campaign(queue));
    expect(JSON.parse(noHot.out).units.map((u: { issue: number }) => u.issue)).toEqual([1, 2]);
  });

  test('two campaign dirs sharing a repo name get distinct @dir ids', () => {
    const a = campaign(light, {});
    const b = campaign(light, {});
    const r = run('plan', '--campaign-dir', a, '--campaign-dir', b, '--parallel-max', '8');
    const ids = JSON.parse(r.out).units.map((u: { id: string }) => u.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids.some((i: string) => i.includes(`@${b}#`))).toBe(true);
  });

  test('--parallel-max overrides the config value', () => {
    const r = run('plan', '--campaign-dir', campaign(light), '--parallel-max', '1');
    expect(JSON.parse(r.out).units).toHaveLength(1);
  });

  test('two --campaign-dir share one slot pool and name units repo#issue', () => {
    const a = campaign(light, { repo: 'o/a', parallel_max: 3 });
    const b = campaign({ issues: { '1': { status: 'ready', pareto: p(9, 1) } } }, { repo: 'o/b', parallel_max: 3 });
    const plan = JSON.parse(run('plan', '--campaign-dir', a, '--campaign-dir', b).out);
    expect(plan.slots).toBe(3);
    expect(plan.units.map((u: { id: string }) => u.id)).toEqual(['o/a#2', 'o/a#1', 'o/b#1']);
  });

  test('--write creates wave-plan.json beside the first queue and leaves no .tmp', () => {
    const dir = campaign(light);
    const r = run('plan', '--write', '--campaign-dir', dir);
    expect(r.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'wave-plan.json'), 'utf-8'))).toEqual(JSON.parse(r.out));
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('plan is read-only on queue.json', () => {
    const dir = campaign(light);
    const before = fs.readFileSync(path.join(dir, 'queue.json'));
    run('plan', '--campaign-dir', dir);
    expect(fs.readFileSync(path.join(dir, 'queue.json')).equals(before)).toBe(true);
  });
});

describe('wave-plan check-batch', () => {
  const queue = { issues: { '1': { status: 'ready', pareto: p(8, 5) }, '5': { status: 'in-flight', pr: 9, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES' } } } };
  test('exits 1 naming the new issue and the skipped drain item', () => {
    const r = run('check-batch', '1', '--campaign-dir', campaign(queue));
    expect(r.code).toBe(1);
    expect(r.err).toContain('#1');
    expect(r.err).toContain('#5');
  });
  test('prints the batch and exits 0 when the drain item is in it', () => {
    const r = run('check-batch', '5,1', '--campaign-dir', campaign(queue));
    expect(r.code).toBe(0);
    expect(r.out).toBe('[5,1]');
  });
  test('--light-only ignores a heavy drain step; a malformed list exits 2', () => {
    expect(run('check-batch', '1', '--light-only', '--campaign-dir', campaign(queue)).code).toBe(0);
    expect(run('check-batch', 'x', '--campaign-dir', campaign(queue)).code).toBe(2);
  });
});
