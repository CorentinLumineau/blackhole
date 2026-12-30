import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { resolveCiCapacityConfig } from '../ci-capacity-reader.ts';
import { readLaneConfig } from '../lane.ts';
import { resolveCatchup } from '../catchup.ts';
import { readClaimLabels } from '../claim-release.ts';
import type { ReleaseDiscovery } from '../release-discovery.ts';
import { readReleaseContract, readVersionBump } from '../version-bump-model.ts';
import { NOT_PROBED } from './budget.ts';
import {
  autonomyRow,
  LAUNCH_ROW_CLAIMS,
  LAUNCH_ROW_LABELS,
  otherConfigRow,
  proposedReleaseBlock,
  releaseContractLine,
  releaseContractPatch,
  releaseContractRow,
  resourcePolicyRow,
  runPacingRow,
  unclaimedKeys,
  waveSchedulingRow,
  type RowClaim,
} from './launch-config-rows.ts';
import { buildLaunchSummary, gateCards, LAUNCH_ROW_KEYS, MAX_CONSEQUENCE_CHARS } from './launch-summary.ts';
import { buildStatusReport } from './report.ts';
import { loadCampaignState } from './state.ts';
import type { BudgetPanel, ForgeCounts, LaunchRowKey, PrSignal } from './types.ts';

const FIXTURES = path.resolve(import.meta.dir, '../../../fixtures/campaign-status');
const NOW_ISO = '2026-11-13T09:30:00.000Z';

const OVERRIDE_TEXT = `parallel_max raised by explicit owner instruction. ${'Conditions at the raise: plenty of free memory and a quiet host. '.repeat(10)}`;
const MERGE_NOTE = 'Owner note: auto-merge at LGTM with CI green, high-risk paths held.';

// The live config's shape, without secrets, plus every key a keyed claim lists with a non-default value.
const LIVE: Record<string, unknown> = {
  repo: 'acme/widgets',
  scope_milestone: 'v2.0',
  status_page: { enabled: true },
  target_branch: 'main',
  forge: 'github',
  parallel_max: 6,
  scaling: { floor: 2, cap: 12 },
  scratchpad_dir: '/tmp/campaign',
  size_label_prefix: 'size:',
  default_touch_paths: ['src/**'],
  issue_labels: { campaign: 'x' },
  scope_labels: ['x'],
  merge_mode: 'immediate',
  docs_governance: { enabled: true, write_governance: false, companion_files: true, docs_impact_routing: true, severity_overrides: {} },
  kaizen: { enabled: true, trigger: 'loops', loop_interval: 7 },
  autonomy: { mode: 'full', confidence_threshold: 90, design_autonomy: false, plan_critic: false, never_bypass: ['destructive'], granted_at: '2026-08-10', granted_by: 'owner', scope: 'all', merge_note: MERGE_NOTE },
  wave_scheduling: { shard_by_touch_path: true, hot_files_max_one_per_wave: ['a.ts', 'b.md'], rationale: 'why', batched_checks_pr: { allowed: true, rule: 'long rule' } },
  resource_policy: {
    fan_out_override: OVERRIDE_TEXT,
    mitigations: ['one', 'two', 'three'],
    testlock_carveout: { allowed: true, conditions: ['a', 'b', 'c', 'd'], scope: 'this repo' },
  },
  campaign_scope: { entries: [] },
  usage_budget: {
    enabled: true,
    five_hour: { no_spawn_at: 70, stop_workers_at: 80 },
    weekly: { no_new_starts_at: 60, stop_campaign_at: 70 },
    windows: ['seven_day'],
    coordination: { role: 'peer', manager_session: 'mgr-1', peer_floor: 2 },
  },
  usage_budget_note: 'note',
  ci_capacity: { enabled: true, lanes: ['ci', 'light'], queue_allowance: 2 },
  catchup: { weekly_target_pct: 80 },
  decisions: { mode: 'ask' },
  roadmap: { enabled: true, path: 'documentation/plans/roadmap.md' },
  release: { version_bump: 'per-pr' },
};

const probed = (over: Partial<BudgetPanel> = {}): BudgetPanel => ({ ...NOT_PROBED, probed: true, reason: null, source: 'rate-limit-cache', age_seconds: 120, ...over });

const online = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'full/forge.online.json'), 'utf-8')) as { forge: ForgeCounts; pr_signals: Record<string, PrSignal> };
const state = loadCampaignState(path.join(FIXTURES, 'full'));
// The Release contract row exists only while `release` is undeclared: LIVE declares it, so removing it is what shows the row.
const DISCOVERY: ReleaseDiscovery = { commits: 1, trailers: [{ key: 'Release', count: 1 }], proposal: { bump: 'none', reason: 'at-cut' } };
const rowsOf = (config: Record<string, unknown>) =>
  buildLaunchSummary({
    report: buildStatusReport({ ...state, config, forge: online.forge, prSignals: online.pr_signals, paceLine: null, hostNotes: [], generatedAt: NOW_ISO, pluginVersion: '9.9.9' }),
    config,
    budget: probed(),
    statusPage: { enabled: true },
    release: DISCOVERY,
  });
const shown = (rows: ReturnType<typeof rowsOf>, key: LaunchRowKey): string => {
  const r = rows.find((x) => x.key === key);
  return `${r?.value}\n${r?.consequence}`;
};
const without = (config: Record<string, unknown>, block: string, key?: string): Record<string, unknown> => {
  const copy = structuredClone(config);
  if (key === undefined) delete copy[block];
  else delete (copy[block] as Record<string, unknown>)[key];
  return copy;
};

/** Keys the read test exercises: every claim except `status_page` (built from page state, not config). */
const launchClaimReadCount = (): number => {
  let n = 0;
  for (const [rowKey, claims] of Object.entries(LAUNCH_ROW_CLAIMS) as [LaunchRowKey, readonly RowClaim[]][]) {
    if (rowKey === 'status_page') continue;
    for (const claim of claims) {
      n += typeof claim === 'string' ? 1 : claim.keys.length;
    }
  }
  return n;
};

describe('LAUNCH_ROW_CLAIMS', () => {
  test('has exactly one entry per launch row key', () => {
    expect(Object.keys(LAUNCH_ROW_CLAIMS)).toEqual([...LAUNCH_ROW_KEYS]);
    expect(Object.keys(LAUNCH_ROW_LABELS)).toEqual([...LAUNCH_ROW_KEYS]);
  });

  test('a whole-block claim is exclusive and no (block, key) pair is claimed twice', () => {
    const all = Object.values(LAUNCH_ROW_CLAIMS).flat() as RowClaim[];
    const whole = all.filter((c): c is string => typeof c === 'string');
    expect(new Set(whole).size).toBe(whole.length);
    const keyed = all.filter((c): c is Exclude<RowClaim, string> => typeof c !== 'string');
    for (const block of whole) expect(keyed.filter((c) => c.block === block)).toEqual([]);
    const pairs = keyed.flatMap((c) => c.keys.map((k) => `${c.block}.${k}`));
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  test('every claimed key is read: removing it from a config carrying all claimed keys changes the owning row', () => {
    // Staging carry follows `docs_governance.enabled` only; retired sub-flags are not launch claims.
    // Budget shows parallel_max only when pacing is off: it gets its own variant.
    const variants = [
      LIVE,
      { ...LIVE, usage_budget: { ...(LIVE.usage_budget as object), enabled: false } },
      // On is the default, so removing the key only shows in a config that switches it off.
      { ...LIVE, docs_governance: { enabled: false } },
    ];
    const checked: string[] = [];
    for (const [rowKey, claims] of Object.entries(LAUNCH_ROW_CLAIMS) as [LaunchRowKey, readonly RowClaim[]][]) {
      for (const claim of claims) {
        const removals: Array<[string, string?]> = typeof claim === 'string' ? [[claim]] : claim.keys.map((k): [string, string] => [claim.block, k]);
        for (const [block, key] of removals) {
          // A block the fixture does not carry cannot be reduced: the fixture must carry every claim.
          expect(block in LIVE).toBe(true);
          if (key !== undefined) expect(key in (LIVE[block] as Record<string, unknown>)).toBe(true);
          // The Status page row is built from the page's own state (`statusPage`), not from `config.status_page`: no config variant can reach it.
          if (rowKey === 'status_page') continue;
          const changed = variants.some((v) => shown(rowsOf(without(v, block, key)), rowKey) !== shown(rowsOf(v), rowKey));
          expect({ row: rowKey, block, key, changed }).toEqual({ row: rowKey, block, key, changed: true });
          checked.push(`${rowKey}:${block}${key ? `.${key}` : ''}`);
        }
      }
    }
    expect(checked).toContain('autonomy:autonomy.design_autonomy');
    expect(checked).toContain('peers:usage_budget.coordination');
    expect(checked).toContain('decisions:decisions');
    expect(checked).toHaveLength(launchClaimReadCount());
  });

  test('every built row carries the label LAUNCH_ROW_LABELS names for its key', () => {
    for (const r of rowsOf(LIVE)) expect(r.label).toBe(LAUNCH_ROW_LABELS[r.key]);
  });
});

describe('the run Pacing row', () => {
  test('an absent usage_budget and a disabled one read differently and both show the active stop lines (ADR-148)', () => {
    const absent = runPacingRow({}, NOT_PROBED);
    const disabled = runPacingRow({ usage_budget: { enabled: false } }, NOT_PROBED);
    expect(absent.value).toContain('usage_budget absent');
    expect(absent.value).toContain('5h 85/90%');
    expect(absent.value).toContain('weekly 92/95%');
    expect(absent.consequence).toContain('5h 85/90%');
    expect(absent.consequence).toContain('weekly 92/95%');
    expect(absent.consequence).not.toContain('no usage limit');
    expect(disabled.value).toContain('usage_budget disabled');
    expect(disabled.value).toContain('5h 85/90%');
    expect(disabled.value).toContain('weekly 92/95%');
    expect(disabled.value).not.toContain('usage_budget absent');
    expect(disabled.consequence).not.toContain('no usage limit');
    expect(absent.value).not.toBe(disabled.value);
  });

  test('an enabled budget shows both thresholds and the fixed pace gate max age, 600 s', () => {
    const row = runPacingRow({ usage_budget: { enabled: true, five_hour: { no_spawn_at: 70, stop_workers_at: 80 }, weekly: { no_new_starts_at: 60, stop_campaign_at: 70 } } }, NOT_PROBED);
    expect(row.value).toContain('5h 70/80%');
    expect(row.value).toContain('weekly 60/70%');
    expect(row.value).toContain('pace gate max age 600 s');
  });

  test('a probed panel names its source and age; a not-probed one names the reason', () => {
    expect(runPacingRow({}, probed()).value).toContain('reading source rate-limit-cache, 2 min old');
    const none = runPacingRow({}, { ...NOT_PROBED, reason: 'cache missing' });
    expect(none.value).toContain('no reading (cache missing)');
  });

  test('an invalid usage_budget is named, not thrown', () => {
    expect(runPacingRow({ usage_budget: { enabled: 'yes' } }, NOT_PROBED).value).toContain('usage_budget invalid');
  });

  test('is display-only: no question', () => {
    expect(gateCards([runPacingRow(LIVE, probed())], { printOnly: false })).toEqual([]);
  });
});

describe('the Autonomy, Resource policy and Wave scheduling rows', () => {
  test('Autonomy names the mode and what it decides without asking', () => {
    const row = autonomyRow({ autonomy: { mode: 'full' } });
    expect(row.value).toContain('mode full');
    expect(row.consequence).toBe('Split sign-offs, plan waivers and BLOCK remedies are decided without asking you; a design or concept approval still asks you.');
  });

  test('Autonomy names the plan critic only when the config turned it off', () => {
    expect(autonomyRow({ autonomy: { plan_critic: false } }).value).toContain('plan critic off');
    expect(autonomyRow({ autonomy: { plan_critic: true } }).value).not.toContain('plan critic');
  });

  test('Autonomy without a mode shows the fixed confidence threshold 80, whatever the config says', () => {
    const row = autonomyRow({});
    expect(row.value).toContain('mode unset');
    expect(row.value).toContain('confidence threshold 80');
    expect(autonomyRow({ autonomy: { confidence_threshold: 90, never_bypass: [] } }).consequence).toBe(autonomyRow({}).consequence);
  });

  test('Resource policy shows the fixed gate thresholds, never an owner note', () => {
    expect(resourcePolicyRow().value).toBe('gate defers below 2500 MB · pace max age 600 s');
    const row = rowsOf(LIVE).find((r) => r.key === 'resource_policy');
    expect(row).toEqual(rowsOf(without(LIVE, 'resource_policy')).find((r) => r.key === 'resource_policy'));
    expect(row?.value + (row?.consequence ?? '')).not.toContain(OVERRIDE_TEXT.slice(0, 40));
  });

  test('Wave scheduling shows the hot-file count only', () => {
    expect(waveSchedulingRow(LIVE).value).toBe('2 hot files');
    expect(waveSchedulingRow({ wave_scheduling: {} }).value).toBe('0 hot files');
  });

  test('an absent wave_scheduling block reads absent: defaults', () => {
    expect(waveSchedulingRow({}).value).toBe('absent: defaults');
  });

  test('every new row is display-only, has a header of 12 characters at most and a consequence within the limit', () => {
    const configs = [LIVE, {}, { autonomy: {}, resource_policy: {}, wave_scheduling: {}, usage_budget: {} }];
    for (const config of configs) {
      for (const r of [runPacingRow(config, probed()), autonomyRow(config), resourcePolicyRow(), waveSchedulingRow(config), otherConfigRow(config)]) {
        expect(r.adjustable).toBe(false);
        expect(r.header.length).toBeLessThanOrEqual(12);
        expect(r.consequence.length).toBeGreaterThan(0);
        expect(r.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
      }
    }
  });

  test('the new rows add no question to the gate', () => {
    const asked = gateCards(rowsOf(LIVE), { printOnly: false }).flatMap((c) => c.questions).map((q) => q.row);
    expect(asked).toEqual(['scope', 'merge', 'budget', 'status_page', 'kaizen_staging']);
  });
});

describe('the Other config row', () => {
  const names = (config: Record<string, unknown>): string[] => otherConfigRow(config).value.split(', ');

  test('lists unclaimed top-level keys and unread sub-keys, sorted, by name', () => {
    const list = names(LIVE);
    for (const k of ['usage_budget_note', 'default_touch_paths', 'campaign_scope', 'autonomy.merge_note', 'autonomy.scope', 'docs_governance.companion_files']) {
      expect(list).toContain(k);
    }
    expect(list).toEqual([...list].sort());
  });

  test('lists retired scaling.mb_per_worker under Other config while Budget keeps scaling.floor and scaling.cap', () => {
    const withRetired = { ...LIVE, scaling: { floor: 2, cap: 12, mb_per_worker: 1500 } };
    expect(names(withRetired)).toContain('scaling.mb_per_worker');
    expect(names(withRetired)).not.toContain('scaling.floor');
    expect(names(withRetired)).not.toContain('scaling.cap');
    expect(shown(rowsOf(withRetired), 'budget')).toBe(shown(rowsOf(LIVE), 'budget'));
  });

  test('lists retired usage_budget.rates under Other config while Pacing and Peers keep live usage_budget keys', () => {
    const withRetired = {
      ...LIVE,
      usage_budget: { ...(LIVE.usage_budget as Record<string, unknown>), rates: { worker_pct_per_hour: 9 } },
    };
    expect(names(withRetired)).toContain('usage_budget.rates');
    expect(shown(rowsOf(withRetired), 'pacing')).toBe(shown(rowsOf(LIVE), 'pacing'));
    expect(shown(rowsOf(withRetired), 'peers')).toBe(shown(rowsOf(LIVE), 'peers'));
  });

  test('omits what a row shows: claimed sub-keys and whole-block claims', () => {
    const list = names(LIVE);
    expect(list).not.toContain('usage_budget.coordination');
    expect(list).not.toContain('usage_budget.max_workers');
    expect(list).not.toContain('autonomy.mode');
    for (const k of ['repo', 'merge_mode', 'parallel_max', 'status_page', 'usage_budget', 'autonomy']) expect(list).not.toContain(k);
  });

  test('prints no value', () => {
    const row = otherConfigRow(LIVE);
    expect(row.value + row.consequence).not.toContain(MERGE_NOTE);
    expect(row.value + row.consequence).not.toContain('parallel_max raised');
  });

  test('a config whose keys are all claimed reads none', () => {
    const row = otherConfigRow({ repo: 'a/b', merge_mode: 'immediate', autonomy: { mode: 'full' } });
    expect(row.value).toBe('none');
    expect(row.consequence).toContain('Every config key is shown');
  });

  test('an invented top-level key is never dropped', () => {
    expect(names({ ...LIVE, zz_new_block: { x: 1 } })).toContain('zz_new_block');
  });

  test('a leftover sleep_mode block is not listed: the retired warning already names it', () => {
    expect(names({ ...LIVE, sleep_mode: { enabled: true } })).not.toContain('sleep_mode');
  });
});

describe('a legacy config that still carries a dropped optional key', () => {
  const LEGACY: Record<string, unknown> = {
    ...LIVE,
    catchup: { weekly_target_pct: 70, five_hour: { no_spawn_at: 60, stop_workers_at: 70 }, lane: 'a', claim_lease_hours: 12 },
    ci_capacity: { enabled: true, lanes: ['ci'], queue_allowance: 1 },
    claim_labels: ['claimed'],
    release: { version_bump: 'per-pr' },
    display_targets: ['desktop'],
    resource_policy: { ...(LIVE.resource_policy as object), gate: { defer_below_mem_mb: 3000 } },
  };

  test('the launch summary builds and every reader still resolves it', () => {
    expect(() => rowsOf(LEGACY)).not.toThrow();
    expect(() => resolveCatchup(LEGACY)).not.toThrow();
    expect(readLaneConfig(LEGACY)).toMatchObject({ lane: 'a' });
    expect(resolveCiCapacityConfig(LEGACY)).toMatchObject({ enabled: true, lanes: ['ci'] });
    expect(resourcePolicyRow().value).toContain('gate defers below 2500 MB');
    expect(() => readClaimLabels(LEGACY)).not.toThrow();
    expect(() => readVersionBump(LEGACY)).not.toThrow();
  });

  test('a malformed ci_capacity block does not throw the launch summary and is still named under Other config', () => {
    const malformed = { ...LIVE, ci_capacity: { enabled: 'yes', lanes: 7, queue_allowance: -1 } };
    expect(() => rowsOf(malformed)).not.toThrow();
    expect(unclaimedKeys(malformed)).toContain('ci_capacity');
  });

  test('the dropped keys are named under Other config and no row of their own shows them', () => {
    const list = unclaimedKeys(LEGACY);
    for (const k of ['catchup', 'ci_capacity', 'resource_policy']) expect(list).toContain(k);
    expect(rowsOf(LEGACY).map((r) => r.key)).not.toContain('ci_capacity' as LaunchRowKey);
    expect(Object.keys(LAUNCH_ROW_CLAIMS)).not.toContain('ci_capacity');
  });
});

describe('releaseContractLine', () => {
  const REPOS = JSON.parse(fs.readFileSync(path.resolve(import.meta.dir, '../../../fixtures/release-contract/repos.json'), 'utf8'));
  const lineFor = (repo: { config: unknown; exists: string[] }, exists?: string[]) => releaseContractLine(repo.config as Record<string, unknown>, (p) => (exists ?? repo.exists).includes(p));

  test('a declared contract shows the four values', () => {
    const line = lineFor(REPOS.declared);
    expect(line.startsWith('Release contract: declared')).toBe(true);
    for (const part of ['version_bump per-pr', '2 PR trailers (Changelog, Story)', '2 hold paths', 'doc AGENTS.md']) expect(line).toContain(part);
  });

  test('no contract and no evidence names the defaults', () => {
    const line = lineFor(REPOS.none);
    expect(line.startsWith('Release contract: undeclared')).toBe(true);
    expect(line).toContain('no release tooling found');
    for (const part of ['no PR trailer', 'no version bump', 'no changelog edit']) expect(line).toContain(part);
  });

  test('no contract with evidence names the paths found, never assumes them', () => {
    const line = lineFor(REPOS.none, ['.changeset', 'CHANGELOG.md']);
    expect(line).toContain('undeclared · found .changeset, CHANGELOG.md');
    expect(line).toContain('no PR trailer');
  });

  test('an invalid key shows its error and the defaults without throwing', () => {
    const line = releaseContractLine({ release: { pr_trailers: ['bad name'] } }, () => false);
    expect(line.startsWith('Release contract: invalid · release.pr_trailers:')).toBe(true);
    expect(line).toContain('no PR trailer');
  });

  test('the line shows counts, never a hold path, and caps printed trailer names', () => {
    expect(lineFor(REPOS.declared)).not.toContain('ops/');
    const many = Array.from({ length: 8 }, (_, i) => `T${i}`);
    const line = releaseContractLine({ release: { pr_trailers: many } }, () => false);
    expect(line).toContain('8 PR trailers (T0, T1, T2, T3, T4, +3 more)');
    expect(releaseContractLine({ release: { pr_trailers: ['Story'] } }, () => false)).toContain('1 PR trailer (Story)');
  });

  test('release is claimed by the Release contract row, not the Other config row', () => {
    expect(unclaimedKeys({ release: {} })).not.toContain('release');
    expect(LAUNCH_ROW_CLAIMS.release_contract).toEqual(['release']);
  });
});

describe('release contract row and patch', () => {
  const discovery: ReleaseDiscovery = {
    commits: 3,
    trailers: [{ key: 'Release', count: 2 }, { key: 'Closes', count: 1 }],
    proposal: { bump: 'none', reason: 'release.version_bump is at-cut: the cut bumps, not PRs' },
  };
  const proposal = proposedReleaseBlock('at-cut', discovery);

  test('the proposal carries the model and the discovered trailer names', () => {
    expect(proposal).toEqual({ version_bump: 'at-cut', pr_trailers: ['Release', 'Closes'] });
  });

  test('an undeclared config with a discovery is an adjustable row with the three options', () => {
    const row = releaseContractRow({}, discovery);
    expect(row?.key).toBe('release_contract');
    expect(row?.adjustable).toBe(true);
    expect(row?.options?.map((o) => o.label)).toEqual(['Confirm', 'Edit', 'Keep undeclared']);
    expect(row?.value).toContain('2 PR trailers found (Release, Closes)');
    expect(row?.value).toContain('proposed bump none');
    expect(row!.consequence.length).toBeLessThanOrEqual(MAX_CONSEQUENCE_CHARS);
  });

  test('no row without a discovery, for a declared contract, or for an invalid one', () => {
    expect(releaseContractRow({}, null)).toBeNull();
    expect(releaseContractRow({ release: { version_bump: 'per-pr' } }, discovery)).toBeNull();
    expect(releaseContractRow({ release: { pr_trailers: ['bad name'] } }, discovery)).toBeNull();
  });

  test('confirm and edit results are declared contracts; keep returns null', () => {
    const confirmed = releaseContractPatch({ kind: 'confirm' }, proposal);
    expect(readReleaseContract({ release: confirmed }).declared).toBe(true);
    expect(confirmed).toEqual(proposal);
    const edited = releaseContractPatch({ kind: 'edit', release: { version_bump: 'per-pr', pr_trailers: ['Release'], doc: 'CHANGELOG.md' } }, proposal);
    expect(readReleaseContract({ release: edited })).toMatchObject({ declared: true, prTrailers: ['Release'], doc: 'CHANGELOG.md' });
    expect(releaseContractPatch({ kind: 'keep' }, proposal)).toBeNull();
  });

  test('an invalid edit throws with the release. key path', () => {
    expect(() => releaseContractPatch({ kind: 'edit', release: { pr_trailers: ['bad name'] } }, proposal)).toThrow(/^release\.pr_trailers:/);
    expect(() => releaseContractPatch({ kind: 'edit', release: { pr_trailers: ['Release', 'Release'] } }, proposal)).toThrow(/^release\.pr_trailers: duplicate/);
    expect(() => releaseContractPatch({ kind: 'edit', release: { version_bump: 'weekly' } }, proposal)).toThrow(/^release\.version_bump:/);
    expect(() => releaseContractPatch({ kind: 'edit', release: {} }, proposal)).toThrow(/^release:/);
  });
});
