import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { acquireClaims, claimHolder, gitClaimStore, releaseClaims } from './lib/claim-ref.ts';
import { ensureHeartbeatForCampaign, realDeps, type RegistryDeps } from './peer-campaigns.ts';

const SCRIPT = path.join(import.meta.dir, 'wave-plan.ts');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const p = (gain: number, effort: number) => ({ gain, effort, priority: gain * (11 - effort) });
function campaign(queue: unknown, config: unknown = { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4 }): string {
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
  '--pace', JSON.stringify({ verdict: 'ok', reasons: [], wake_at: null }),
  '--usage', JSON.stringify({ verdict: 'GO', workers: 4, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null }),
  '--resource', JSON.stringify({ verdict: 'go', batch_size: 4, reasons: [] }),
];
const light = { issues: { '1': { status: 'ready', pareto: p(8, 5) }, '2': { status: 'ready', pareto: p(10, 1) } } };
const heavy = { issues: { '1': { status: 'ready', phase: 'implement', pareto: p(8, 5), route: { task_type: 'feature' } } } };

describe('wave-plan plan', () => {
  test('holds a ready issue under a label of decisions.owner_gate.hold_labels', () => {
    const queue = { issues: { '1': { status: 'ready', pareto: p(8, 5), labels: ['wait'] } } };
    const r = run('plan', '--campaign-dir', campaign(queue, { repo: 'o/a', docs_governance: { enabled: false }, decisions: { owner_gate: { hold_labels: ['wait'] } } }), ...GATES);
    expect(JSON.parse(r.out)).toMatchObject({ units: [], held: [{ id: 'o/a#1', reason: 'owner' }] });
  });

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

  test('#2938 two ready issues whose globs cover one file are not planned in the same wave', () => {
    const queue = { issues: { '1': { status: 'ready', pareto: p(10, 1), touch_paths: ['scripts/lib/pace-*.ts'] }, '2': { status: 'ready', pareto: p(8, 5), touch_paths: ['scripts/lib/pace-gate.ts'] } } };
    const r = run('plan', '--campaign-dir', campaign(queue));
    expect(JSON.parse(r.out).held).toMatchObject([{ id: 'o/a#2', reason: 'overlap' }]);
  });

  test.each<[string, number, unknown]>([
    ['a degrade verdict without batch_size', 5, { verdict: 'degrade' }],
    ['an unknown verdict name', 5, { verdict: 'DEFER', batch_size: 0, reasons: [] }],
    ['an empty object', 5, {}],
    ['a pace verdict', 5, JSON.parse(GATES[1])],
    ['a usage verdict passed as --pace', 1, JSON.parse(GATES[3])],
    ['a pace verdict passed as --usage', 3, JSON.parse(GATES[1])],
    ['an empty --usage', 3, {}],
    ['an empty --pace', 1, {}],
  ])('#2938 %s exits 2 naming the flag', (_name, at, value) => {
    const gates = [...GATES];
    gates[at] = JSON.stringify(value);
    const r = run('plan', '--campaign-dir', campaign(heavy), ...gates);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain(`${gates[at - 1]} needs the`);
  });

  test('#2938 every verdict value of each gate is accepted', () => {
    const dir = campaign(heavy);
    const planned = (at: number, value: unknown) => {
      const gates = [...GATES];
      gates[at] = JSON.stringify(value);
      return run('plan', '--campaign-dir', dir, ...gates).code;
    };
    for (const verdict of ['STOP-NEW', 'THROTTLE', 'ok', 'unavailable']) expect(planned(1, { verdict, reasons: ['r'], wake_at: null })).toBe(0);
    for (const verdict of ['GO', 'NO-SPAWN', 'STOP-WORKERS', 'NO-NEW-STARTS', 'STOP-CAMPAIGN', 'PACE-WAIT', 'SKIP', 'unavailable']) {
      expect(planned(3, { schema_version: 1, verdict, workers: 0, reasons: ['r'], wake_at: 1800000000, hours_to_reset: null, weekly_fit: null, five_hour_pct: 12.5, weekly_pct: null })).toBe(0);
    }
    for (const verdict of ['go', 'degrade', 'defer', 'unavailable']) expect(planned(5, { verdict, batch_size: 1, reasons: ['r'] })).toBe(0);
  });

  test('#2938 the stdout of each gate CLI is accepted unchanged', () => {
    const dir = campaign(heavy);
    const gate = (script: string, ...args: string[]) => {
      const r = Bun.spawnSync(['bun', path.join(import.meta.dir, script), ...args], { stderr: 'pipe', stdout: 'pipe', cwd: dir });
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    const config = path.join(dir, 'config.json');
    const windows = JSON.stringify({ five_hour: { used_percentage: 10, resets_at: 1800003600 }, seven_day: { used_percentage: 20, resets_at: 1800600000 } });
    const pace = gate('pace-gate.ts', '--config', config, '--cache', path.join(dir, 'no-cache.json'), '--host', 'claude');
    const resource = gate('resource-gate.ts', '--requested', '4');
    const usages = [
      gate('usage-budget.ts', '--parallel-max', '4', '--config', config, '--host', 'generic'),
      gate('usage-budget.ts', '--floor', '50', '--config', config, '--usage', windows, '--now', '1800000000'),
      gate('usage-budget.ts', '--floor', '50', '--config', config, '--host', 'generic'),
    ];
    for (const usage of usages) expect(run('plan', '--campaign-dir', dir, '--pace', pace, '--usage', usage, '--resource', resource).err).not.toContain('needs the');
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

  test('an unreadable gate verdict file or corrupt config.json exits 1 cleanly', () => {
    const dir = campaign(heavy);
    const missing = path.join(dir, 'missing-pace.json');
    const rMissing = run('plan', '--campaign-dir', dir, '--pace', missing, '--usage', GATES[3], '--resource', GATES[5]);
    expect(rMissing.code).toBe(1);
    expect(rMissing.out).toBe('');
    expect(rMissing.err).toContain('wave-plan: cannot read --pace');
    expect(rMissing.err).toContain(missing);

    const badGate = path.join(dir, 'bad-pace.json');
    fs.writeFileSync(badGate, '{not json');
    const rBadGate = run('plan', '--campaign-dir', dir, '--pace', badGate, '--usage', GATES[3], '--resource', GATES[5]);
    expect(rBadGate.code).toBe(1);
    expect(rBadGate.out).toBe('');
    expect(rBadGate.err).toContain('wave-plan: cannot read --pace');

    const badConfigDir = campaign(light);
    fs.writeFileSync(path.join(badConfigDir, 'config.json'), '{not json');
    const rBadConfig = run('plan', '--campaign-dir', badConfigDir);
    expect(rBadConfig.code).toBe(1);
    expect(rBadConfig.out).toBe('');
    expect(rBadConfig.err).toContain('wave-plan: cannot read the config');
  });

  test('config wave_scheduling.hot_files_max_one_per_wave holds the second unit touching a hot file', () => {
    const queue = { issues: {
      '1': { status: 'ready', pareto: p(9, 1), touch_paths: ['*.ts'] },
      '2': { status: 'ready', pareto: p(8, 1), touch_paths: ['x.*'] },
    } };
    const config = { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, wave_scheduling: { hot_files_max_one_per_wave: ['x.ts'] } };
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
    expect(ids.some((i: string) => i.includes(`@${a}#`))).toBe(true);
    expect(ids.filter((i: string) => !i.includes('@'))).toEqual([]);
  });

  test('--parallel-max overrides the config value', () => {
    const r = run('plan', '--campaign-dir', campaign(light), '--parallel-max', '1');
    expect(JSON.parse(r.out).units).toHaveLength(1);
  });

  test('a worker_cap recorded in run-context.json caps the wave below the config parallel_max', () => {
    const dir = campaign(light);
    fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ route: { worker_cap: 1 } }));
    const plan = JSON.parse(run('plan', '--campaign-dir', dir).out);
    expect(plan.slots).toBe(1);
    expect(plan.units).toHaveLength(1);
  });

  test('a run-context.json that does not parse plans no wave, since its worker_cap is unknown', () => {
    const dir = campaign(light);
    fs.writeFileSync(path.join(dir, 'run-context.json'), '{not json');
    const r = run('plan', '--campaign-dir', dir);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('wave-plan: cannot read the recorded worker cap');
  });

  test('two --campaign-dir share one slot pool and name units repo#issue', () => {
    const a = campaign(light, { repo: 'o/a', parallel_max: 3 });
    const b = campaign({ issues: { '1': { status: 'ready', pareto: p(9, 1) } } }, { repo: 'o/b', parallel_max: 3 });
    const plan = JSON.parse(run('plan', '--campaign-dir', a, '--campaign-dir', b).out);
    expect(plan.slots).toBe(3);
    expect(plan.units.map((u: { id: string }) => u.id)).toEqual(['o/a#2', 'o/b#1', 'o/a#1']);
  });

  test('two --campaign-dir are each judged on their own campaign files', () => {
    const governed = campaign(heavy, { repo: 'o/a', docs_governance: { enabled: true }, parallel_max: 4 });
    const plain = campaign(heavy, { repo: 'o/b', docs_governance: { enabled: false }, parallel_max: 4 });
    const plan = JSON.parse(run('plan', '--campaign-dir', governed, '--campaign-dir', plain, ...GATES).out);
    expect(plan.held).toMatchObject([{ id: 'o/a#1', reason: 'dispatch-refused' }]);
    expect(plan.units.map((u: { id: string }) => u.id)).toEqual(['o/b#1']);
  });

  test('--write creates wave-plan.json beside the first queue and leaves no .tmp', () => {
    const dir = campaign(light);
    const r = run('plan', '--write', '--campaign-dir', dir);
    expect(r.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'wave-plan.json'), 'utf-8'))).toEqual(JSON.parse(r.out));
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('ready issues carrying decisions.owner_gate.pending_label (or default needs-owner) are held as owner and never scheduled', () => {
    const queue = {
      issues: {
        '1': { status: 'ready', pareto: p(10, 1), labels: ['needs-owner'] },
        '2': { status: 'ready', pareto: p(8, 2), labels: ['blackhole/backlog'] },
      },
    };
    const r = run('plan', '--campaign-dir', campaign(queue, { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, decisions: { owner_gate: { pending_label: 'needs-owner', approved_label: 'owner-approved' } } }));
    expect(r.code).toBe(0);
    const plan = JSON.parse(r.out);
    expect(plan.units.map((u: { issue: number }) => u.issue)).toEqual([2]);
    expect(plan.held).toEqual([{ id: 'o/a#1', issue: 1, reason: 'owner' }]);
    expect(r.err).toContain('held o/a#1: owner');
  });

  test('a ready issue still carrying the park label needs-owner is scheduled when no owner_gate block is configured', () => {
    const queue = { issues: { '1': { status: 'ready', pareto: p(10, 1), labels: ['needs-owner'] } } };
    const r = run('plan', '--campaign-dir', campaign(queue, { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4 }));
    expect(r.code).toBe(0);
    const plan = JSON.parse(r.out);
    expect(plan.units.map((u: { issue: number }) => u.issue)).toEqual([1]);
    expect(plan.held).toEqual([]);
  });

  test('plan is read-only on queue.json', () => {
    const dir = campaign(light);
    const before = fs.readFileSync(path.join(dir, 'queue.json'));
    run('plan', '--campaign-dir', dir);
    expect(fs.readFileSync(path.join(dir, 'queue.json')).equals(before)).toBe(true);
  });
});

describe('wave-plan check-batch', () => {
  const queue = { issues: { '1': { status: 'ready', pareto: p(8, 5) }, '5': { status: 'in-flight', pr: 9, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES' } } } };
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
  test('a corrupt queue.json or config.json exits 1 cleanly', () => {
    const badQueue = campaign(queue);
    fs.writeFileSync(path.join(badQueue, 'queue.json'), '{not json');
    const rq = run('check-batch', '1', '--campaign-dir', badQueue);
    expect(rq.code).toBe(1);
    expect(rq.out).toBe('');
    expect(rq.err).toContain('wave-plan: cannot read the queue');

    for (const raw of ['null', '[]', '"corrupt"']) {
      const nonObj = campaign(queue);
      fs.writeFileSync(path.join(nonObj, 'queue.json'), raw);
      const rNonObj = run('check-batch', '1', '--campaign-dir', nonObj);
      expect(rNonObj.code).toBe(1);
      expect(rNonObj.out).toBe('');
      expect(rNonObj.err).toContain('wave-plan: cannot read the queue');
    }

    const badConfig = campaign(queue);
    fs.writeFileSync(path.join(badConfig, 'config.json'), '{not json');
    const rc = run('check-batch', '1', '--campaign-dir', badConfig);
    expect(rc.code).toBe(1);
    expect(rc.out).toBe('');
    expect(rc.err).toContain('wave-plan: cannot read the config');
  });
});

describe('wave-plan check', () => {
  const drain = { issues: {
    '1': { status: 'in-flight', phase: 'review', pr: 11, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } },
    '2': { status: 'ready', pareto: p(9, 2) },
  } };
  const proposal = (units: unknown[]) => ['--proposal', JSON.stringify({ units })];
  const newUnit = { id: 'o/a#2', step: 'plan', chain: ['plan', 'implement', 'review'] };
  const fixRound = { id: 'o/a#1', step: 'fix-round', chain: ['fix-round'] };

  test('a refusal exits 1, names the drain item and prints the expected plan, writing no receipt (V-WAVE-01)', () => {
    const dir = campaign(drain);
    const r = run('check', '--campaign-dir', dir, ...GATES, ...proposal([newUnit]));
    expect(r.code).toBe(1);
    expect(r.err).toContain('R2: drain first: o/a#1');
    expect(JSON.parse(r.err.split('expected plan: ')[1]).units.map((u: { id: string }) => u.id)).toEqual(['o/a#1', 'o/a#2']);
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);
  });

  test('an accepted proposal exits 0 and writes the receipt, holding exactly the approved set, in every dir', () => {
    const a = campaign(drain);
    const b = campaign({ issues: {} }, { repo: 'o/b', parallel_max: 4 });
    const r = run('check', '--campaign-dir', a, '--campaign-dir', b, ...GATES, ...proposal([fixRound]));
    expect(r.code).toBe(0);
    const receipts = [a, b].map((d) => JSON.parse(fs.readFileSync(path.join(d, 'wave-receipt.json'), 'utf-8')));
    expect(receipts[0]).toEqual(receipts[1]);
    expect(receipts[0].units.map((u: { id: string }) => u.id)).toEqual(['o/a#1']);
    expect(receipts[0].slots).toMatchObject({ light_only: false });
    expect(receipts[0].slots.test_slots).toBeLessThanOrEqual(receipts[0].slots.slots);
    expect(receipts[0].receipt_id).toBe(JSON.parse(r.out).receipt_id);
    expect(fs.readdirSync(a).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('a missing proposal or unknown flag exits 2; a missing or unparseable queue or a missing gate for a heavy step exits 3', () => {
    expect(run('check', '--campaign-dir', campaign(drain)).code).toBe(2);
    expect(run('check', '--bogus', '--proposal', '{}').code).toBe(2);
    expect(run('check', '--campaign-dir', campaign(null), ...proposal([])).code).toBe(3);
    const torn = campaign(drain);
    fs.writeFileSync(path.join(torn, 'queue.json'), '{not json');
    const unread = run('check', '--campaign-dir', torn, ...proposal([]));
    expect(unread.code).toBe(3);
    expect(unread.err).toContain('wave-plan: cannot read the queue');
    const r = run('check', '--campaign-dir', campaign(drain), ...proposal([fixRound]));
    expect(r.code).toBe(3);
    expect(r.err).toContain('--pace');
  });

  test('a missing or malformed gate verdict file exits 3 (input unreadable, not proposal violation)', () => {
    const dir = campaign(drain);
    const missing = path.join(dir, 'nonexistent.json');
    for (const [flag, idx] of [['pace', 1], ['usage', 3], ['resource', 5]] as const) {
      const gates = [...GATES];
      gates[idx] = missing;
      const r = run('check', '--campaign-dir', dir, ...gates, ...proposal([fixRound]));
      expect(r.code).toBe(3);
      expect(r.out).toBe('');
      expect(r.err).toContain(`wave-plan: cannot read --${flag}`);
      expect(r.err).toContain(missing);
    }
    const rGh = run('check', '--campaign-dir', dir, ...GATES, '--gh-budget', missing, ...proposal([fixRound]));
    expect(rGh.code).toBe(3);
    expect(rGh.out).toBe('');
    expect(rGh.err).toContain('wave-plan: cannot read --gh-budget');

    const bad = path.join(dir, 'corrupt-pace.json');
    fs.writeFileSync(bad, '{not json');
    const rBad = run('check', '--campaign-dir', dir, '--pace', bad, '--usage', GATES[3], '--resource', GATES[5], ...proposal([fixRound]));
    expect(rBad.code).toBe(3);
    expect(rBad.out).toBe('');
    expect(rBad.err).toContain('wave-plan: cannot read --pace');
    expect(rBad.err).toContain(bad);
  });

  test('a corrupt config.json exits 3 (input unreadable, not proposal violation)', () => {
    const dir = campaign(drain);
    fs.writeFileSync(path.join(dir, 'config.json'), '{not json');
    const r = run('check', '--campaign-dir', dir, ...GATES, ...proposal([fixRound]));
    expect(r.code).toBe(3);
    expect(r.out).toBe('');
    expect(r.err).toContain('wave-plan: cannot read the config');
    expect(r.err).toContain('config.json');

    const dirNull = campaign(drain);
    fs.writeFileSync(path.join(dirNull, 'config.json'), 'null');
    const rNull = run('check', '--campaign-dir', dirNull, ...GATES, ...proposal([fixRound]));
    expect(rNull.code).toBe(3);
    expect(rNull.out).toBe('');
    expect(rNull.err).toContain('wave-plan: cannot read the config');
  });

  test('a non-object queue.json (null, array, or primitive) exits 3 and writes no receipt', () => {
    for (const raw of ['null', '[]', '"corrupt"']) {
      const dir = campaign(drain);
      fs.writeFileSync(path.join(dir, 'queue.json'), raw);
      const r = run('check', '--campaign-dir', dir, ...GATES, ...proposal([]));
      expect(r.code).toBe(3);
      expect(r.out).toBe('');
      expect(r.err).toContain('wave-plan: cannot read the queue');
      expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);
    }
  });

  test('a missing or malformed --proposal file exits 2 cleanly, while a valid --proposal file exits 0', () => {
    const dir = campaign(drain);
    const missing = path.join(dir, 'no-proposal.json');
    const rMissing = run('check', '--campaign-dir', dir, ...GATES, '--proposal', missing);
    expect(rMissing.code).toBe(2);
    expect(rMissing.out).toBe('');
    expect(rMissing.err).toContain('wave-plan: cannot read --proposal');
    expect(rMissing.err).toContain(missing);

    const corrupt = path.join(dir, 'bad-proposal.json');
    fs.writeFileSync(corrupt, '{not json');
    const rCorrupt = run('check', '--campaign-dir', dir, ...GATES, '--proposal', corrupt);
    expect(rCorrupt.code).toBe(2);
    expect(rCorrupt.out).toBe('');
    expect(rCorrupt.err).toContain('wave-plan: cannot read --proposal');
    expect(rCorrupt.err).toContain(corrupt);

    const valid = path.join(dir, 'proposal.json');
    fs.writeFileSync(valid, JSON.stringify({ units: [fixRound] }));
    const rValid = run('check', '--campaign-dir', dir, ...GATES, '--proposal', valid);
    expect(rValid.code).toBe(0);

    const rNulls = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units: [fixRound], actions: null, skips: null }));
    expect(rNulls.code).toBe(0);
  });

  test('a malformed unit, action or skip exits 2 with the usage line, and every id shape `plan` prints is accepted', () => {
    const dir = campaign(drain);
    const units = [{ ...newUnit, id: 4047 }, { ...newUnit, id: 'o/a' }, { step: 'plan' }, { ...newUnit, chain: 'plan' }, 'o/a#2', null];
    const malformed = [...units.map((unit) => ({ units: [fixRound, unit] })), ...[[null], {}].flatMap((list) => [{ units: [fixRound], actions: list }, { units: [fixRound], skips: list }])];
    for (const bad of malformed) {
      const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify(bad));
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).toContain('--proposal needs {"units"');
      expect(r.err).toContain('wave-plan.ts check --proposal');
    }
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);

    // A nested GitLab group, a campaign without `config.repo`, and two campaign dirs of one repo: refused by the rules, not as bad usage.
    for (const id of ['group/sub/repo#1', 'repo#1', 'o/a@/srv/a/.blackhole#1']) {
      const r = run('check', '--campaign-dir', dir, ...GATES, ...proposal([{ ...newUnit, id }]));
      expect(r.code).toBe(1);
      expect(r.err).toContain(`R1: ${id} cannot run now`);
    }
  });
});

describe('wave-plan check R6', () => {
  const dirWithPlan = (paths: number, config: unknown = { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4 }) => {
    const dir = campaign(heavy, config);
    fs.mkdirSync(path.join(dir, 'plans'));
    const touch = Array.from({ length: paths }, (_, i) => `- \`scripts/f${i}.ts\``).join('\n');
    fs.writeFileSync(path.join(dir, 'plans', 'issue-1.md'), `## Touch-Paths\n${touch}\n\n## Task Breakdown\n- [ ] **T0** a\n`);
    return dir;
  };
  const implementProposal = (dir: string) => {
    const plan = JSON.parse(run('plan', '--campaign-dir', dir, ...GATES).out);
    expect(plan.units.map((u: { step: string }) => u.step)).toEqual(['implement']);
    return ['--proposal', JSON.stringify({ units: plan.units })];
  };

  test('one issue whose plan touches 13 files is accepted at implement', () => {
    const dir = dirWithPlan(13);
    expect(run('check', '--campaign-dir', dir, ...GATES, ...implementProposal(dir)).code).toBe(0);
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(true);
  });

  test('a plan within budget, or no plan file, is accepted', () => {
    const within = dirWithPlan(3);
    expect(run('check', '--campaign-dir', within, ...GATES, ...implementProposal(within)).code).toBe(0);
    const none = campaign(heavy);
    expect(run('check', '--campaign-dir', none, ...GATES, ...implementProposal(none)).code).toBe(0);
  });

  test('an invalid pr_sizing block exits 2', () => {
    const dir = dirWithPlan(3, { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, wave_scheduling: { pr_sizing: { mode: 'both' } } });
    // `plan` reads the same block, so the proposal comes from a valid campaign and only `check` meets the bad one.
    expect(run('check', '--campaign-dir', dir, ...GATES, ...implementProposal(dirWithPlan(3))).code).toBe(2);
  });
});

describe('pace-log --receipt', () => {
  test('records the receipt without --planned', () => {
    const dir = campaign(null);
    const receipt = path.join(dir, 'wave-receipt.json');
    fs.writeFileSync(receipt, JSON.stringify({ receipt_id: 'r1', units: [{ id: 'o/a#1' }], held: [{ id: 'o/a#2', reason: 'owner' }], slots: { slots: 4, test_slots: 0, light_only: true } }));
    const log = path.join(dir, 'pace-log.jsonl');
    const r = Bun.spawnSync(['bun', path.join(import.meta.dir, 'pace-log.ts'), '--receipt', receipt, '--pace', JSON.stringify({ verdict: 'ok', reasons: [] }), '--log', log], { stderr: 'pipe', stdout: 'pipe' });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString())).toMatchObject({ planned: 1, receipt: { receipt_id: 'r1', units: ['o/a#1'], light_only: true, held: ['o/a#2: owner'] } });
  });
});

describe('wave-plan check multi-repo receipt', () => {
  const GUARD = path.join(import.meta.dir, 'lib', 'state-write-guard.ts');
  const guardExit = (dir: string, candidate: unknown) => {
    const tmp = path.join(dir, 'queue.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify({ issues: candidate }));
    return Bun.spawnSync(['bun', GUARD, '--tmp', tmp, '--live', path.join(dir, 'queue.json'), '--entity-key', 'issues'], { stderr: 'pipe', stdout: 'pipe' }).exitCode;
  };

  test('one check writes the same receipt into both dirs, and each dir binds only its own repo units', () => {
    const queueA = { issues: { '1': { status: 'ready', pareto: p(8, 5) } } };
    const queueB = { issues: { '1': { status: 'ready', pareto: p(9, 1) }, '2': { status: 'ready', pareto: p(1, 10) } } };
    const a = campaign(queueA, { repo: 'o/a', parallel_max: 3 });
    const b = campaign(queueB, { repo: 'o/b', parallel_max: 3 });
    const dirsArgs = ['--campaign-dir', a, '--campaign-dir', b, '--parallel-max', '1'];
    const plan = JSON.parse(run('plan', ...dirsArgs).out);
    expect(plan.units.map((u: { id: string }) => u.id)).toEqual(['o/a#1']);

    const checked = run('check', '--proposal', JSON.stringify({ units: plan.units }), ...dirsArgs, ...GATES);
    expect(checked.code).toBe(0);
    const receiptA = fs.readFileSync(path.join(a, 'wave-receipt.json'));
    expect(receiptA.equals(fs.readFileSync(path.join(b, 'wave-receipt.json')))).toBe(true);
    expect(JSON.parse(receiptA.toString()).receipt_id).toBe(JSON.parse(checked.out).receipt_id);

    // Repo b's issue 1 shares a number with the receipted o/a#1 and is still not held in dir b.
    expect(guardExit(b, { '1': { status: 'in-flight', phase: 'handle', pareto: p(9, 1) }, '2': { status: 'ready', pareto: p(1, 10) } })).toBe(1);
    expect(guardExit(a, { '1': { status: 'in-flight', phase: 'handle', pareto: p(8, 5) } })).toBe(0);
    expect(guardExit(b, { '1': { status: 'ready', pareto: p(9, 1) }, '2': { status: 'in-flight', phase: 'handle', pareto: p(1, 10) } })).toBe(1);
  });

  test('with one slot for two repos, the turn goes to the other repo, and the same wave can be checked twice', () => {
    const ready = { issues: { '1': { status: 'ready', pareto: p(8, 5) } } };
    const two = ['o/a', 'o/b'].map((repo) => campaign(ready, { repo, docs_governance: { enabled: false } }));
    const args = [...two.flatMap((d) => ['--campaign-dir', d]), '--parallel-max', '1', ...GATES];
    const planned = () => JSON.parse(run('plan', ...args).out).units;
    const first = planned();
    expect(first.map((u: { id: string }) => u.id)).toEqual(['o/a#1']);
    const check = () => run('check', '--proposal', JSON.stringify({ units: first }), ...args);
    const [once, twice] = [check(), check()];
    expect([once.code, twice.code]).toEqual([0, 0]);
    expect(JSON.parse(twice.out).receipt_id).toBe(JSON.parse(once.out).receipt_id);
    expect(planned().map((u: { id: string }) => u.id)).toEqual(['o/b#1']);
  });

  test('the config open pull request cap and default paths reach the planner', () => {
    const issues = Object.fromEntries([1, 2, 3].map((n) => [n, { status: 'ready', pareto: p(8, 5) }]));
    const cap = (max: unknown) => run('plan', '--campaign-dir', campaign({ issues }, { repo: 'o/a', wave_scheduling: { max_open_agent_prs: max } }));
    expect(JSON.parse(cap(2).out).held).toEqual([{ id: 'o/a#3', issue: 3, reason: 'open-pr-cap', detail: ['2 of 2 pull requests open or on the way'] }]);
    expect(cap(0)).toMatchObject({ code: 2, out: '' });

    const plannedWithHeld = (facts: object) => {
      const heldPr = { '80': { status: 'ready', phase: 'review', pr: 81, pareto: p(8, 5), ...facts } };
      const dir = campaign({ issues: { ...issues, ...heldPr } }, { repo: 'o/a', wave_scheduling: { max_open_agent_prs: 3 } });
      fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-12-17', text: 't', refs: [81], answer: 'hold' }] }));
      return JSON.parse(run('plan', '--campaign-dir', dir).out).units.map((u: { issue: number }) => u.issue);
    };
    expect(plannedWithHeld({ pr_facts: { state: 'open', draft: true } })).toEqual([1, 2, 3]);
    // Marked ready, or a draft state the sync did not read: the pull request counts, as in `claim.ts`.
    expect(plannedWithHeld({ pr_facts: { state: 'open', draft: false } })).toEqual([1, 2]);
    expect(plannedWithHeld({ pr_facts: { state: 'open' } })).toEqual([1, 2]);
    expect(plannedWithHeld({})).toEqual([1, 2]);

    const milestone = {
      issues: { '1': { status: 'ready', pareto: p(8, 5), touch_paths: ['src/a/x.ts'] }, '2': { status: 'ready', pareto: p(8, 5), touch_paths: ['src/b/y.ts'] } },
      initiatives: { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }] } },
    };
    const units = (extra: object) => JSON.parse(run('plan', '--campaign-dir', campaign(milestone, { repo: 'o/a', scaling: { floor: 1, cap: 4 }, ...extra })).out).units.map((u: { id: string }) => u.id);
    expect(units({})).toEqual(['o/a#1', 'o/a#2']);
    expect(units({ default_touch_paths: ['src/b/y.ts'] })).toEqual(['o/a#1']);
  });

  test('#3403 open_agent_prs counts other lanes open PRs with pr: null, excludes held drafts and locally merged PRs, and keeps P0/drain exempt', () => {
    const otherHeld = { status: 'blocked', pr: null, notes: 'another lane: in-progress:codex' };
    const ownDone = { status: 'merged', phase: 'done', pr: 90 };
    const ownDrain = { status: 'ready', phase: 'review', pr: 101, route: {}, pareto: p(8, 5), pr_facts: { state: 'open', draft: false } };
    const baseQueue = {
      open_agent_prs: [
        { number: 90, draft: false }, // locally marked merged before next sync -> excluded
        { number: 101, draft: false },
        { number: 201, draft: false },
        { number: 202, draft: true }, // other lane's draft
      ],
      issues: {
        '9': ownDone,
        '10': ownDrain,
        '11': otherHeld,
        '12': otherHeld,
        '1': { status: 'ready', pareto: p(8, 5) },
        '2': { status: 'ready', labels: ['priority:P0'], pareto: p(8, 5) },
      },
    };
    // Cap 3, 3 open agent PRs (101, 201, 202; 90 is merged): #1 is held open-pr-cap, #10 (drain) and #2 (P0) proceed.
    const dir = campaign(baseQueue, { repo: 'o/a', wave_scheduling: { max_open_agent_prs: 3 } });
    const atCap = JSON.parse(run('plan', '--campaign-dir', dir).out);
    expect(atCap.units.map((u: { issue: number; kind: string }) => [u.issue, u.kind])).toEqual([
      [10, 'drain'],
      [2, 'new'],
    ]);
    expect(atCap.held.filter((h: { reason: string }) => h.reason === 'open-pr-cap').map((h: { issue: number }) => h.issue)).toEqual([1]);

    // Holding other lane's draft PR #202 drops the open count to 2, freeing room for #1 (without P0).
    const dirNoP0 = campaign(
      { ...baseQueue, issues: { '9': ownDone, '11': otherHeld, '12': otherHeld, '1': { status: 'ready', pareto: p(8, 5) } } },
      { repo: 'o/a', wave_scheduling: { max_open_agent_prs: 3 } },
    );
    expect(JSON.parse(run('plan', '--campaign-dir', dirNoP0).out).held.filter((h: { reason: string }) => h.reason === 'open-pr-cap')).toEqual([
      { id: 'o/a#1', issue: 1, reason: 'open-pr-cap', detail: ['3 of 3 pull requests open or on the way'] },
    ]);
    fs.writeFileSync(path.join(dirNoP0, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-12-17', text: 'hold', refs: [202], answer: 'hold' }] }));
    expect(JSON.parse(run('plan', '--campaign-dir', dirNoP0).out).units.map((u: { issue: number }) => u.issue)).toEqual([1]);
    // If PR #202 is marked ready (draft: false) or draft is unknown, it counts again.
    for (const entry of [{ number: 202, draft: false }, { number: 202 }]) {
      const q = JSON.parse(fs.readFileSync(path.join(dirNoP0, 'queue.json'), 'utf8'));
      q.open_agent_prs = [{ number: 101, draft: false }, { number: 201, draft: false }, entry];
      fs.writeFileSync(path.join(dirNoP0, 'queue.json'), JSON.stringify(q));
      expect(JSON.parse(run('plan', '--campaign-dir', dirNoP0).out).units).toEqual([]);
    }
  });

  test('a finished entry with an old draft fact does not take the pull request it shares with a live entry out of the count', () => {
    const live = { status: 'ready', phase: 'review', pr: 81, route: {}, pareto: p(8, 5) };
    const issuesWith = (facts: object) => ({ '80': { status: 'closed', phase: 'done', pr: 81, pr_facts: { state: 'open', draft: true } }, '82': { ...live, ...facts }, '1': { status: 'ready', pareto: p(8, 5) } });
    for (const queue of [{ issues: issuesWith({ pr_facts: { state: 'open', draft: false } }) }, { issues: issuesWith({}), open_agent_prs: [] }]) {
      const dir = campaign(queue, { repo: 'o/a', wave_scheduling: { max_open_agent_prs: 1 } });
      fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-12-17', text: 'hold', refs: [81], answer: 'hold' }] }));
      expect(JSON.parse(run('plan', '--campaign-dir', dir).out).held).toContainEqual({ id: 'o/a#1', issue: 1, reason: 'open-pr-cap', detail: ['1 of 1 pull requests open or on the way'] });
    }
  });

  test('each campaign keeps its own protected zones', () => {
    const queue = {
      issues: { '1': { status: 'ready', pareto: p(8, 5), touch_paths: ['src/a.ts'] }, '2': { status: 'ready', pareto: p(8, 5), touch_paths: ['db/u.ts'] } },
      initiatives: { ini: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }] } },
    };
    const open = campaign(queue, { repo: 'o/a' });
    const zoned = campaign(queue, { repo: 'o/b', wave_scheduling: { pr_sizing: { solo_paths: ['db/**'] } } });
    const units = JSON.parse(run('plan', '--campaign-dir', open, '--campaign-dir', zoned, '--parallel-max', '8').out).units;
    expect(units.map((u: { id: string; members?: number[] }) => [u.id, u.members]).sort()).toEqual([['o/a#1', [1, 2]], ['o/b#1', undefined], ['o/b#2', undefined]]);
  });

  test('a single --campaign-dir writes exactly one receipt', () => {
    const dir = campaign(light);
    const plan = JSON.parse(run('plan', '--campaign-dir', dir, '--parallel-max', '1').out);
    const checked = run('check', '--proposal', JSON.stringify({ units: plan.units }), '--campaign-dir', dir, '--parallel-max', '1', ...GATES);
    expect(checked.code).toBe(0);
    expect(fs.readdirSync(dir).filter((f) => f === 'wave-receipt.json')).toEqual(['wave-receipt.json']);
  });
});

describe('wave-plan check groups (R6)', () => {
  const MILESTONE = { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, wave_scheduling: { pr_sizing: { consumer_gate_ready: true, ac_tag_pattern: 'x' } } };
  const ISSUE_MODE = { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, wave_scheduling: { pr_sizing: { consumer_gate_ready: false, ac_tag_pattern: 'x' } } };
  const member = (paths: string[]) => ({ status: 'ready', phase: 'implement', pareto: p(8, 5), route: { task_type: 'feature' }, ac_count: 2, size: 'size:s', epic_parent: 10, touch_paths: paths });
  const pair = { issues: { '1': member(['scripts/a/**']), '2': member(['src/b/**']) } };
  const separate = (dir: string) => {
    const plan = JSON.parse(run('plan', '--campaign-dir', dir, ...GATES).out);
    return { plan, units: plan.units.map((u: { id: string; step: string; chain: string[] }) => ({ id: u.id, step: u.step, chain: u.chain })) };
  };

  test('milestone mode: two issues the proposer would merge are one unit, and proposing them apart exits 1', () => {
    const dir = campaign(pair, MILESTONE);
    const { plan } = separate(dir);
    expect(plan.units.map((u: { id: string; members?: number[] }) => [u.id, u.members])).toEqual([['o/a#1', [1, 2]]]);
    const lead = plan.units[0];
    const apart = [{ id: 'o/a#1', step: lead.step, chain: lead.chain }, { id: 'o/a#2', step: lead.step, chain: lead.chain }];
    const refused = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units: apart }));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('should be one unit');
    expect(refused.err).toContain('o/a#1');
    expect(refused.err).toContain('o/a#2');
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);
  });

  test('milestone mode: the grouped proposal exits 0 and the receipt carries the members', () => {
    const dir = campaign(pair, MILESTONE);
    const { units } = separate(dir);
    const ok = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units }));
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out).units).toMatchObject([{ id: 'o/a#1', members: [1, 2] }]);
  });

  test('issue mode: the same two issues are two units and proposing them apart exits 0', () => {
    const dir = campaign(pair, ISSUE_MODE);
    const { units } = separate(dir);
    expect(units.map((u: { id: string }) => u.id)).toEqual(['o/a#1', 'o/a#2']);
    expect(run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units })).code).toBe(0);
  });

  test('a group whose plan touches 13 files is refused with R6 and max_files, also under a retired max_files in the config', () => {
    for (const retired of [{}, { max_files: 20 }]) {
      const dir = campaign(pair, { ...MILESTONE, wave_scheduling: { pr_sizing: { ...MILESTONE.wave_scheduling.pr_sizing, ...retired } } });
      fs.mkdirSync(path.join(dir, 'plans'));
      const touch = Array.from({ length: 13 }, (_, i) => `- \`scripts/f${i}.ts\``).join('\n');
      fs.writeFileSync(path.join(dir, 'plans', 'issue-1.md'), `## Touch-Paths\n${touch}\n\n## Task Breakdown\n- [ ] **T0** a\n`);
      const { units } = separate(dir);
      expect(units).toHaveLength(1);
      const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units }));
      expect(r.code).toBe(1);
      expect(r.err).toContain('R6');
      expect(r.err).toContain('max_files');
      expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);
    }
  });

  test('a multi-member group unit trips R6 max_criteria at implement from its plan tasks', () => {
    const dir = campaign(pair, MILESTONE);
    fs.mkdirSync(path.join(dir, 'plans'));
    const tasks = Array.from({ length: 13 }, (_, i) => `- [ ] **T${i}** step`).join('\n');
    fs.writeFileSync(path.join(dir, 'plans', 'issue-1.md'), `## Touch-Paths\n- \`scripts/a.ts\`\n\n## Task Breakdown\n${tasks}\n`);
    const { units } = separate(dir);
    expect(units).toHaveLength(1);
    const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units }));
    expect(r.code).toBe(1);
    expect(r.err).toContain('R6');
    expect(r.err).toContain('max_criteria');
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);
  });
});

describe('wave-plan plan --record-milestones', () => {
  const ini = (extra: object = {}) => ({ a: { topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1, 2, 3], status: 'pending', ...extra }] } });
  const queue = () => ({
    issues: {
      '1': { status: 'ready', pareto: p(8, 5) },
      '2': { status: 'ready', pareto: p(8, 5) },
      '3': { status: 'merged', initiative: 'a', milestone_id: 'M1' },
    },
    initiatives: ini(),
  });
  const PLAN = ['plan', '--pace', GATES[1], '--usage', GATES[3], '--resource', GATES[5]];
  const queueOf = (dir: string) => fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8');

  test('without the flag the queue is untouched, with it the drop is recorded through the guard', () => {
    const dir = campaign(queue());
    const before = queueOf(dir);
    const read = run(...PLAN, '--campaign-dir', dir);
    expect(read.code).toBe(0);
    expect(JSON.parse(read.out).units[0]).toMatchObject({ id: 'o/a#1', members: [1, 2] });
    expect(JSON.parse(read.out).milestoneDrops).toHaveLength(1);
    expect(queueOf(dir)).toBe(before);

    const written = run(...PLAN, '--record-milestones', '--campaign-dir', dir);
    expect(written.code).toBe(0);
    const after = JSON.parse(queueOf(dir));
    expect(after.initiatives.a.milestones[0].issues).toEqual([1, 2, 3]);
    expect(after.initiatives.a.milestones[0].dropped).toEqual([{ issue: 3, reason: 'closed', at: expect.any(String) }]);
    expect(run(...PLAN, '--record-milestones', '--campaign-dir', dir).code).toBe(0);
    expect(JSON.parse(queueOf(dir)).initiatives.a.milestones[0].dropped).toHaveLength(1);
  });

  test('an initiative that broke a stop rule gets no unit from plan or check while the other one goes on, and the queue stays as it was', () => {
    const one = (issue: number, extra: object = {}) => ({ topic: 't', status: 'active', stop_rules: { max_consecutive_failures: 1 }, milestones: [{ id: 'M1', issues: [issue], status: 'pending' }], ...extra });
    const issues = { '1': { status: 'ready', pareto: p(10, 1) }, '2': { status: 'ready', pareto: p(8, 5) } };
    const dir = campaign({ issues, initiatives: { a: one(1, { failed_prs: [{ pr: 9, at: '2026-12-20T00:00:00Z' }] }), b: one(2) } });
    const before = queueOf(dir);
    const read = run(...PLAN, '--campaign-dir', dir);
    expect(JSON.parse(read.out).units.map((u: { id: string }) => u.id)).toEqual(['o/a#2']);
    expect(read.err).toContain('paused initiative a: max_consecutive_failures 1: 1 in a row, last: pull request #9 closed unmerged');
    expect(queueOf(dir)).toBe(before);
    const { step, chain } = JSON.parse(read.out).units[0];
    const check = (id: string) => run('check', '--campaign-dir', dir, ...GATES, '--no-pace-log', '--proposal', JSON.stringify({ units: [{ id, step, chain }], actions: [], skips: [] }));
    expect(check('o/a#1').code).toBe(1);
    expect(check('o/a#2').code).toBe(0);
    expect(run('check-batch', '1', '--campaign-dir', dir).err).toContain('paused initiative a');

    expect(run(...PLAN, '--record-milestones', '--campaign-dir', dir).code).toBe(0);
    expect(queueOf(dir)).toBe(before);
  });

  test('a stop rule that fires during a wave lets the running worker finish and starts nothing else of that initiative', () => {
    const stamp = { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-12-20T00:00:00Z' };
    const issues = {
      '1': { status: 'in-flight', phase: 'implement', pareto: p(9, 1), dispatch: stamp },
      '2': { status: 'ready', phase: 'plan', pareto: p(9, 1) },
      '3': { status: 'in-flight', phase: 'review', pr: 30, route: {}, pareto: p(9, 1) },
      '4': { status: 'ready', pareto: p(1, 10) },
    };
    const broke = { topic: 't', status: 'active', stop_rules: { max_consecutive_failures: 1 }, failed_prs: [{ pr: 9, at: '2026-12-20T00:00:00Z' }], milestones: [{ id: 'M1', issues: [1, 2, 3], status: 'in-flight' }] };
    const dir = campaign({ issues, initiatives: { a: broke } });
    const plan = JSON.parse(run(...PLAN, '--campaign-dir', dir).out);
    expect(plan.units.map((u: { id: string }) => u.id)).toEqual(['o/a#4']);
    expect(plan.scale.live).toBe(1);
    expect(plan.held).toContainEqual({ id: 'o/a#1', issue: 1, reason: 'running' });
    expect(plan.rest).toBeUndefined();
  });

  test('a result the guard refuses exits 1 and leaves the queue untouched', () => {
    const bad = queue();
    (bad.issues as Record<string, object>)['2'] = { status: 'ready', pareto: p(8, 5), initiative: 'a', milestone_id: 'Nope' };
    const dir = campaign(bad);
    const before = queueOf(dir);
    const r = run(...PLAN, '--record-milestones', '--campaign-dir', dir);
    expect(r.code).toBe(1);
    expect(queueOf(dir)).toBe(before);
  });
});

describe('wave-plan catchup autoscaling', () => {
  const sixReady = {
    issues: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [String(i + 1), { status: 'ready', pareto: p(9 - i, 1) }])),
  };
  const catchupUsage = (workers: number, withFloor = true) =>
    JSON.stringify({ verdict: 'GO', workers, reasons: [], wake_at: null, hours_to_reset: null, weekly_fit: null, ...(withFloor ? { floor_pct: 51.43 } : {}) });

  test('plan and check size slots from usage.workers when floor_pct is present without --parallel-max, while run mode clamps to config.parallel_max', () => {
    const dir = campaign(sixReady, { repo: 'o/a', parallel_max: 2 });
    const pace = ['--pace', JSON.stringify({ verdict: 'ok', reasons: [], wake_at: null })];
    const resource = ['--resource', JSON.stringify({ verdict: 'go', batch_size: 10, reasons: [] })];

    // Run mode (no floor_pct, no --catchup): clamped to config.parallel_max (2)
    const runPlan = JSON.parse(run('plan', '--campaign-dir', dir, ...pace, '--usage', catchupUsage(6, false), ...resource).out);
    expect(runPlan.slots).toBe(2);
    expect(runPlan.units).toHaveLength(2);

    // Catchup via floor_pct in usage: slots = 6 without --parallel-max
    const plan = JSON.parse(run('plan', '--campaign-dir', dir, ...pace, '--usage', catchupUsage(6, true), ...resource).out);
    expect(plan.slots).toBe(6);
    expect(plan.units).toHaveLength(6);

    // check agrees with plan and writes matching slots into wave-receipt.json
    const proposal = plan.units.map((u: { id: string; step: string; chain: string[] }) => ({ id: u.id, step: u.step, chain: u.chain }));
    const checked = run('check', '--campaign-dir', dir, ...pace, '--usage', catchupUsage(6, true), ...resource, '--proposal', JSON.stringify({ units: proposal }));
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.out).slots.slots).toBe(6);

    // Explicit --parallel-max overrides autoscaled slots as a per-invocation cap
    const capped = JSON.parse(run('plan', '--campaign-dir', dir, '--parallel-max', '3', ...pace, '--usage', catchupUsage(6, true), ...resource).out);
    expect(capped.slots).toBe(3);
    expect(capped.units).toHaveLength(3);
  });

  test('--catchup flag enables usage.workers sizing even without floor_pct, and resource gate still cuts testSlots', () => {
    const dir = campaign(sixReady, { repo: 'o/a', parallel_max: 2 });
    const pace = ['--pace', JSON.stringify({ verdict: 'ok', reasons: [], wake_at: null })];
    const resource = ['--resource', JSON.stringify({ verdict: 'go', batch_size: 3, reasons: [] })];
    const plan = JSON.parse(run('plan', '--catchup', '--campaign-dir', dir, ...pace, '--usage', catchupUsage(6, false), ...resource).out);
    expect(plan.slots).toBe(6);
    expect(plan.testSlots).toBe(3);

    const proposal = plan.units.map((u: { id: string; step: string; chain: string[] }) => ({ id: u.id, step: u.step, chain: u.chain }));
    const checked = run('check', '--catchup', '--campaign-dir', dir, ...pace, '--usage', catchupUsage(6, false), ...resource, '--proposal', JSON.stringify({ units: proposal }));
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.out).slots).toMatchObject({ slots: 6, test_slots: 3 });
  });
});

describe('wave-plan check automatic pace-log.jsonl writes', () => {
  const drain = { issues: {
    '1': { status: 'in-flight', phase: 'review', pr: 11, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } },
  } };
  const fixRound = { id: 'o/a#1', step: 'fix-round', chain: ['fix-round'] };

  test('writes wave-receipt.json and appends matching PaceRecord to pace-log.jsonl in one command', () => {
    const dir = campaign(drain);
    const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units: [fixRound] }));
    expect(r.code).toBe(0);
    const receipt = JSON.parse(fs.readFileSync(path.join(dir, 'wave-receipt.json'), 'utf-8'));
    const logPath = path.join(dir, 'pace-log.jsonl');
    expect(fs.existsSync(logPath)).toBe(true);
    const rows = fs.readFileSync(logPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      planned: 1,
      effective: 1,
      rate_limit_stop: false,
      pace: { verdict: 'ok' },
      usage: { verdict: 'GO', workers: 4 },
      receipt: { receipt_id: receipt.receipt_id, units: ['o/a#1'] },
    });
  });

  test('appends rate_limit_stop record when wave is held on STOP-NEW or usage pause', () => {
    const dirStop = campaign(drain);
    const stopPace = JSON.stringify({ verdict: 'STOP-NEW', reasons: ['seven_day 96% >= 95%'], wake_at: 1800003600 });
    const r1 = run('check', '--campaign-dir', dirStop, '--pace', stopPace, '--usage', GATES[3], '--resource', GATES[5], '--proposal', JSON.stringify({ units: [] }));
    expect(r1.code).toBe(0);
    const stopRows = fs.readFileSync(path.join(dirStop, 'pace-log.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(stopRows).toHaveLength(1);
    expect(stopRows[0]).toMatchObject({ planned: 0, effective: 0, rate_limit_stop: true, pace: { verdict: 'STOP-NEW' } });

    const dirPause = campaign(drain);
    const pauseUsage = JSON.stringify({ verdict: 'PACE-WAIT', workers: 0, reasons: ['at weekly line'], wake_at: 1800001800, hours_to_reset: 2, weekly_fit: null });
    const r2 = run('check', '--campaign-dir', dirPause, '--pace', GATES[1], '--usage', pauseUsage, '--resource', GATES[5], '--proposal', JSON.stringify({ units: [] }));
    expect(r2.code).toBe(0);
    const pauseRows = fs.readFileSync(path.join(dirPause, 'pace-log.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(pauseRows).toHaveLength(1);
    expect(pauseRows[0]).toMatchObject({ planned: 0, effective: 0, rate_limit_stop: true, usage: { verdict: 'PACE-WAIT', wake_at: 1800001800 } });
  });

  test('an approved wave stays approved when the diagnostic log cannot be written', () => {
    const dir = campaign(drain);
    fs.mkdirSync(path.join(dir, 'pace-log.jsonl'));
    const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units: [fixRound] }));
    expect(r.err).toContain('wave-plan: pace log not written');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).units).toHaveLength(1);
  });

  test('--no-pace-log skips writing pace-log.jsonl', () => {
    const dir = campaign(drain);
    const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units: [fixRound] }), '--no-pace-log');
    expect(r.code).toBe(0);
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'pace-log.jsonl'))).toBe(false);
  });

  test('calling pace-log.ts --receipt after wave-plan.ts check does not create a duplicate receipt_id row', () => {
    const dir = campaign(drain);
    const r = run('check', '--campaign-dir', dir, ...GATES, '--proposal', JSON.stringify({ units: [fixRound] }));
    expect(r.code).toBe(0);
    const receiptPath = path.join(dir, 'wave-receipt.json');
    const logPath = path.join(dir, 'pace-log.jsonl');
    const legacy = Bun.spawnSync(
      ['bun', path.join(import.meta.dir, 'pace-log.ts'), '--receipt', receiptPath, '--pace', GATES[1], '--usage', GATES[3], '--log', logPath],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(legacy.exitCode).toBe(0);
    const rows = fs.readFileSync(logPath, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0].receipt.receipt_id).toBe(JSON.parse(r.out).receipt_id);
  });
});

describe('wave-plan --gh-budget', () => {
  const budget = (verdict: string) => JSON.stringify({ verdict, reset: null, reason: 'test' });

  test('plan with a stop verdict prints pause true and no slots', () => {
    const r = run('plan', '--campaign-dir', campaign(light), '--gh-budget', budget('stop'));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ pause: true, slots: 0 });
  });

  test('plan with a back-off verdict caps slots to one', () => {
    const r = run('plan', '--campaign-dir', campaign(light), '--gh-budget', budget('back-off'));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).slots).toBe(1);
  });

  test('plan without the flag exits 0 and never names gh-budget as missing', () => {
    const r = run('plan', '--campaign-dir', campaign(heavy), '--pace', GATES[1], '--usage', GATES[3]);
    expect(r.code).toBe(2);
    const line = r.err.split('\n').find((l) => l.startsWith('wave-plan:')) ?? '';
    expect(line).toContain('missing --resource');
    expect(line).not.toContain('--gh-budget');
    expect(run('plan', '--campaign-dir', campaign(light)).code).toBe(0);
  });

  test('a malformed --gh-budget exits 2', () => {
    expect(run('plan', '--campaign-dir', campaign(light), '--gh-budget', '{"verdict":"GO"}').code).toBe(2);
    expect(run('plan', '--campaign-dir', campaign(light), '--gh-budget', '{nope').code).toBe(2);
  });

  const drain = { issues: { '1': { status: 'in-flight', phase: 'review', pr: 11, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } } } };
  const proposal = JSON.stringify({ units: [{ id: 'o/a#1', step: 'fix-round', chain: ['fix-round'] }] });
  const rowsOf = (dir: string) => fs.readFileSync(path.join(dir, 'pace-log.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));

  test('check --gh-budget back-off writes gh_budget into pace-log.jsonl', () => {
    const dir = campaign(drain);
    const r = run('check', '--campaign-dir', dir, ...GATES, '--gh-budget', budget('back-off'), '--proposal', proposal);
    expect(r.code).toBe(0);
    expect(rowsOf(dir)[0]).toMatchObject({ gh_budget: { verdict: 'back-off', reset: null } });
  });

  test('check without --gh-budget still writes gh_budget null', () => {
    const dir = campaign(drain);
    expect(run('check', '--campaign-dir', dir, ...GATES, '--proposal', proposal).code).toBe(0);
    expect(rowsOf(dir)[0].gh_budget).toBeNull();
  });
});

describe('wave-plan plan: answered owner holds', () => {
  const entry = (extra: object = {}) => ({ status: 'ready', phase: 'review', notes: 'auto-sync ingest', pareto: p(8, 5), ...extra });
  const queue = { issues: { '2427': entry(), '2454': entry({ pr: 2470 }), '2469': entry({ pr: 2471 }) } };
  const pd53 = { decisions: [{ date: '2026-12-18', text: 'PD-53 answered', id: 'PD-53', answer: 'Hold until the owner returns', refs: [2427, 2455, 2470, 2471] }] };

  test('entries held by an answered decision are held owner and in no unit, queue file untouched', () => {
    const dir = campaign(queue);
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify(pd53));
    const before = fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8');
    const r = run('plan', '--campaign-dir', dir, ...GATES);
    expect(r.code).toBe(0);
    const plan = JSON.parse(r.out);
    for (const n of [2427, 2454, 2469]) {
      expect(plan.held).toContainEqual(expect.objectContaining({ issue: n, reason: 'owner' }));
      expect(plan.units.map((u: { issue: number }) => u.issue)).not.toContain(n);
    }
    expect(fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8')).toBe(before);
  });

  test('without owner-decisions.json the same entries are scheduled', () => {
    const plan = JSON.parse(run('plan', '--campaign-dir', campaign(queue), ...GATES).out);
    expect(plan.units.map((u: { issue: number }) => u.issue)).toContain(2427);
    expect(plan.held).toEqual([]);
  });

  test('check-batch agrees with plan: a decision-held drain item is not spawnable', () => {
    const drain = { issues: { '1': { status: 'ready', pareto: p(8, 5) }, '5': { status: 'in-flight', pr: 9, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES' } } } };
    const dir = campaign(drain);
    expect(run('check-batch', '1', '--campaign-dir', dir).code).toBe(1);
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-12-18', text: 'hold 5', id: 'PD-5', answer: 'Hold', refs: [5] }] }));
    const r = run('check-batch', '1', '--campaign-dir', dir);
    expect(r.code).toBe(0);
    expect(r.out).toBe('[1]');
  });

  test.each(['plan', 'check-batch'])('%s fails closed on a malformed owner-decisions.json', (mode) => {
    const dir = campaign(queue);
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), '{not json');
    const r = mode === 'plan' ? run('plan', '--campaign-dir', dir, ...GATES) : run('check-batch', '2427', '--campaign-dir', dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain('owner-decisions.json');
    expect(r.out).toBe('');
  });

  test('check --proposal exits 3 (input unreadable, not "proposal violates") on a malformed owner-decisions.json', () => {
    const dir = campaign(queue);
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), '{not json');
    const r = run('check', '--proposal', JSON.stringify({ units: [] }), '--campaign-dir', dir, ...GATES);
    expect(r.code).toBe(3);
    expect(r.err).toContain('owner-decisions.json');
    expect(r.out).toBe('');
  });
});

describe('wave-plan check: owner-instruction skips', () => {
  const queue = { issues: { '1': { status: 'ready', pareto: p(10, 1) }, '2': { status: 'ready', pareto: p(8, 5) } } };
  const chain = ['plan', 'implement', 'review'];
  const second = JSON.stringify({ units: [{ id: 'o/a#2', step: 'plan', chain }], skips: [{ id: 'o/a#1', reason: 'owner-instruction' }] });
  const decide = (dir: string, ...decisions: object[]) => fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions }));
  const check = (dir: string, proposal = second) => run('check', '--campaign-dir', dir, '--parallel-max', '1', ...GATES, '--proposal', proposal);
  const leave = { date: '2026-12-30', text: 'Leave issue 1 to me', refs: [1] };
  const quoted = '2026-12-30 Leave issue 1 to me';
  const paceRows = (dir: string) => fs.readFileSync(path.join(dir, 'pace-log.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));

  const expectRefused = (dir: string, r: ReturnType<typeof run>) => {
    expect(r.code).toBe(1);
    expect(r.err).toContain('R3: owner-instruction for o/a#1');
    expect(r.out).toBe('');
    expect(fs.existsSync(path.join(dir, 'wave-receipt.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'pace-log.jsonl'))).toBe(false);
  };

  test('no recorded instruction: refused, and the printed plan passes when it is proposed', () => {
    const dir = campaign(queue);
    const r = check(dir);
    expectRefused(dir, r);
    const expected = JSON.parse(r.err.split('expected plan: ')[1]);
    expect(expected.units.map((u: { id: string }) => u.id)).toEqual(['o/a#1']);
    expect(check(dir, JSON.stringify(expected)).code).toBe(0);
  });

  const three = { issues: { ...queue.issues, '3': { status: 'ready', pareto: p(5, 5) } } };
  const unitOf = (n: number, steps = chain) => ({ id: `o/a#${n}`, step: 'plan', chain: steps });
  const skipOf = (n: number, reason: string) => ({ id: `o/a#${n}`, reason });

  test.each<[string, number, object]>([
    ['next to an unrecorded one', 1, { units: [unitOf(3)], skips: [skipOf(1, 'owner-instruction'), skipOf(2, 'owner-instruction')] }],
    ['next to an unknown reason', 1, { units: [unitOf(3)], skips: [skipOf(1, 'owner-instruction'), skipOf(2, 'host-only')] }],
    ['in a batch refused for its chain', 2, { units: [unitOf(2, ['implement'])], skips: [skipOf(1, 'owner-instruction')] }],
  ])('an accepted skip %s stays in the printed plan, which passes and never starts the reserved issue', (_name, slots, proposal) => {
    const dir = campaign(three);
    decide(dir, leave);
    const checkWith = (next: object) => run('check', '--campaign-dir', dir, '--parallel-max', String(slots), ...GATES, '--proposal', JSON.stringify(next));
    const refused = checkWith(proposal);
    expect(refused.code).toBe(1);
    const expected = JSON.parse(refused.err.split('expected plan: ')[1]);
    expect(expected.units.map((u: { id: string }) => u.id)).toEqual(['o/a#2']);
    expect(expected.skips).toEqual([skipOf(1, 'owner-instruction')]);
    expect(checkWith(expected).code).toBe(0);
  });

  test('the printed plan does not merge the pull request of an issue with an accepted skip', () => {
    const mergeable = { status: 'in-flight', phase: 'review', pr: 11, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true } };
    const dir = campaign({ issues: { ...queue.issues, '1': mergeable } });
    decide(dir, { ...leave, text: 'Leave PR 11 to me', refs: [11] });
    const expectedAfter = (skips: object[]) => {
      const refused = check(dir, JSON.stringify({ units: [unitOf(2, ['implement'])], skips }));
      expect(refused.code).toBe(1);
      return JSON.parse(refused.err.split('expected plan: ')[1]);
    };
    expect(expectedAfter([]).actions.map((a: { id: string }) => a.id)).toEqual(['o/a#1']);
    const expected = expectedAfter([skipOf(1, 'owner-instruction')]);
    expect(expected.actions).toEqual([]);
    expect(check(dir, JSON.stringify(expected)).code).toBe(0);
  });

  test.each<[string, object]>([
    ['the answer of a card', { date: '2026-12-30', text: 'Merge PR #9? → Approve', refs: [1] }],
    ['the approval of a parked question', { date: '2026-12-30', text: 'PD-1 answered', id: 'PD-1', answer: 'Approve', refs: [1] }],
  ])('%s backs no skip', (_name, decision) => {
    const dir = campaign(queue);
    decide(dir, decision);
    expectRefused(dir, check(dir));
  });

  test('a recorded instruction passes; the receipt, the pace log and its re-record quote it', () => {
    const dir = campaign(queue);
    decide(dir, leave);
    expect(check(dir).code).toBe(0);
    const receiptPath = path.join(dir, 'wave-receipt.json');
    expect(JSON.parse(fs.readFileSync(receiptPath, 'utf-8')).held).toEqual([{ id: 'o/a#1', reason: 'owner-instruction', ref: quoted }]);
    const held = [`o/a#1: owner-instruction (${quoted})`];
    expect(paceRows(dir)[0].receipt.held).toEqual(held);

    const again = Bun.spawnSync(
      ['bun', path.join(import.meta.dir, 'pace-log.ts'), '--receipt', receiptPath, '--pace', GATES[1], '--usage', GATES[3], '--log', path.join(dir, 'pace-log.jsonl')],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(again.exitCode).toBe(0);
    expect(paceRows(dir)).toHaveLength(1);
    expect(paceRows(dir)[0].receipt.held).toEqual(held);
  });

  test('an instruction that names only the pull request of the issue passes', () => {
    const dir = campaign({ issues: { ...queue.issues, '1': { status: 'in-flight', phase: 'review', pr: 11, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } } } });
    decide(dir, { ...leave, refs: [11] });
    expect(check(dir).code).toBe(0);
  });

  test('with two campaign dirs of one repo name, a record in one backs no skip in the other', () => {
    const [a, b] = [campaign(queue), campaign(queue)];
    decide(a, leave);
    const skipIn = (dir: string) =>
      run('check', '--campaign-dir', a, '--campaign-dir', b, '--parallel-max', '1', ...GATES, '--proposal', JSON.stringify({ units: [], skips: [{ id: `o/a@${dir}#1`, reason: 'owner-instruction' }] }));
    expect(skipIn(a).code).toBe(0);
    const refused = skipIn(b);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`R3: owner-instruction for o/a@${b}#1`);
  });

  test('an issue under a hold label needs no skip row', () => {
    const labelled = { issues: { ...queue.issues, '1': { ...queue.issues['1'], labels: ['blocked/host-step'] } } };
    const dir = campaign(labelled, { repo: 'o/a', docs_governance: { enabled: false }, decisions: { owner_gate: { hold_labels: ['blocked/host-step'] } } });
    expect(check(dir, JSON.stringify({ units: [{ id: 'o/a#2', step: 'plan', chain }] })).code).toBe(0);
  });
});

describe('wave-plan with live peer sessions (ADR-057)', () => {
  const OWN = 'sess_own';
  const PEER = 'sess_peer';
  let repo: string;
  let registry: string;
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };
  const dirOf = () => path.join(repo, '.blackhole');
  const deps = (id: string, pid: number): RegistryDeps => ({ ...realDeps, hostSessionId: () => id, hostPid: () => pid });
  const runAs = (...args: string[]) => {
    const r = Bun.spawnSync(['bun', SCRIPT, ...args], { stderr: 'pipe', stdout: 'pipe', env: { ...process.env, CLAUDE_CODE_SESSION_ID: OWN, CLAUDE_PID: String(process.pid) } });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
  };
  const recordClaims = (session: string): number[] => JSON.parse(fs.readFileSync(path.join(registry, `${session}.json`), 'utf-8')).claims;
  const plan = () => JSON.parse(runAs('plan', '--campaign-dir', dirOf(), ...GATES).out);
  const proposal = (...ids: number[]) => ['--proposal', JSON.stringify({ units: ids.map((n) => ({ id: `o/a#${n}`, step: 'plan', chain: ['plan', 'implement', 'review'] })) })];

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wave-plan-peers-'));
    dirs.push(repo);
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    fs.mkdirSync(dirOf());
    fs.writeFileSync(path.join(dirOf(), 'config.json'), JSON.stringify({ repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4 }));
    fs.writeFileSync(path.join(dirOf(), 'queue.json'), JSON.stringify({ issues: { '1': { status: 'ready', pareto: p(9, 2) }, '2': { status: 'ready', pareto: p(8, 2) }, '3': { status: 'ready', pareto: p(7, 2) } } }));
    registry = path.join(repo, '.git', 'blackhole', 'campaigns');
  });

  test('a unit a same-dir live peer claims is held peer-claim, and a unit this session claims is offered', () => {
    expect(ensureHeartbeatForCampaign(dirOf(), deps(PEER, process.ppid), { claim: 1 })).toBe(true);
    expect(ensureHeartbeatForCampaign(dirOf(), deps(OWN, process.pid), { claim: 2 })).toBe(true);
    const r = runAs('plan', '--campaign-dir', dirOf());
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.units.map((u: { issue: number }) => u.issue)).toEqual([2, 3]);
    expect(out.held).toContainEqual({ id: 'o/a#1', issue: 1, reason: 'peer-claim', detail: [PEER] });
    expect(r.err).toContain(`held o/a#1: peer-claim (${PEER})`);
  });

  test('check-batch does not ask for a drain item that a live peer claims', () => {
    const queue = { issues: { '1': { status: 'in-flight', pr: 9, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES' } }, '2': { status: 'ready', pareto: p(8, 2) } } };
    fs.writeFileSync(path.join(dirOf(), 'queue.json'), JSON.stringify(queue));
    expect(runAs('check-batch', '2', '--campaign-dir', dirOf()).code).toBe(1);
    expect(ensureHeartbeatForCampaign(dirOf(), deps(PEER, process.ppid), { claim: 1 })).toBe(true);
    expect(runAs('check-batch', '2', '--campaign-dir', dirOf()).code).toBe(0);
  });

  test('a peer record without campaign_dir (an older plugin) changes nothing', () => {
    ensureHeartbeatForCampaign(dirOf(), deps(PEER, process.ppid), { claim: 1 });
    const file = path.join(registry, `${PEER}.json`);
    const record = JSON.parse(fs.readFileSync(file, 'utf-8'));
    delete record.campaign_dir;
    fs.writeFileSync(file, JSON.stringify(record));
    expect(plan().units.map((u: { issue: number }) => u.issue)).toEqual([1, 2, 3]);
  });

  test('a peer on another campaign dir changes nothing', () => {
    ensureHeartbeatForCampaign(dirOf(), deps(PEER, process.ppid), { claim: 1 });
    const file = path.join(registry, `${PEER}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf-8')), campaign_dir: path.join(repo, 'elsewhere', '.blackhole') }));
    expect(plan().units.map((u: { issue: number }) => u.issue)).toEqual([1, 2, 3]);
  });

  describe('a same-lane label with no registry record', () => {
    const label = (n: number, labels: string[], extra: Record<string, unknown> = {}) => {
      const queue = JSON.parse(fs.readFileSync(path.join(dirOf(), 'queue.json'), 'utf-8'));
      queue.issues[String(n)] = { ...queue.issues[String(n)], labels, ...extra };
      fs.writeFileSync(path.join(dirOf(), 'queue.json'), JSON.stringify(queue));
    };

    test('test_2686_linked_worktree_peer_without_record_is_held_by_its_label', () => {
      git('worktree', 'add', '-q', '-b', 'blackhole/issue-1', path.join(repo, 'wt-peer'));
      fs.mkdirSync(path.join(repo, 'wt-peer', '.blackhole'));
      label(1, ['kind/bug', 'in-progress:claude']);
      const r = runAs('plan', '--campaign-dir', dirOf(), ...GATES);
      expect(r.code).toBe(0);
      const out = JSON.parse(r.out);
      expect(out.units.map((u: { issue: number }) => u.issue)).toEqual([2, 3]);
      expect(out.held).toContainEqual({ id: 'o/a#1', issue: 1, reason: 'peer-claim', detail: ['in-progress:claude'] });
      expect(fs.existsSync(registry) ? fs.readdirSync(registry) : []).toEqual([]);
    });

    test('the label of a stopped session holds its unit only as long as its claim', () => {
      const origin = `${repo}-origin.git`;
      dirs.push(origin);
      git('init', '-q', '--bare', origin);
      git('remote', 'add', 'origin', origin);
      const store = gitClaimStore(repo)!;
      const HOUR = 3_600_000;
      const stoppedDir = path.join(repo, 'wt-stopped', '.blackhole');
      fs.mkdirSync(stoppedDir, { recursive: true });
      const stopped = claimHolder(stoppedDir, 'claude');
      for (const n of [1, 2, 3]) label(n, ['in-progress:claude']);
      acquireClaims(store, [1], stopped, Date.now() - 3 * HOUR);
      acquireClaims(store, [2], stopped, Date.now() - HOUR);
      const out = plan();
      expect(out.units.map((u: { issue: number }) => u.issue)).toEqual([1]);
      expect(out.held.filter((h: { reason: string }) => h.reason === 'peer-claim').map((h: { issue: number }) => h.issue)).toEqual([2, 3]);

      expect(runAs('check', '--campaign-dir', dirOf(), ...GATES, ...proposal(2)).code).toBe(1);

      // A label beside a released claim was put there later, by a tool that keeps no ref; another machine has its grace.
      releaseClaims(store, [2], stopped, Date.now());
      acquireClaims(store, [3], { ...stopped, holder: 'elsewhere', host: 'elsewhere' }, Date.now() - 3 * HOUR);
      expect(plan().units.map((u: { issue: number }) => u.issue)).toEqual([1]);

      // An expired claim nobody freed says nothing about a label that came after its own was swept.
      acquireClaims(store, [3], stopped, Date.now() - 7 * 24 * HOUR);
      expect(plan().units.map((u: { issue: number }) => u.issue)).toEqual([1]);

      fs.renameSync(origin, `${origin}.gone`);
      const blind = runAs('plan', '--campaign-dir', dirOf(), ...GATES);
      expect(JSON.parse(blind.out).units).toEqual([]);
      expect(blind.err).toContain('claim refs unreadable, every label holds');

      // Last, because an accepted wave claims its units for this session.
      fs.renameSync(`${origin}.gone`, origin);
      expect(runAs('check', '--campaign-dir', dirOf(), ...GATES, ...proposal(1)).code).toBe(0);
    });

    test('a labelled unit this session claims is still offered', () => {
      label(1, ['in-progress:claude']);
      ensureHeartbeatForCampaign(dirOf(), deps(OWN, process.pid), { claim: 1 });
      expect(plan().units.map((u: { issue: number }) => u.issue)).toEqual([1, 2, 3]);
    });

    test('a session with no record (token mode) keeps its labelled mid-chain and initiative units', () => {
      fs.writeFileSync(path.join(dirOf(), 'config.json'), JSON.stringify({ repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, catchup: { lane: 'acct' } }));
      label(1, ['in-progress:acct'], { phase: 'plan', route: { task_type: 'feature' } });
      label(2, ['in-progress:acct'], { initiative: 'ini', milestone_id: 'm1' });
      const r = Bun.spawnSync(['bun', SCRIPT, 'plan', '--campaign-dir', dirOf(), ...GATES], { stderr: 'pipe', stdout: 'pipe', env: { ...process.env, CLAUDE_CODE_SESSION_ID: '' } });
      const out = JSON.parse(r.stdout.toString());
      expect(out.held.filter((h: { reason: string }) => h.reason === 'peer-claim')).toEqual([]);
      expect(out.units.map((u: { issue: number }) => u.issue)).toContain(1);
    });

    test('a session with no record (token mode) holds a labelled handle unit: fail closed until the claim is released', () => {
      fs.writeFileSync(path.join(dirOf(), 'config.json'), JSON.stringify({ repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, catchup: { lane: 'acct' } }));
      label(3, ['in-progress:acct'], { phase: 'handle' });
      const r = Bun.spawnSync(['bun', SCRIPT, 'plan', '--campaign-dir', dirOf(), ...GATES], { stderr: 'pipe', stdout: 'pipe', env: { ...process.env, CLAUDE_CODE_SESSION_ID: '' } });
      const out = JSON.parse(r.stdout.toString());
      expect(out.held).toContainEqual({ id: 'o/a#3', issue: 3, reason: 'peer-claim', detail: ['in-progress:acct'] });
      expect(out.units.map((u: { issue: number }) => u.issue)).toEqual([1, 2]);
    });

    test('another lane\'s label, an agent:* label and a labelled entry with a PR are not label holds', () => {
      fs.writeFileSync(path.join(dirOf(), 'config.json'), JSON.stringify({ repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, catchup: { lane: 'acct' } }));
      label(1, ['in-progress:claude']);
      label(2, ['agent:acct']);
      label(3, ['in-progress:acct'], { pr: 30, route: {}, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } });
      const out = plan();
      expect(out.units.map((u: { issue: number }) => u.issue).sort()).toEqual([1, 2, 3]);
      expect(out.held.filter((h: { reason: string }) => h.reason === 'peer-claim')).toEqual([]);
    });
  });

  test('an another-session note naming this session does not hold its own unit', () => {
    const queue = JSON.parse(fs.readFileSync(path.join(dirOf(), 'queue.json'), 'utf-8'));
    queue.issues['1'] = { status: 'blocked', pr: 11, route: {}, notes: `another session: ${OWN}`, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } };
    fs.writeFileSync(path.join(dirOf(), 'queue.json'), JSON.stringify(queue));
    ensureHeartbeatForCampaign(dirOf(), deps(OWN, process.pid));
    expect(plan().units.map((u: { id: string; step: string }) => [u.id, u.step])).toContainEqual(['o/a#1', 'fix-round']);
  });

  test('check-batch counts a drain item that this session itself holds', () => {
    const heldBy = (session: string) => {
      const queue = { issues: { '1': { status: 'blocked', pr: 11, route: {}, notes: `another session: ${session}`, pr_facts: { state: 'open', verdict: 'NEEDS_CHANGES', mergeable: true } }, '2': { status: 'ready', pareto: p(8, 2) } } };
      fs.writeFileSync(path.join(dirOf(), 'queue.json'), JSON.stringify(queue));
      return runAs('check-batch', '2', '--campaign-dir', dirOf());
    };
    expect(heldBy(PEER).code).toBe(0);
    const own = heldBy(OWN);
    expect(own.code).toBe(1);
    expect(own.err).toContain('#1');
  });

  test('an accepted check claims each unit in this session record', () => {
    const r = runAs('check', '--campaign-dir', dirOf(), ...GATES, ...proposal(1, 2));
    expect(r.code).toBe(0);
    expect(recordClaims(OWN)).toEqual([1, 2]);
  });

  test('an accepted check claims every member of a group unit', () => {
    const milestone = { repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, wave_scheduling: { pr_sizing: { consumer_gate_ready: true, ac_tag_pattern: 'x' } } };
    fs.writeFileSync(path.join(dirOf(), 'config.json'), JSON.stringify(milestone));
    const member = (paths: string[]) => ({ status: 'ready', phase: 'implement', pareto: p(8, 5), route: { task_type: 'feature' }, ac_count: 2, size: 'size:s', epic_parent: 10, touch_paths: paths });
    fs.writeFileSync(path.join(dirOf(), 'queue.json'), JSON.stringify({ issues: { '1': member(['scripts/a/**']), '2': member(['src/b/**']) } }));
    const lead = plan().units[0];
    const r = runAs('check', '--campaign-dir', dirOf(), ...GATES, '--proposal', JSON.stringify({ units: [{ id: lead.id, step: lead.step, chain: lead.chain }] }));
    expect(r.code).toBe(0);
    expect(recordClaims(OWN)).toEqual([1, 2]);
  });

  test('a rejected check claims nothing', () => {
    const r = runAs('check', '--campaign-dir', dirOf(), ...GATES, ...proposal(3));
    expect(r.code).toBe(1);
    expect(fs.existsSync(path.join(registry, `${OWN}.json`))).toBe(false);
  });
});

describe('wave-plan with a scaling block', () => {
  const nine = { issues: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [String(i + 1), { status: 'ready', pareto: p(8, 5) }])) };
  const config = (over: object = {}) => ({ repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 2, scaling: { floor: 1, cap: 8 }, ...over });
  const host = (mem_available_mb: number) => JSON.stringify({ verdict: 'go', batch_size: 2, reasons: [], host: { mem_available_mb, load1: 0.5, cores: 12 } });
  const gates = (mem = 30000) => ['--pace', GATES[1], '--usage', JSON.stringify({ verdict: 'GO', workers: 2, fit: 8, ci: null, free_slots: null, reasons: [], wake_at: null }), '--resource', host(mem)];
  const planOf = (dir: string, ...args: string[]) => JSON.parse(run('plan', '--campaign-dir', dir, ...args).out);

  test('each accepted wave lets the next one grow by two, and logs the decision', () => {
    const dir = campaign(nine, config({ wave_scheduling: { max_open_agent_prs: 8 } }));
    const sizes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const plan = planOf(dir, ...gates());
      sizes.push(plan.units.length);
      expect(run('check', '--proposal', JSON.stringify({ units: plan.units }), '--campaign-dir', dir, ...gates()).code).toBe(0);
    }
    expect(sizes).toEqual([2, 4, 6, 8]);
    const rows = fs.readFileSync(path.join(dir, 'pace-log.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.map((r) => r.scale.reason)).toEqual([
      'stays at 2: limited by ramp (first wave starts from 2)',
      '2 to 4: limited by ramp (at most 2 more per wave)',
      '4 to 6: limited by ramp (at most 2 more per wave)',
      '6 to 8: limited by cap (scaling.cap 8)',
    ]);
  });

  test('a host short of memory sizes the wave, whatever the cap', () => {
    expect(planOf(campaign(nine, config()), ...gates(3600))).toMatchObject({ slots: 1, scale: { limited_by: 'memory', target: 1 } });
  });

  test('incident mode and --parallel-max bound the wave below the cap', () => {
    const armed = campaign(nine, config({ incident_mode: { enabled: true } }));
    expect(planOf(armed, ...gates())).toMatchObject({ slots: 1, scale: { limited_by: 'cap', reason: '2 to 1: limited by cap (incident mode)' } });
    expect(planOf(campaign(nine, { repo: 'o/a', parallel_max: 4, incident_mode: { enabled: true, parallel_max_override: 2 } }), ...gates()).slots).toBe(2);
    expect(planOf(campaign(nine, config()), '--parallel-max', '1', ...gates()).slots).toBe(1);
  });

  test('a malformed block exits 2 with its key', () => {
    const r = run('plan', '--campaign-dir', campaign(nine, config({ scaling: { cap: 'many' } })), ...gates());
    expect(r.code).toBe(2);
    expect(r.err).toContain('scaling.cap');
  });
});

describe('wave-plan routes with no plan or no implement step', () => {
  const plan = (issue: object, config?: unknown) => JSON.parse(run('plan', '--campaign-dir', campaign({ issues: { '7': { status: 'ready', pareto: p(8, 5), ...issue } } }, config), ...GATES).out);

  test('a plan_mode skip issue with no staged plan is offered its plan step, with docs governance on', () => {
    const r = plan({ route: { plan_mode: 'skip' } }, { repo: 'o/a', parallel_max: 4 });
    expect(r.held).toEqual([]);
    expect(r.units).toMatchObject([{ id: 'o/a#7', step: 'plan', chain: ['plan', 'implement', 'review'] }]);
  });

  test('an audit entry is offered as an audit unit', () => {
    expect(plan({ kind: 'audit' }).units).toMatchObject([{ id: 'o/a#7', step: 'audit', chain: ['audit'], weight: 'light' }]);
  });

  test('an audit entry that names its draft pull request is held for the owner, even when ready', () => {
    const r = plan({ kind: 'audit', notes: 'awaiting-audit-pr #41' });
    expect(r.units).toEqual([]);
    expect(r.held).toMatchObject([{ id: 'o/a#7', reason: 'owner' }]);
  });
});

describe('wave-plan and pipeline.ci_mode', () => {
  const waiting = {
    status: 'in-flight', phase: 'review', pr: 10, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 't' },
    ci_watch: { pr: 10, head: 'sha', state: 'awaiting-ci', awaiting_since: 't', settled_at: null },
  };
  const config = (pipeline?: unknown) => ({ repo: 'o/a', docs_governance: { enabled: false }, parallel_max: 4, ...(pipeline ? { pipeline } : {}) });
  const plan = (queue: unknown, pipeline?: unknown) => run('plan', '--campaign-dir', campaign(queue, config(pipeline)));

  test('async: the next issue starts while a pull request waits for CI', () => {
    const out = JSON.parse(plan({ issues: { '1': waiting, '2': { status: 'ready', pareto: p(10, 1) } } }, { ci_mode: 'async' }).out);
    expect(out).toMatchObject({ actions: [], units: [{ id: 'o/a#2' }], held: [{ id: 'o/a#1', reason: 'awaiting-ci' }] });
  });

  test('async: with nothing else left the plan says to come back for CI', () => {
    expect(JSON.parse(plan({ issues: { '1': waiting } }, { ci_mode: 'async' }).out).rest).toBe('wait-ci');
  });

  test('async: a stuck head is held for the owner and the plan no longer rests on wait-ci', () => {
    const stuck = { ...waiting, ci_watch: { ...waiting.ci_watch, stuck: true } };
    const out = JSON.parse(plan({ issues: { '1': stuck } }, { ci_mode: 'async' }).out);
    expect(out).toMatchObject({ actions: [], units: [], held: [{ id: 'o/a#1', reason: 'owner' }], rest: 'parked' });
  });

  test('blocking: a watch left over from async holds nothing', () => {
    expect(JSON.parse(plan({ issues: { '1': waiting } }).out)).toMatchObject({ actions: [{ id: 'o/a#1', action: 'merge-gate' }], held: [] });
  });

  test('an unknown mode is a usage error that names the key', () => {
    const r = plan({ issues: {} }, { ci_mode: 'fast' });
    expect(r.code).toBe(2);
    expect(r.err).toContain('pipeline.ci_mode');
  });
});

describe('wave-plan and an approved design', () => {
  const design = (governance: boolean, staged: { note?: boolean; approved?: string; manifest?: boolean }) => {
    const dir = campaign({ issues: { '7': { status: 'ready', phase: 'plan', pareto: p(8, 5), route: { needs_design: true, body_hash: 'abc' } } } }, { repo: 'o/a', docs_governance: { enabled: governance }, parallel_max: 4 });
    fs.mkdirSync(path.join(dir, 'plans'));
    if (staged.note) fs.writeFileSync(path.join(dir, 'plans', 'issue-7-design.md'), '# design\n');
    if (staged.approved) fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-12-01', text: 'D → Approve', answer: 'Approve', concept_approval: { issue: 7, body_hash: staged.approved } }] }));
    if (staged.manifest) {
      fs.mkdirSync(path.join(dir, 'staged', '7'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'staged', '7', 'manifest.json'), JSON.stringify({ issue: 7, entries: [{ route: 'design', staged_path: '.blackhole/staged/7/ADR.md', target_path: 'documentation/decisions/ADR-1-x.md', target_kind: 'new_file', sub_mode: null, produced_by: 'planner', declared_at: '2026-12-01T00:00:00Z' }] }));
    }
    return JSON.parse(run('plan', '--campaign-dir', dir, ...GATES).out).units[0];
  };

  test('is planned next: the design step is dropped from the chain', () => {
    expect(design(false, { note: true, approved: 'abc' })).toMatchObject({ step: 'plan', chain: ['plan', 'implement', 'review'] });
    expect(design(true, { note: true, approved: 'abc', manifest: true })).toMatchObject({ step: 'plan' });
  });

  test.each([
    ['no approval', false, { note: true }],
    ['an approval of another body', false, { note: true, approved: 'old' }],
    ['no design note', false, { approved: 'abc' }],
    ['no staged design under docs governance', true, { note: true, approved: 'abc' }],
  ])('keeps the design step with %s', (_name, governance, staged) => {
    expect(design(governance, staged)).toMatchObject({ step: 'design' });
  });
});
