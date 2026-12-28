import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { validateStateWrite } from './lib/state-write-guard.ts';
import { waitReason } from './lib/campaign-status/blocked-classes.ts';
import { queueRefusals } from './lib/lifecycle.ts';
import { EXCLUDED_NOTE, LEGACY_PHASE_MAP, LEGACY_STATUS_MAP, migrateQueueEntries, migrateUserQueueOrder, parseCliArgs, runQueueMigration } from './queue-migrate.ts';

// Fixture-driven coverage for the legacy queue status/phase mapping and the one-shot file
// protocol, isolated from any live `.blackhole/queue.json` via makeTempDir.

describe('migrateQueueEntries', () => {
  test('legacy "done" with a PR becomes merged, without one closed; both move to phase done', () => {
    const { issues, changes } = migrateQueueEntries({
      '1': { status: 'done', phase: 'loop', pr: 40 },
      '2': { status: 'done', phase: 'implement', pr: null },
      '3': { status: 'done' },
    });
    expect(issues['1']).toMatchObject({ status: 'merged', phase: 'done', pr: 40 });
    expect(issues['2']).toMatchObject({ status: 'closed', phase: 'done' });
    expect(issues['3']).toMatchObject({ status: 'closed', phase: 'done' });
    expect([...new Set(changes.map((c) => c.issue))]).toEqual(['1', '2', '3']);
  });

  test('legacy "in-review" becomes in-flight in phase review', () => {
    const { issues } = migrateQueueEntries({ '5': { status: 'in-review', phase: 'implement', pr: 9 } });
    expect(issues['5']).toMatchObject({ status: 'in-flight', phase: 'review', pr: 9 });
  });

  test('legacy "excluded" becomes blocked behind the owner gate, never ready and never dropped', () => {
    const { issues } = migrateQueueEntries({
      '999': { status: 'excluded' },
      '1000': { status: 'excluded', notes: 'owner said skip' },
    });
    expect(issues['999']).toMatchObject({ status: 'blocked', notes: EXCLUDED_NOTE });
    expect(issues['1000']).toMatchObject({ status: 'blocked', notes: `${EXCLUDED_NOTE}; owner said skip` });
    // The status page and the blocked/ready promotion read the leading token as an owner gate.
    for (const n of ['999', '1000']) {
      expect(waitReason(issues[n] as never, {})).toEqual({ waitsOn: 'awaiting-user-clarification', owner: true });
    }
  });

  test('legacy phase "loop" on open work goes back to the step it waits for, which the write guard accepts', () => {
    const live = { '7': { status: 'in-flight', phase: 'loop', pr: 9 }, '8': { status: 'ready', phase: 'loop' }, '9': { status: 'blocked', phase: 'loop' } };
    const { issues } = migrateQueueEntries(live);
    expect(Object.values(issues).map((e) => (e as { phase: string }).phase)).toEqual(['review', 'handle', 'done']);
    expect(queueRefusals({ issues: live }, { issues })).toEqual([]);
  });

  test('legacy phase "loop" becomes done on a non-legacy status', () => {
    const { issues, changes } = migrateQueueEntries({ '7': { status: 'merged', phase: 'loop' } });
    expect(issues['7']).toMatchObject({ status: 'merged', phase: 'done' });
    expect(changes).toEqual([{ issue: '7', field: 'phase', from: 'loop', to: 'done' }]);
  });

  test('documented entries and entries without status/phase are untouched and not counted', () => {
    const input = { '1': { status: 'ready', phase: 'handle', title: 't' }, '2': {} };
    const { issues, changes } = migrateQueueEntries(input);
    expect(issues).toEqual(input);
    expect(changes).toEqual([]);
  });

  test('an unrecognized value throws naming the entry, rather than guessing', () => {
    expect(() => migrateQueueEntries({ '42': { status: 'parked' } })).toThrow(/#42.*"parked"/);
    expect(() => migrateQueueEntries({ '43': { status: 'ready', phase: 'qa' } })).toThrow(/#43.*"qa"/);
  });

  test('every mapped value passes the state-write guard', () => {
    const dir = makeTempDir('queue-migrate-guard');
    try {
      const entries: Record<string, unknown> = {};
      let n = 1;
      for (const status of Object.keys(LEGACY_STATUS_MAP)) entries[String(n++)] = { status, phase: 'implement', pr: 1 };
      for (const phase of Object.keys(LEGACY_PHASE_MAP)) entries[String(n++)] = { status: 'ready', phase };
      const tmpPath = path.join(dir, 'queue.json.tmp');
      fs.writeFileSync(tmpPath, JSON.stringify({ issues: migrateQueueEntries(entries).issues }));
      expect(validateStateWrite({ tmpPath, livePath: null, entityKey: 'issues' })).toEqual({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('migrateUserQueueOrder', () => {
  const queue = {
    user_queue_order: [9, 1, 2, 3, 4, 5, 6],
    issues: {
      '1': { status: 'merged' },
      '2': { status: 'closed' },
      '3': { status: 'ready', notes: 'auto-sync ingest (turn 7)' },
      '4': { status: 'ready', notes: 'Ingested turn 13 from forge' },
      '5': { status: 'ready', notes: null },
      '6': { status: 'ready', notes: 'owner pin: do first' },
    },
  };
  test('drops missing, terminal and untouched ingest entries; keeps the rest in order', () => {
    expect(migrateUserQueueOrder(queue)).toEqual({ order: [5, 6], dropped: [9, 1, 2, 3, 4], kept: [5, 6] });
  });
  test('an ingest note on a non-ready entry is kept: someone has touched it', () => {
    const q = { user_queue_order: [1], issues: { '1': { status: 'in-flight', notes: 'auto-sync ingest' } } };
    expect(migrateUserQueueOrder(q).order).toEqual([1]);
  });
  test('is idempotent', () => {
    const once = migrateUserQueueOrder(queue);
    expect(migrateUserQueueOrder({ ...queue, user_queue_order: once.order }).dropped).toEqual([]);
  });
  test('an absent user_queue_order is empty', () => {
    expect(migrateUserQueueOrder({ issues: {} })).toEqual({ order: [], dropped: [], kept: [] });
  });
});

describe('runQueueMigration', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const fixture = () => {
    const dir = makeTempDir('queue-migrate-run');
    dirs.push(dir);
    const queue = {
      refreshed_at: '2026-11-20T00:00:00.000Z',
      user_queue_order: [1, 2],
      issues: { '1': { status: 'done', phase: 'loop', pr: 3 }, '2': { status: 'excluded', phase: 'handle' } },
    };
    fs.writeFileSync(path.join(dir, 'queue.json'), `${JSON.stringify(queue, null, 2)}\n`);
    return { dir, queue };
  };

  test('dry run (the default) reports the changes and writes nothing', () => {
    const { dir } = fixture();
    const before = fs.readFileSync(path.join(dir, 'queue.json'), 'utf8');
    const result = runQueueMigration(dir, { now: '2026-11-23T00:00:00.000Z' });
    expect(result.applied).toBe(false);
    expect(result.changes.length).toBe(3);
    expect(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
  });

  test('--apply snapshots to archive/, installs through the guard, keeps every entry and other keys', () => {
    const { dir } = fixture();
    const result = runQueueMigration(dir, { apply: true, now: '2026-11-23T00:00:00.000Z' });
    expect(result.applied).toBe(true);
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
    expect(Object.keys(written.issues)).toEqual(['1', '2']);
    expect(written.issues['1']).toMatchObject({ status: 'merged', phase: 'done' });
    expect(written.issues['2']).toMatchObject({ status: 'blocked', phase: 'handle' });
    expect(written.user_queue_order).toEqual([2]);
    expect(written.refreshed_at).toBe('2026-11-23T00:00:00.000Z');
    const snapshots = fs.readdirSync(path.join(dir, 'archive')).filter((f) => f.startsWith('queue-'));
    expect(snapshots.length).toBe(1);
    const snapshot = JSON.parse(fs.readFileSync(path.join(dir, 'archive', snapshots[0]), 'utf8'));
    expect(snapshot.issues['1'].status).toBe('done');
    expect(snapshot.issues['2'].status).toBe('excluded');
  });

  test('--apply drops ingest-appended pins from a queue with no legacy values, then a second run is a no-op', () => {
    const dir = makeTempDir('queue-migrate-order');
    dirs.push(dir);
    const queue = {
      user_queue_order: [1, 2],
      issues: { '1': { status: 'ready', phase: 'handle', notes: 'auto-sync ingest' }, '2': { status: 'ready', phase: 'handle', notes: 'owner pin' } },
    };
    fs.writeFileSync(path.join(dir, 'queue.json'), `${JSON.stringify(queue, null, 2)}\n`);
    expect(runQueueMigration(dir)).toMatchObject({ applied: false, orderDropped: [1], orderKept: [2] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')).user_queue_order).toEqual([1, 2]);
    expect(runQueueMigration(dir, { apply: true })).toMatchObject({ applied: true, orderDropped: [1] });
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
    expect(written.user_queue_order).toEqual([2]);
    expect(Object.keys(written.issues)).toEqual(['1', '2']);
    expect(runQueueMigration(dir, { apply: true })).toMatchObject({ applied: false, orderDropped: [] });
  });

  test('a clean queue is a no-op even with --apply', () => {
    const dir = makeTempDir('queue-migrate-clean');
    dirs.push(dir);
    const raw = `${JSON.stringify({ issues: { '1': { status: 'ready', phase: 'handle' } } }, null, 2)}\n`;
    fs.writeFileSync(path.join(dir, 'queue.json'), raw);
    const result = runQueueMigration(dir, { apply: true });
    expect(result).toMatchObject({ applied: false, changes: [] });
    expect(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')).toBe(raw);
  });
});

describe('parseCliArgs', () => {
  test('defaults to ./.blackhole and a dry run', () => {
    expect(parseCliArgs([], '/repo')).toEqual({ campaignDir: '/repo/.blackhole', apply: false });
  });

  test('resolves relative and absolute --campaign-dir values and --apply switch', () => {
    expect(parseCliArgs(['--campaign-dir', 'custom/.blackhole'], '/repo')).toEqual({
      campaignDir: '/repo/custom/.blackhole',
      apply: false,
    });
    expect(parseCliArgs(['--campaign-dir', '/abs/dir', '--apply'], '/repo')).toEqual({
      campaignDir: '/abs/dir',
      apply: true,
    });
    expect(parseCliArgs(['--apply', '--campaign-dir', '/abs/dir'], '/repo')).toEqual({
      campaignDir: '/abs/dir',
      apply: true,
    });
    expect(parseCliArgs(['--campaign-dir', '/first', '--campaign-dir', '/second'], '/repo')).toEqual({
      campaignDir: '/second',
      apply: false,
    });
  });

  test('--campaign-dir with no value is a usage error, even with --apply', () => {
    expect(parseCliArgs(['--campaign-dir'], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--campaign-dir', '--apply'], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--apply', '--campaign-dir'], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
  });

  test('empty or whitespace-only --campaign-dir is a usage error instead of resolving to cwd', () => {
    expect(parseCliArgs(['--campaign-dir', ''], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--campaign-dir', '   '], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--campaign-dir', '\t\n'], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--campaign-dir', '', '--apply'], '/repo')).toEqual({ error: '--campaign-dir requires a non-empty value' });
  });

  test('shadowed invalid repeated flags are rejected', () => {
    expect(parseCliArgs(['--campaign-dir', '', '--campaign-dir', '/abs'], '/repo')).toEqual({
      error: '--campaign-dir requires a non-empty value',
    });
    expect(parseCliArgs(['--campaign-dir', '   ', '--campaign-dir', '/abs'], '/repo')).toEqual({
      error: '--campaign-dir requires a non-empty value',
    });
    expect(parseCliArgs(['--campaign-dir', '--apply', '--campaign-dir', '/abs'], '/repo')).toEqual({
      error: '--campaign-dir requires a non-empty value',
    });
    expect(parseCliArgs(['--campaign-dir', '--campaign-dir', '/abs'], '/repo')).toEqual({
      error: '--campaign-dir requires a non-empty value',
    });
    expect(parseCliArgs(['--apply', 'yes', '--apply'], '/repo')).toEqual({ error: '--apply takes no value' });
    expect(parseCliArgs(['--apply', ''], '/repo')).toEqual({ error: '--apply takes no value' });
  });

  test('stray positionals and -- end-of-options tokens are usage errors', () => {
    expect(parseCliArgs(['extra'], '/repo')).toEqual({ error: 'Unexpected argument: extra' });
    expect(parseCliArgs(['extra', '--apply'], '/repo')).toEqual({ error: 'Unexpected argument: extra' });
    expect(parseCliArgs(['--campaign-dir', '/abs', 'extra'], '/repo')).toEqual({ error: 'Unexpected argument: extra' });
    expect(parseCliArgs(['--'], '/repo')).toEqual({ error: 'Unexpected argument: --' });
    expect(parseCliArgs(['--', '--apply'], '/repo')).toEqual({ error: 'Unexpected argument: --' });
    expect(parseCliArgs(['--campaign-dir', '/abs', '--'], '/repo')).toEqual({ error: 'Unexpected argument: --' });
    expect(parseCliArgs(['--campaign-dir', '/abs', '--', 'extra'], '/repo')).toEqual({
      error: 'Unexpected argument: --',
    });
    expect(parseCliArgs(['--apply', '--'], '/repo')).toEqual({ error: 'Unexpected argument: --' });
  });

  test('unknown flags (including prototype keys) and a value after --apply are usage errors', () => {
    expect(parseCliArgs(['--force'], '/repo')).toEqual({ error: 'Unknown flag(s): force' });
    expect(parseCliArgs(['--foo', '--bar'], '/repo')).toEqual({ error: 'Unknown flag(s): foo, bar' });
    expect(parseCliArgs(['--__proto__'], '/repo')).toEqual({ error: 'unknown flag: --__proto__' });
    expect(parseCliArgs(['--__proto__', 'polluted'], '/repo')).toEqual({ error: 'unknown flag: --__proto__' });
    expect(parseCliArgs(['--constructor'], '/repo')).toEqual({ error: 'Unknown flag(s): constructor' });
    expect(parseCliArgs(['--apply', 'yes'], '/repo')).toEqual({ error: '--apply takes no value' });
  });

  test('the CLI exits 2 on --campaign-dir with no value and writes nothing', async () => {
    const proc = Bun.spawn(['bun', 'run', path.join(import.meta.dirname, 'queue-migrate.ts'), '--apply', '--campaign-dir'], { stderr: 'pipe', stdout: 'pipe' });
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain('--campaign-dir requires a non-empty value');
  });

  test('the CLI exits 2 on empty or whitespace --campaign-dir even from a directory containing queue.json', async () => {
    const dir = makeTempDir('queue-migrate-cli-empty-dir');
    try {
      const raw = `${JSON.stringify({ issues: { '1': { status: 'done', phase: 'loop', pr: 3 } } }, null, 2)}\n`;
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(queuePath, raw);
      const scriptPath = path.join(import.meta.dirname, 'queue-migrate.ts');

      for (const value of ['', '   ']) {
        const proc = Bun.spawn(['bun', 'run', scriptPath, '--campaign-dir', value, '--apply'], {
          cwd: dir,
          stderr: 'pipe',
          stdout: 'pipe',
        });
        expect(await proc.exited).toBe(2);
        expect(await new Response(proc.stderr).text()).toContain('--campaign-dir requires a non-empty value');
        expect(fs.readFileSync(queuePath, 'utf8')).toBe(raw);
        expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
