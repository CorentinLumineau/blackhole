import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectStatusReport, readCatchup, readingFromUsageReport } from './campaign-status.ts';
import { NOT_PROBED } from './lib/campaign-status/budget.ts';
import { fakeForge, prRow } from './lib/campaign-status/forge-fake.ts';
import type { UsageReport, UsageSource } from './lib/usage-source.ts';

const FIXTURES = path.resolve(import.meta.dir, '../fixtures/campaign-status');
const GENERATED_AT = '2026-12-02T11:00:00.000Z';

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function copyCampaignFixture(forge = 'gitea'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-summary-perf-'));
  tempDirs.push(dir);
  const campaign = path.join(dir, '.blackhole');
  fs.cpSync(path.join(FIXTURES, 'full'), campaign, { recursive: true });
  const cfgPath = path.join(campaign, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf-8')), forge }));
  return campaign;
}

describe('collectStatusReport summaryOnly (#1771)', () => {
  test('summaryOnly skips prView, prChecks, mergedPrs, crossRepoBlockers, and readBudgetPanel', async () => {
    const adapter = fakeForge({
      forge: 'gitea',
      issues: [],
      prs: { open: [prRow(203), prRow(206)] },
    });

    const res = await collectStatusReport(copyCampaignFixture(), false, GENERATED_AT, adapter, { summaryOnly: true });
    expect(res.report.forge.ok).toBe(true);
    expect(res.report.forge.openPrs).toBe(2);
    expect(res.report.forge_checked).toBe(false);
    expect(res.report.budget).toEqual(NOT_PROBED);
    expect(res.crossRepoBlockers).toBeUndefined();
    expect(adapter.calls.filter((c) => c.startsWith('prView:'))).toEqual([]);
    expect(adapter.calls.filter((c) => c.startsWith('prChecks:'))).toEqual([]);
    expect(adapter.calls.some((c) => c.startsWith('prList:all'))).toBe(false);
    expect(adapter.calls).toContain('issueList');
    expect(adapter.calls).toContain('prList:open:1000');
  });

  test('default collectStatusReport continues reading prSignals and mergedPrs', async () => {
    const adapter = fakeForge({
      forge: 'gitea',
      issues: [],
      prs: {
        open: [prRow(203)],
        all: [prRow(205, { state: 'MERGED', mergedAt: '2026-12-01T10:00:00Z' })],
      },
      views: { 203: prRow(203, { labels: ['ai-review:LGTM'], mergeable: true }) },
      checks: { 203: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
    });

    const res = await collectStatusReport(copyCampaignFixture(), false, GENERATED_AT, adapter);
    expect(res.report.forge.ok).toBe(true);
    expect(res.report.forge_checked).toBe(true);
    expect(adapter.calls).toContain('prView:203');
    expect(adapter.calls).toContain('prChecks:203');
    expect(adapter.calls.some((c) => c.startsWith('prList:all'))).toBe(true);
  });
});

describe('readCatchup single usage probe & readingFromUsageReport (#1771)', () => {
  const NOW = 1796209000;

  test('readCatchup calls source.report once and source.read zero times, sharing one reading', () => {
    let reportCalls = 0;
    let readCalls = 0;
    const sampleReport: UsageReport = {
      plan: 'unknown',
      windows: [
        { name: 'five_hour', used_pct: 12.34, resets_at: NOW + 7200 },
        { name: 'seven_day', used_pct: 55.5, resets_at: NOW + 4 * 24 * 3600 },
      ],
      extra_usage: null,
      source: 'antigravity-cli',
      provider: 'agy',
      read_at: NOW,
      reason: null,
    };
    const fakeSource: UsageSource = {
      name: 'antigravity-cli',
      cachePath: null,
      report: () => {
        reportCalls++;
        return sampleReport;
      },
      read: () => {
        readCalls++;
        throw new Error('readCatchup must not call source.read()');
      },
    };

    const res = readCatchup(
      { catchup: { lane: 'antigravity' } },
      'antigravity',
      { floorPct: null, noSpawnAt: null, stopWorkersAt: null, lane: null, usageFile: null },
      NOW,
      '/tmp/nonexistent-history.jsonl',
      fakeSource,
    );

    expect(reportCalls).toBe(1);
    expect(readCalls).toBe(0);
    expect(res.pacing?.used_pct).toBe(55.5);
    expect(res.budget?.five_hour_pct).toBe(12.34);
    expect(res.budget?.weekly_pct).toBe(55.5);
  });

  test('readingFromUsageReport mirrors usageSourceFor window restriction and empty states', () => {
    const none = readingFromUsageReport(
      { plan: 'unknown', windows: [], extra_usage: null, source: 'none', provider: 'none', read_at: null, reason: 'unavailable' },
      'antigravity-cli',
      {},
    );
    expect(none).toEqual({ source: 'antigravity-cli', limits: null, windows: [], reason: 'unavailable' });

    const empty = readingFromUsageReport(
      { plan: 'unknown', windows: [], extra_usage: null, source: 'antigravity-cli', provider: 'agy', read_at: NOW, reason: null },
      'antigravity-cli',
      {},
    );
    expect(empty).toEqual({ source: 'antigravity-cli', limits: null, windows: [], reason: 'no plan limits' });

    const filtered = readingFromUsageReport(
      {
        plan: 'unknown',
        windows: [
          { name: 'five_hour', used_pct: 10, resets_at: NOW + 3600 },
          { name: 'seven_day', used_pct: 50, resets_at: NOW + 86400 },
        ],
        extra_usage: null,
        source: 'antigravity-cli',
        provider: 'agy',
        read_at: NOW,
        reason: null,
      },
      'antigravity-cli',
      { usage_budget: { windows: ['seven_day'] } },
    );
    expect(filtered.windows).toEqual(['seven_day']);
    expect(filtered.limits).toEqual({ seven_day: { used_percentage: 50, resets_at: NOW + 86400 } });
    expect(filtered.reason).toBeNull();
  });
});
