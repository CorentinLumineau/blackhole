import { commandHash, type LoopManifest } from './manifest.ts';
import type { KeptEntry, LedgerEntry } from './ledger.ts';

export const METRIC_CMD = 'sh metric.sh';

export const manifestOf = (over: Partial<LoopManifest> = {}): LoopManifest => ({
  id: 'debt',
  metric_cmd: METRIC_CMD,
  direction: 'lower',
  min_delta: 2,
  runs: 1,
  guard_cmds: [],
  guard_metrics: [],
  metric_paths: ['metric.sh'],
  max_budget: { attempts: 3, minutes: 1 },
  initiative: { id: 'kpi', milestone: 'M1' },
  scope_version: 1,
  ...over,
});

export const entryOf = (over: Partial<LedgerEntry> = {}): LedgerEntry => {
  const { before, after } = { before: 10, after: 7, ...(over as Partial<KeptEntry>) };
  return {
    date: '2026-12-22',
    loop: 'debt',
    commit: 'abc1234',
    base: 'def5678',
    before,
    after,
    delta: after - before,
    verdict: 'kept',
    command_hash: commandHash(METRIC_CMD),
    method_version: '1.0.0',
    scope_version: 1,
    initiative: 'kpi',
    milestone: 'M1',
    pr: null,
    ...over,
  } as LedgerEntry;
};
