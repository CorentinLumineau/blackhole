import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectStatusReport } from './lib/campaign-status/collect.ts';
import { NOT_PROBED } from './lib/campaign-status/budget.ts';
import { fakeForge, prRow } from './lib/campaign-status/forge-fake.ts';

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
  test('summaryOnly skips prView, prChecks, crossRepoBlockers, and readBudgetPanel but keeps the merged-PR read', async () => {
    const adapter = fakeForge({
      forge: 'gitea',
      issues: [],
      prs: { open: [prRow(203), prRow(206)], all: [prRow(205, { state: 'MERGED', mergedAt: '2026-12-01T10:00:00Z' })] },
    });

    const res = await collectStatusReport(copyCampaignFixture(), false, GENERATED_AT, adapter, { summaryOnly: true });
    expect(res.report.forge.ok).toBe(true);
    expect(res.report.forge.openPrs).toBe(2);
    expect(res.report.forge_checked).toBe(false);
    expect(res.report.budget).toEqual(NOT_PROBED);
    expect(res.crossRepoBlockers).toBeUndefined();
    expect(adapter.calls.filter((c) => c.startsWith('prView:'))).toEqual([]);
    expect(adapter.calls.filter((c) => c.startsWith('prChecks:'))).toEqual([]);
    expect(adapter.calls.filter((c) => c.startsWith('prList:all')).length).toBe(1);
    expect(adapter.calls).toContain('issueList');
    expect(adapter.calls).toContain('prList:open:1000');
  });

  test('summaryOnly keeps merged-PR reconciliation in sync with the full read', async () => {
    const queueNamedMerged = prRow(205, { state: 'MERGED', mergedAt: '2026-12-01T10:00:00Z' });
    const untrackedMerged = prRow(299, { state: 'MERGED', mergedAt: '2026-12-01T10:00:00Z' });
    const build = (all: ReturnType<typeof prRow>[]) => fakeForge({ forge: 'gitea', issues: [], prs: { open: [prRow(206)], all } });
    const summary = await collectStatusReport(copyCampaignFixture(), false, GENERATED_AT, build([queueNamedMerged, untrackedMerged]), { summaryOnly: true });
    const full = await collectStatusReport(copyCampaignFixture(), false, GENERATED_AT, build([queueNamedMerged, untrackedMerged]));
    const unreconciled = await collectStatusReport(copyCampaignFixture(), false, GENERATED_AT, build([]), { summaryOnly: true });
    expect(summary.report.counts.queue).toEqual(full.report.counts.queue);
    expect(summary.report.stage_counts.done).toEqual(full.report.stage_counts.done);
    expect(summary.report.stage_counts.done).toBe(unreconciled.report.stage_counts.done + 1);
    expect(summary.report.board.some((c) => c.pr === 299 && c.stage === 'done')).toBe(true);
    expect(unreconciled.report.board.some((c) => c.pr === 299)).toBe(false);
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
