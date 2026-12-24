import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { run } from './session-lot.ts';

const writeCampaign = (dir: string, config: Record<string, unknown>, queue?: unknown): string => {
  const campaign = path.join(dir, '.blackhole');
  fs.mkdirSync(campaign, { recursive: true });
  fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify(config));
  if (queue !== undefined) fs.writeFileSync(path.join(campaign, 'queue.json'), JSON.stringify(queue));
  return campaign;
};

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-lot-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('session-lot CLI', () => {
  test('resolve prints the pilot default for blackhole', () => {
    const dir = writeCampaign(tmp, { repo: 'CorentinLumineau/blackhole' });
    const r = run(['resolve', '--campaign-dir', dir]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out ?? '{}')).toMatchObject({
      granularity: 'batch',
      declared: null,
      guardrail_minutes: 300,
      guardrail_percent: 85,
      batch_min_issues: 5,
      batch_max_issues: 10,
    });
  });

  test('worktree prints the group lead when the session shares a worktree', () => {
    const dir = writeCampaign(
      tmp,
      { repo: 'acme/x', orchestrator_session: { granularity: 'batch' } },
      { issues: { '12': { group_lead: 10, group_members: [10, 12] } } },
    );
    expect(run(['worktree', '--issue', '12', '--campaign-dir', dir])).toEqual({ code: 0, out: '10' });
  });

  test('worktree prints the issue itself in single mode', () => {
    const dir = writeCampaign(tmp, { repo: 'acme/x' }, { issues: { '12': { group_lead: 10 } } });
    expect(run(['worktree', '--issue', '12', '--campaign-dir', dir])).toEqual({ code: 0, out: '12' });
  });

  test('handoff --write --complete records lot delivery', () => {
    const dir = writeCampaign(tmp, { orchestrator_session: { granularity: 'batch' } }, { issues: { '10': { group_members: [10, 11] } } });
    const r = run(
      ['handoff', '--lead', '10', '--started-at', '2026-12-24T10:00:00.000Z', '--now', '2026-12-24T12:00:00.000Z', '--complete', '--write', '--campaign-dir', dir],
    );
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out ?? '{}') as { next: string; reason: string; members: number[] };
    expect(body).toMatchObject({ next: 'deliver', reason: 'lot-complete', members: [10, 11] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'session-handoff.json'), 'utf8')).next).toBe('deliver');
  });

  test('handoff --stalled rotates before the guardrail', () => {
    const dir = writeCampaign(tmp, { orchestrator_session: { granularity: 'batch' } });
    const r = run(
      ['handoff', '--lead', '10', '--started-at', '2026-12-24T10:00:00.000Z', '--now', '2026-12-24T10:20:00.000Z', '--stalled', '--campaign-dir', dir],
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out ?? '{}')).toMatchObject({ next: 'rotate', reason: 'stall' });
  });

  test('disjoint reports overlapping vs separate lots', () => {
    const dir = writeCampaign(
      tmp,
      { orchestrator_session: { granularity: 'batch' } },
      {
        issues: {
          '10': { group_members: [10, 11], touch_paths: ['scripts/a.ts'] },
          '11': { touch_paths: ['scripts/a.ts'] },
          '20': { group_members: [20], touch_paths: ['src/b.ts'] },
        },
      },
    );
    const ok = run(['disjoint', '--leads', '10,20', '--campaign-dir', dir]);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out ?? '{}')).toEqual({ disjoint: true, conflicts: [] });
    const clash = run(['disjoint', '--leads', '10,11', '--campaign-dir', dir]);
    expect(JSON.parse(clash.out ?? '{}').disjoint).toBe(false);
  });

  test('a malformed block exits 2 with the key path', () => {
    const dir = writeCampaign(tmp, { orchestrator_session: { granularity: 'wave' } });
    const r = run(['resolve', '--campaign-dir', dir]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('orchestrator_session.granularity');
  });

  test('missing required flags is usage', () => {
    expect(run(['worktree']).code).toBe(2);
    expect(run(['handoff', '--lead', '1']).code).toBe(2);
    expect(run(['disjoint', '--leads', '10']).code).toBe(2);
    expect(run(['nope']).code).toBe(2);
  });
});
