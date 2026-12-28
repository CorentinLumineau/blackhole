import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { run, type CiDrainDeps } from './ci-drain.ts';
import { appendPaceLog, buildPaceRecord } from './lib/pace-log.ts';
import type { ForgeAdapter, ForgeCheck, ForgePr } from './lib/forge-adapter/types.ts';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const NOW = '2026-12-24T10:30:00.000Z';
const own = (pr: number, extra: object = {}) => ({ status: 'in-flight', phase: 'review', pr, route: {}, pr_facts: { state: 'open', verdict: 'LGTM', mergeable: true, read_at: 't' }, ...extra });
const ASYNC = { repo: 'o/a', pipeline: { ci_mode: 'async' }, merge_ready: { required_checks: ['unit'] } };

function campaign(issues: object, config: object = ASYNC): { dir: string; queue: () => { issues: Record<string, { ci_watch?: object; status?: string }> }; raw: () => string } {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ci-drain-')), '.blackhole');
  dirs.push(path.dirname(dir));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ refreshed_at: 't', issues }));
  const raw = () => fs.readFileSync(path.join(dir, 'queue.json'), 'utf8');
  return { dir, raw, queue: () => JSON.parse(raw()) };
}

const check = (name: string, conclusion: ForgeCheck['conclusion']): ForgeCheck => ({ name, status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED', conclusion });
type Fake = { head?: string; state?: ForgePr['state']; checks?: ForgeCheck[]; fails?: string };

/** A forge that serves one page of facts per pull request and counts what it was asked. */
function forge(prs: Record<number, Fake>, extra: Partial<CiDrainDeps> & { name?: string; onView?: () => void } = {}) {
  const asked: string[] = [];
  const { name = 'github', onView, ...deps } = extra;
  const adapter = {
    forge: name,
    prView: async (pr: number) => {
      asked.push(`view ${pr}`);
      onView?.();
      if (prs[pr].fails) throw new Error(prs[pr].fails);
      return { number: pr, state: prs[pr].state ?? 'OPEN', headRefOid: prs[pr].head ?? `sha${pr}` };
    },
    prChecks: async (pr: number) => { asked.push(`prChecks ${pr}`); return prs[pr].checks ?? []; },
  } as unknown as ForgeAdapter;
  return {
    asked,
    deps: {
      adapter: () => adapter,
      headChecks: (_repo: string, sha: string) => { asked.push(`checks ${sha}`); return Object.entries(prs).find(([n, f]) => (f.head ?? `sha${n}`) === sha)?.[1].checks ?? []; },
      capacity: () => ({ capacity: { idle_runners: 0, busy_runners: 2, queued_jobs: 9, queue_allowance: 4 }, warning: null }),
      now: () => NOW,
      ...deps,
    } as CiDrainDeps,
  };
}
const drain = async (dir: string, deps: CiDrainDeps) => {
  const r = await run(['--campaign-dir', dir], deps);
  return { ...r, report: r.out ? JSON.parse(r.out) : null };
};

describe('ci-drain', () => {
  test('one pass reads each open pull request once and sorts it by its CI', async () => {
    const c = campaign({ '1': own(10), '2': own(11), '3': own(12), '4': own(12), '5': { status: 'ready' } });
    const f = forge({ 10: { checks: [check('unit', null)] }, 11: { checks: [check('unit', 'SUCCESS')] }, 12: { checks: [check('unit', 'FAILURE')] } });
    const { code, report } = await drain(c.dir, f.deps);
    expect(code).toBe(0);
    expect([...f.asked].sort()).toEqual(['checks sha10', 'checks sha11', 'checks sha12', 'view 10', 'view 11', 'view 12']);
    expect(report).toMatchObject({
      awaiting_ci: [{ pr: 10, issues: [1], pending: ['unit'] }],
      ready: [{ pr: 11, issues: [2] }],
      needs_fix: [{ pr: 12, issues: [3, 4], failing: ['unit'] }],
      unread: [],
      ci_queue: { queued_jobs: 9, queue_allowance: 4 },
    });
    const { issues } = c.queue();
    expect(issues['1'].ci_watch).toEqual({ pr: 10, head: 'sha10', state: 'awaiting-ci', awaiting_since: NOW, settled_at: null });
    expect(issues['4'].ci_watch).toEqual(issues['3'].ci_watch!);
    expect(issues['5']).toEqual({ status: 'ready' });
  });

  test('a second pass with the same answers writes nothing', async () => {
    const c = campaign({ '1': own(10) });
    const f = forge({ 10: { checks: [check('unit', null)] } });
    await drain(c.dir, f.deps);
    const before = c.raw();
    await drain(c.dir, { ...f.deps, now: () => '2026-12-24T11:00:00.000Z' });
    expect(c.raw()).toBe(before);
  });

  test('a pull request that cannot be read, or is no longer open, keeps its state and does not stop the others', async () => {
    const watch = { pr: 10, head: 'sha10', state: 'needs-fix', awaiting_since: 't', settled_at: 't' };
    const c = campaign({ '1': own(10, { ci_watch: watch }), '2': own(11), '3': own(12) });
    const { code, report, err } = await drain(c.dir, forge({ 10: { fails: 'HTTP 502' }, 11: { state: 'MERGED' }, 12: { checks: [check('unit', 'SUCCESS')] } }).deps);
    expect(code).toBe(0);
    expect(report.unread.map((u: { pr: number }) => u.pr)).toEqual([10, 11]);
    expect(err).toContain('#10 not read, it keeps its last state: HTTP 502');
    expect(c.queue().issues['1'].ci_watch).toEqual(watch);
    expect(c.queue().issues['2'].ci_watch).toBeUndefined();
    expect(c.queue().issues['3'].ci_watch).toMatchObject({ state: 'ready' });
  });

  test('what another writer put in the queue during the reads is kept', async () => {
    const c = campaign({ '1': own(10) });
    const onView = () => fs.writeFileSync(path.join(c.dir, 'queue.json'), JSON.stringify({ refreshed_at: 't2', issues: { '1': own(10), '2': { status: 'ready' } } }));
    await drain(c.dir, forge({ 10: { checks: [check('unit', 'SUCCESS')] } }, { onView }).deps);
    expect(Object.keys(c.queue().issues)).toEqual(['1', '2']);
  });

  test('the wave log proves which issues started while a head waited', async () => {
    const since = '2026-12-24T10:00:00.000Z';
    const c = campaign({ '1': own(10, { ci_watch: { pr: 10, head: 'sha10', state: 'awaiting-ci', awaiting_since: since, settled_at: null } }) });
    const round = (at: string, receipt: Parameters<typeof buildPaceRecord>[5]) =>
      appendPaceLog(path.join(c.dir, 'pace-log.jsonl'), buildPaceRecord(Date.parse(at) / 1000, 1, { verdict: 'ok', concurrency: 1, reasons: [], wake_at: null } as never, null, null, receipt));
    round('2026-12-24T10:01:00.000Z', { receipt_id: 'w1', units: [{ id: 'o/a#2' }], held: [], slots: { light_only: false } } as never);
    round('2026-12-24T10:02:00.000Z', null);
    const { report } = await drain(c.dir, forge({ 10: { checks: [check('unit', 'SUCCESS')] } }).deps);
    expect(report.ready[0].started_meanwhile).toEqual(['o/a#2']);
  });

  test('a forge other than GitHub is read through its adapter, with no runner reading', async () => {
    const c = campaign({ '1': own(10) });
    const f = forge({ 10: { checks: [check('unit', 'SUCCESS')] } }, { name: 'gitea' });
    const { report } = await drain(c.dir, f.deps);
    expect(f.asked).toEqual(['view 10', 'prChecks 10', 'view 10']);
    expect(report).toMatchObject({ ready: [{ pr: 10 }], unread: [], ci_queue: null });
  });

  test('a push while such a forge is read leaves the pull request unread, and its last state stands', async () => {
    const watch = { pr: 10, head: 'sha10', state: 'needs-fix', awaiting_since: 't', settled_at: 't' };
    const c = campaign({ '1': own(10, { ci_watch: watch }) });
    const prs: Record<number, Fake> = { 10: { checks: [check('unit', 'SUCCESS')] } };
    let views = 0;
    const onView = () => { if (++views === 2) prs[10].head = 'pushed'; };
    const { code, report, err } = await drain(c.dir, forge(prs, { name: 'gitlab', onView }).deps);
    expect(code).toBe(0);
    expect(report).toMatchObject({ ready: [], needs_fix: [], unread: [{ pr: 10 }] });
    expect(err).toContain('sha10');
    expect(err).toContain('pushed');
    expect(c.queue().issues['1'].ci_watch).toEqual(watch);
  });

  test('blocking mode asks the forge nothing and writes nothing', async () => {
    const c = campaign({ '1': own(10) }, { repo: 'o/a' });
    const before = c.raw();
    const f = forge({ 10: {} });
    expect((await drain(c.dir, f.deps)).report).toEqual({ mode: 'blocking', cleared: 0 });
    expect(f.asked).toEqual([]);
    expect(c.raw()).toBe(before);
  });

  test('blocking mode removes the records async left behind', async () => {
    const c = campaign({ '1': own(10, { ci_watch: { pr: 10, head: 'sha10', state: 'awaiting-ci', awaiting_since: 't', settled_at: null } }) }, { repo: 'o/a' });
    const f = forge({ 10: {} });
    expect((await drain(c.dir, f.deps)).report).toEqual({ mode: 'blocking', cleared: 1 });
    expect(f.asked).toEqual([]);
    expect(c.queue().issues['1']).toEqual(own(10) as never);
  });

  test('a head that only waits for missing config says so at once', async () => {
    const c = campaign({ '1': own(10) }, { repo: 'o/a', pipeline: { ci_mode: 'async' } });
    const { report, err } = await drain(c.dir, forge({ 10: { checks: [check('unit', 'SUCCESS'), check('notes', 'SKIPPED')] } }).deps);
    expect(report.awaiting_ci).toMatchObject([{ pr: 10, pending: ['notes'] }]);
    expect(err).toContain('#10');
    expect(err).toContain('merge_ready.required_checks');
  });

  const SPLIT = { ...ASYNC, merge_ready: { required_checks: ['unit'], target_required_checks: ['verify main'] } };

  test('a check of the target branch does not hold a pull request head', async () => {
    const c = campaign({ '1': own(10) }, SPLIT);
    const { report } = await drain(c.dir, forge({ 10: { checks: [check('unit', 'SUCCESS'), check('notes', 'SKIPPED')] } }).deps);
    expect(report).toMatchObject({ ready: [{ pr: 10, issues: [1] }], awaiting_ci: [] });
  });

  test('a required check of the pull request that is missing or running still holds its head', async () => {
    const c = campaign({ '1': own(10), '2': own(11) }, SPLIT);
    const { report } = await drain(c.dir, forge({ 10: { checks: [check('notes', 'SUCCESS')] }, 11: { checks: [check('unit', null)] } }).deps);
    expect(report).toMatchObject({ ready: [], awaiting_ci: [{ pr: 10, pending: ['unit'] }, { pr: 11, pending: ['unit'] }] });
  });

  test('reads watched PRs concurrently within bounded concurrency and overlaps capacity', async () => {
    const issues = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [String(i + 1), own(10 + i)]));
    const c = campaign(issues);
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let inFlightPrs = 0;
    let maxInFlightPrs = 0;
    let capacitySawInFlightPrs = 0;
    const adapter = {
      forge: 'github',
      prView: async (pr: number) => {
        inFlightPrs++;
        maxInFlightPrs = Math.max(maxInFlightPrs, inFlightPrs);
        await delay(20);
        return { number: pr, state: 'OPEN', headRefOid: `sha${pr}` };
      },
      prChecks: async () => [],
    } as unknown as ForgeAdapter;
    const deps: CiDrainDeps = {
      adapter: () => adapter,
      headChecks: async () => {
        try {
          await delay(20);
          return [check('unit', 'SUCCESS')];
        } finally {
          inFlightPrs--;
        }
      },
      capacity: async () => {
        await delay(10);
        capacitySawInFlightPrs = inFlightPrs;
        return { capacity: { idle_runners: 2, busy_runners: 1, queued_jobs: 0, queue_allowance: 1 }, warning: null };
      },
      now: () => NOW,
      concurrency: 3,
    };
    const { code, report } = await drain(c.dir, deps);
    expect(code).toBe(0);
    expect(maxInFlightPrs).toBe(3);
    expect(capacitySawInFlightPrs).toBeGreaterThan(0);
    expect(report.ready.map((r: { pr: number }) => r.pr)).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
    expect(report.ci_queue).toEqual({ idle_runners: 2, busy_runners: 1, queued_jobs: 0, queue_allowance: 1 });
  });

  test('supports async headChecks and async capacity promises', async () => {
    const c = campaign({ '1': own(10), '2': own(11) });
    const f = forge(
      { 10: { checks: [check('unit', 'SUCCESS')] }, 11: { checks: [check('unit', 'FAILURE')] } },
      {
        headChecks: async (_repo, sha) => {
          await Promise.resolve();
          return sha === 'sha10' ? [check('unit', 'SUCCESS')] : [check('unit', 'FAILURE')];
        },
        capacity: async () => {
          await Promise.resolve();
          return { capacity: { idle_runners: 1, busy_runners: 3, queued_jobs: 5, queue_allowance: 2 }, warning: null };
        },
      },
    );
    const { code, report } = await drain(c.dir, f.deps);
    expect(code).toBe(0);
    expect(report.ready.map((r: { pr: number }) => r.pr)).toEqual([10]);
    expect(report.needs_fix.map((r: { pr: number }) => r.pr)).toEqual([11]);
    expect(report.ci_queue).toEqual({ idle_runners: 1, busy_runners: 3, queued_jobs: 5, queue_allowance: 2 });
  });

  test('preserves deterministic output order and isolates per-PR errors when PRs complete out of order', async () => {
    const watch11 = { pr: 11, head: 'sha11', state: 'awaiting-ci', awaiting_since: 't', settled_at: null };
    const watch12 = { pr: 12, head: 'sha12', state: 'needs-fix', awaiting_since: 't', settled_at: 't' };
    const c = campaign(
      { '1': own(10), '2': own(11, { ci_watch: watch11 }), '3': own(12, { ci_watch: watch12 }), '4': own(13), '5': own(14) },
      { repo: 'o/a', pipeline: { ci_mode: 'async' } },
    );
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // Reverse completion order: PR 14 finishes fastest, PR 10 slowest.
    const delays: Record<number, number> = { 10: 50, 11: 40, 12: 30, 13: 20, 14: 5 };
    const adapter = {
      forge: 'github',
      prView: async (pr: number) => {
        await delay(delays[pr] ?? 0);
        if (pr === 12) throw new Error('prView HTTP 503');
        return { number: pr, state: 'OPEN', headRefOid: `sha${pr}` };
      },
      prChecks: async () => [],
    } as unknown as ForgeAdapter;
    const deps: CiDrainDeps = {
      adapter: () => adapter,
      headChecks: async (_repo, sha) => {
        if (sha === 'sha11') throw new Error('headChecks HTTP 502');
        if (sha === 'sha10') return [check('unit', 'SUCCESS'), check('notes', 'SKIPPED')];
        return [check('unit', 'SUCCESS')];
      },
      capacity: async () => ({ capacity: null, warning: 'runner probe skipped' }),
      now: () => NOW,
      concurrency: 5,
    };
    const { code, report, err } = await drain(c.dir, deps);
    expect(code).toBe(0);
    expect(report.awaiting_ci.map((r: { pr: number }) => r.pr)).toEqual([10]);
    expect(report.ready.map((r: { pr: number }) => r.pr)).toEqual([13, 14]);
    expect(report.unread).toEqual([
      { pr: 11, reason: 'headChecks HTTP 502' },
      { pr: 12, reason: 'prView HTTP 503' },
    ]);
    const warningLines = (err ?? '').split('\n');
    expect(warningLines[0]).toContain('#11 not read');
    expect(warningLines[1]).toContain('#12 not read');
    expect(warningLines[2]).toContain('#10');
    expect(warningLines[3]).toBe('ci-drain: runner probe skipped');
    expect(c.queue().issues['2'].ci_watch).toEqual(watch11);
    expect(c.queue().issues['3'].ci_watch).toEqual(watch12);
  });

  test('overlaps non-GitHub forge reads across PRs while preserving per-PR before/after head checks', async () => {
    const c = campaign({ '1': own(10), '2': own(11), '3': own(12), '4': own(13) });
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let inFlight = 0;
    let maxInFlight = 0;
    const adapter = {
      forge: 'gitea',
      prView: async (pr: number) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(15);
          return { number: pr, state: 'OPEN', headRefOid: `sha${pr}` };
        } finally {
          inFlight--;
        }
      },
      prChecks: async () => {
        await delay(15);
        return [check('unit', 'SUCCESS')];
      },
    } as unknown as ForgeAdapter;
    const { code, report } = await drain(c.dir, {
      adapter: () => adapter,
      headChecks: () => { throw new Error('unused on non-GitHub'); },
      capacity: () => { throw new Error('unused on non-GitHub'); },
      now: () => NOW,
      concurrency: 3,
    });
    expect(code).toBe(0);
    expect(maxInFlight).toBe(3);
    expect(report.ready.map((r: { pr: number }) => r.pr)).toEqual([10, 11, 12, 13]);
    expect(report.ci_queue).toBeNull();
  });

  test.each([
    [['--nope'], {}, 'usage:'],
    [[], { pipeline: { ci_mode: 'fast' } }, 'pipeline.ci_mode'],
    [[], { pipeline: { ci_mode: 'async' } }, 'config has no "repo"'],
  ])('%j with %j exits 2', async (flags, config, message) => {
    const c = campaign({}, config);
    const r = await run(['--campaign-dir', c.dir, ...flags], forge({}).deps);
    expect(r.code).toBe(2);
    expect(r.err).toContain(message);
  });

  test.each([
    [{ enabled: 'yes' }, 'ci_capacity.enabled'],
    [{ lanes: 'ci' }, 'ci_capacity.lanes'],
    [{ lanes: [''] }, 'ci_capacity.lanes'],
    [[], 'ci_capacity must be an object'],
  ])('malformed ci_capacity %j exits 2 before any forge or capacity calls', async (ci_capacity, expectedMessage) => {
    const c = campaign({ '1': own(10) }, { repo: 'o/a', pipeline: { ci_mode: 'async' }, ci_capacity });
    let adapterCalls = 0;
    let headChecksCalls = 0;
    let capacityCalls = 0;
    const deps: CiDrainDeps = {
      adapter: () => {
        adapterCalls++;
        return forge({ 10: { checks: [check('unit', 'SUCCESS')] } }).deps.adapter(c.dir, { repo: 'o/a' });
      },
      headChecks: () => {
        headChecksCalls++;
        return [];
      },
      capacity: () => {
        capacityCalls++;
        return { capacity: null, warning: null };
      },
      now: () => NOW,
    };
    const r = await run(['--campaign-dir', c.dir], deps);
    expect(r.code).toBe(2);
    expect(r.out).toBeUndefined();
    expect(r.err).toStartWith('ci-drain:');
    expect(r.err).toContain(expectedMessage);
    expect(adapterCalls).toBe(0);
    expect(headChecksCalls).toBe(0);
    expect(capacityCalls).toBe(0);
  });

  test('CLI exits 2 with formatted stderr (not unhandled rejection exit 1) on malformed ci_capacity', () => {
    const c = campaign({}, { repo: 'o/a', pipeline: { ci_mode: 'async' }, ci_capacity: { enabled: 'yes' } });
    const proc = Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dir, 'ci-drain.ts'), '--campaign-dir', c.dir], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(proc.exitCode).toBe(2);
    expect(proc.stdout.toString().trim()).toBe('');
    const stderr = proc.stderr.toString().trim();
    expect(stderr).toStartWith('ci-drain:');
    expect(stderr).toContain('ci_capacity.enabled');
  });
});
