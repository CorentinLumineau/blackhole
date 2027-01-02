import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import { createGitHubAdapter } from './lib/forge-adapter/index.ts';
import { parseCheckpointFrontmatter } from './lib/campaign-status/checkpoint.ts';
import { parseStatusArgs } from './lib/campaign-status/cli.ts';
import { collectStatusReport, readDocCarry, readDocLifecycle } from './lib/campaign-status/collect.ts';
import { renderConfigSummary } from './lib/campaign-status/config-summary.ts';
import { fetchForgeCounts } from './lib/campaign-status/forge.ts';
import type { Route } from './lib/campaign-status/types.ts';
import { readTemplateVersion } from './lib/campaign-status/launch-cli.ts';
import { BUNDLED_DOC_CONTRACT } from './lib/doc-contract.ts';
import { formatDashboard, formatScopeLabel, renderViewSection } from './lib/campaign-status/dashboard.ts';
import { fakeForge, prRow } from './lib/campaign-status/forge-fake.ts';
import {
  hermeticEnv as buildHermeticEnv,
  restoreHostEnv,
  type SavedHostEnv,
  stripHostEnv,
} from './lib/campaign-status/test-host-env.ts';
import { runRows } from './lib/campaign-status/run-state.ts';
import { doneIssues } from './lib/campaign-status/decide-round.ts';
import {
  computeStatusCounts,
  computeWaves,
  countLedgerByStatus,
  discoveryFilings,
  groupIssuesByPhase,
  renderRouteChain,
} from './lib/campaign-status/queue.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const fullRoute: Route = {
  needs_split: false,
  needs_research: true,
  needs_investigation: true,
  needs_design: true,
  task_type: 'feature',
  plan_mode: 'full',
  security_review_required: true,
  confidence: { split: 95, design: 80, plan_mode: 70, security: 90 },
  computed_at_phase: 'handle',
  revision: 1,
};

// The fixtures sit inside this checkout. A git ceiling at the checkout root stops peer detection
// from resolving the checkout's own git common dir, where a live campaign's registry may be.
const hermeticEnv = (overrides?: Record<string, string>) => buildHermeticEnv({ ceilingDir: root, overrides });

describe('renderRouteChain', () => {
  test('absent route renders a not-yet-routed placeholder, no crash', () => {
    expect(renderRouteChain(undefined, 'handle')).toContain('not yet routed');
  });

  test('full route renders the planned conditional chain', () => {
    const out = renderRouteChain(fullRoute, 'plan');
    expect(out).toContain('Handle');
    expect(out).toContain('research');
    expect(out).toContain('investigate');
    expect(out).toContain('design-gate');
    expect(out).toContain('Plan(full)');
    expect(out).toContain('Implement');
    expect(out).toContain('Review(security)');
  });

  test('marks the current phase in the chain', () => {
    const out = renderRouteChain(fullRoute, 'plan');
    // current phase 'plan' is marked; a different phase is not
    expect(out).toMatch(/▸Plan\(full\)◂/);
    expect(out).not.toMatch(/▸Implement◂/);
  });

  test('shows per-flag confidence inline', () => {
    const out = renderRouteChain(fullRoute, 'handle');
    expect(out).toContain('split:95');
    expect(out).toContain('design:80');
    expect(out).toContain('plan:70');
    expect(out).toContain('sec:90');
  });

  test('plan_mode absent defaults to full', () => {
    const out = renderRouteChain(
      { needs_design: false, security_review_required: false },
      'plan',
    );
    expect(out).toContain('Plan(full)');
  });

  test('needs_split voids siblings — renders only the split branch', () => {
    const out = renderRouteChain(
      { ...fullRoute, needs_split: true, confidence: { split: 60 } },
      'handle',
    );
    expect(out).toContain('Split');
    expect(out).not.toContain('design-gate');
    expect(out).not.toContain('Review(security)');
  });

  test('omits optional steps when their flags are false', () => {
    const out = renderRouteChain(
      {
        needs_split: false,
        needs_research: false,
        needs_investigation: false,
        needs_design: false,
        task_type: 'bugfix',
        plan_mode: 'quick',
        security_review_required: false,
      },
      'implement',
    );
    expect(out).not.toContain('research');
    expect(out).not.toContain('analyze');
    expect(out).not.toContain('brainstorm');
    expect(out).not.toContain('design-gate');
    expect(out).toContain('Plan(quick)');
    expect(out).toContain('Review'); // present…
    expect(out).not.toContain('Review(security)'); // …but not the security variant
  });

  test('shows design-gate when design confidence is below 70, and omits it at 70 without needs_design (#3290)', () => {
    const lowConfFalse = renderRouteChain(
      { needs_design: false, plan_mode: 'quick', confidence: { design: 69 } },
      'handle',
    );
    expect(lowConfFalse).toContain('▸Handle◂ → design-gate → Plan(quick) → Implement → Review');

    const lowConfUnset = renderRouteChain(
      { plan_mode: 'quick', confidence: { design: 50 } },
      'handle',
    );
    expect(lowConfUnset).toContain('design-gate');

    const atThreshold = renderRouteChain(
      { needs_design: false, plan_mode: 'quick', confidence: { design: 70 } },
      'handle',
    );
    expect(atThreshold).not.toContain('design-gate');
    expect(atThreshold).toContain('▸Handle◂ → Plan(quick) → Implement → Review');
  });

  test('shows brainstorm followed by design-gate, and analyze in execution order (#3290)', () => {
    const brainstormOnly = renderRouteChain(
      { needs_brainstorm: true, needs_design: false, confidence: { design: 90 }, plan_mode: 'full' },
      'handle',
    );
    expect(brainstormOnly).toContain('▸Handle◂ → brainstorm → design-gate → Plan(full) → Implement → Review');

    const brainstormAndDesign = renderRouteChain(
      { needs_brainstorm: true, needs_design: true, plan_mode: 'full' },
      'handle',
    );
    expect(brainstormAndDesign.match(/design-gate/g)?.length).toBe(1);

    const analysisOnly = renderRouteChain(
      { needs_analysis: true, needs_design: false, plan_mode: 'quick' },
      'handle',
    );
    expect(analysisOnly).toContain('▸Handle◂ → analyze → Plan(quick) → Implement → Review');

    const allSteps = renderRouteChain(
      {
        ...fullRoute,
        needs_analysis: true,
        needs_brainstorm: true,
      },
      'plan',
    );
    expect(allSteps).toContain(
      'Handle → research → investigate → analyze → brainstorm → design-gate → ▸Plan(full)◂ → Implement → Review(security)',
    );
  });

  test('needs_split still voids analyze, brainstorm, and low-confidence design-gate (#3290)', () => {
    const out = renderRouteChain(
      {
        needs_split: true,
        needs_analysis: true,
        needs_brainstorm: true,
        confidence: { split: 90, design: 40 },
      },
      'handle',
    );
    expect(out).not.toContain('analyze');
    expect(out).not.toContain('brainstorm');
    expect(out).not.toContain('design-gate');
  });
});

describe('computeWaves', () => {
  test('a cross-repo key is skipped, not turned into NaN (#1499)', () => {
    const result = computeWaves({
      '10': { status: 'ready' },
      'blackhole#1168': { status: 'ready', depends_on: [10] },
    });
    expect(result).toEqual({ waves: [[10]], unresolved: [] });
  });

  test('empty queue yields no waves and no unresolved', () => {
    const { waves, unresolved } = computeWaves({});
    expect(waves).toEqual([]);
    expect(unresolved).toEqual([]);
  });

  test('linear dependency chain becomes sequential waves', () => {
    const { waves } = computeWaves({
      '1': { status: 'ready', depends_on: [] },
      '2': { status: 'ready', depends_on: [1] },
      '3': { status: 'ready', depends_on: [2] },
    });
    expect(waves).toEqual([[1], [2], [3]]);
  });

  test('diamond dependency places shared child once, after both parents', () => {
    const { waves } = computeWaves({
      '1': { status: 'ready', depends_on: [] },
      '2': { status: 'ready', depends_on: [1] },
      '3': { status: 'ready', depends_on: [1] },
      '4': { status: 'ready', depends_on: [2, 3] },
    });
    expect(waves).toEqual([[1], [2, 3], [4]]);
  });

  test('all empty depends_on collapse to a single Wave 0', () => {
    const { waves } = computeWaves({
      '5': { status: 'ready', depends_on: [] },
      '6': { status: 'ready', depends_on: [] },
      '7': { status: 'ready' },
    });
    expect(waves).toEqual([[5, 6, 7]]);
  });

  test('dependency already merged/closed is treated as satisfied', () => {
    const { waves } = computeWaves({
      '1': { status: 'merged', depends_on: [] },
      '2': { status: 'ready', depends_on: [1] },
    });
    // merged issue #1 is excluded from waves; #2's dep is satisfied → Wave 0
    expect(waves).toEqual([[2]]);
  });

  test('circular dependency surfaces in unresolved, no infinite loop', () => {
    const { waves, unresolved } = computeWaves({
      '1': { status: 'ready', depends_on: [2] },
      '2': { status: 'ready', depends_on: [1] },
    });
    expect(waves).toEqual([]);
    expect(unresolved.sort()).toEqual([1, 2]);
  });

  test('self-cycle surfaces in unresolved without infinite loop', () => {
    const { waves, unresolved } = computeWaves({
      '1': { status: 'ready', depends_on: [1] },
    });
    expect(waves).toEqual([]);
    expect(unresolved).toEqual([1]);
  });

  test('dep id absent from the in-scope map is treated as satisfied (documented limitation)', () => {
    // #999 is out of campaign scope → not a key of issues → treated as satisfied.
    const { waves, unresolved } = computeWaves({
      '50': { status: 'ready', depends_on: [999] },
    });
    expect(waves).toEqual([[50]]);
    expect(unresolved).toEqual([]);
  });

  // Shared fixture: asserts computeWaves matches queue-dag.md § Steps 4-5 semantics
  // (Wave 0 = empty depends_on; Wave N = deps merged/closed in prior waves).
  test('shared fixture matches queue-dag Step 4 wave numbering', () => {
    const { waves, unresolved } = computeWaves({
      '301': { status: 'ready', depends_on: [] },
      '298': { status: 'ready', depends_on: [] },
      '302': { status: 'ready', depends_on: [298] },
      '305': { status: 'ready', depends_on: [301, 302] },
    });
    expect(waves).toEqual([[298, 301], [302], [305]]);
    expect(unresolved).toEqual([]);
  });
});

describe('parseCheckpointFrontmatter', () => {
  test('parses YAML frontmatter fields', () => {
    const meta = parseCheckpointFrontmatter(`---
refreshed_at: 2026-07-05T12:00:00.000Z
orchestrator_turn_id: 7
last_completed_phase: review
---

# Campaign Checkpoint
`);
    expect(meta.orchestrator_turn_id).toBe(7);
    expect(meta.last_completed_phase).toBe('review');
  });

  test.each(['null', '', 'abc'])('orchestrator_turn_id %p leaves the field undefined, never NaN (#2634)', (raw) => {
    const meta = parseCheckpointFrontmatter(`---\norchestrator_turn_id: ${raw}\nlast_completed_phase: review\n---\n`);
    expect(meta.orchestrator_turn_id).toBeUndefined();
    expect(meta.last_completed_phase).toBe('review');
  });
});

describe('groupIssuesByPhase', () => {
  test('a cross-repo key yields only integer rows and is listed in crossRepo (#1499)', () => {
    const grouped = groupIssuesByPhase({
      '10': { status: 'ready' },
      'blackhole#1168': { status: 'ready' },
    });
    expect(grouped.active.map((r) => r.num)).toEqual([10]);
    expect(grouped.active.every((r) => Number.isInteger(r.num))).toBe(true);
    expect(grouped.crossRepo).toEqual(['blackhole#1168']);
  });

  test('doneIssues drops a done cross-repo key instead of emitting NaN (#1499)', () => {
    expect(doneIssues({ '10': { status: 'merged' }, 'blackhole#1162': { status: 'merged' } })).toEqual([10]);
  });

  test('splits active vs done and in-flight', () => {
    const grouped = groupIssuesByPhase({
      '22': { title: 'A', phase: 'review', status: 'in-flight', pr: 40 },
      '21': { title: 'B', phase: 'done', status: 'merged', pr: 41 },
      '20': { title: 'C', phase: 'implement', status: 'ready' },
      '19': { title: 'D', phase: 'plan', status: 'blocked', notes: 'overlap' },
    });
    expect(grouped.inFlight).toHaveLength(1);
    expect(grouped.done).toHaveLength(1);
    expect(grouped.ready).toHaveLength(1);
    expect(grouped.blocked).toHaveLength(1);
  });
});

describe('countLedgerByStatus', () => {
  test('counts open severities and deferred', () => {
    const counts = countLedgerByStatus([
      { status: 'open', severity: 'BLOCK' },
      { status: 'open', severity: 'WARN' },
      { status: 'deferred', severity: 'WARN', deferred_to_issue: 99 },
    ]);
    expect(counts.open).toBe(2);
    expect(counts.block).toBe(1);
    expect(counts.deferred).toBe(1);
  });

  // Issue #1455 — the optional tier is INFO (legacy NOTE and mercure tiers read through the aliases).
  test('counts the optional tier as info, reading legacy and mercure spellings', () => {
    const counts = countLedgerByStatus([
      { status: 'open', severity: 'INFO' },
      { status: 'open', severity: 'NOTE' },
      { status: 'open', severity: 'HIGH' },
      { status: 'open', severity: 'LOW' },
    ]);
    expect(counts.info).toBe(2);
    expect(counts.block).toBe(1);
    expect(counts.warn).toBe(1);
  });
});

describe('discoveryFilings', () => {
  test('extracts deferred_to_issue rows', () => {
    const filed = discoveryFilings([
      { status: 'deferred', deferred_to_issue: 46, summary: 'Remove synth', vcode: 'V-YAGNI' },
      { status: 'open', deferred_to_issue: null },
    ]);
    expect(filed).toEqual([{ issue: 46, summary: 'Remove synth', vcode: 'V-YAGNI' }]);
  });
});

describe('formatDashboard', () => {
  const baseOpts = {
    checkpoint: { orchestrator_turn_id: 3 },
    queue: { refreshed_at: '2026-07-05T18:00:00.000Z', issues: {} },
    ledger: { findings: [] },
    forge: { openIssues: 6, openPrs: 0, ok: true },
  };

  test('renders milestone scope and in-flight table', () => {
    const out = formatDashboard({
      ...baseOpts,
      scope: { milestone: 'v0.4.2' },
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: {
          '34': {
            title: 'Model inherit',
            phase: 'plan',
            status: 'in-flight',
          },
        },
      },
    });

    expect(out).toContain('milestone **v0.4.2**');
    expect(out).toContain('Turn:** 3');
    expect(out).toContain('6 open issues');
    expect(out).toContain('### In-flight');
    expect(out).toContain('#34 Model inherit');
  });

  // Issue #1455 — the ledger line names the optional tier INFO, not the retired NOTE.
  test('ledger line labels the optional tier INFO', () => {
    const out = formatDashboard({
      ...baseOpts,
      scope: { milestone: 'v0.4.2' },
      ledger: { findings: [{ status: 'open', severity: 'INFO' }] },
    });
    expect(out).toContain('INFO 1');
    expect(out).not.toContain('NOTE');
  });

  test('renders label scope', () => {
    const out = formatDashboard({
      ...baseOpts,
      scope: { labels: ['size:xs', 'track:standard'] },
    });

    expect(out).toContain('labels `size:xs`, `track:standard`');
  });

  test('renders blocked issues with notes', () => {
    const out = formatDashboard({
      ...baseOpts,
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: {
          '19': {
            title: 'Overlap fix',
            phase: 'plan',
            status: 'blocked',
            notes: 'awaiting-user-clarification',
          },
        },
      },
    });

    expect(out).toContain('### Blocked');
    expect(out).toContain('**#19** Overlap fix — awaiting-user-clarification');
  });

  test('renders ready issues with phase', () => {
    const out = formatDashboard({
      ...baseOpts,
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: {
          '20': { title: 'Next up', phase: 'implement', status: 'ready' },
          '21': { title: 'Another', phase: 'handle', status: 'ready' },
        },
      },
    });

    expect(out).toContain('### Ready');
    expect(out).toContain('#20 (implement)');
    expect(out).toContain('#21 (handle)');
  });

  test('renders completed queue with PR links', () => {
    const out = formatDashboard({
      ...baseOpts,
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: {
          '10': { title: 'Done', phase: 'done', status: 'merged', pr: 42 },
          '11': { title: 'Closed', phase: 'done', status: 'closed' },
        },
      },
    });

    expect(out).toContain('### Completed (queue)');
    expect(out).toContain('#10 → PR #42');
    expect(out).toContain('#11');
  });

  test('renders deferred discovery filings with vcode', () => {
    const out = formatDashboard({
      ...baseOpts,
      ledger: {
        findings: [
          {
            status: 'deferred',
            deferred_to_issue: 46,
            summary: 'Remove synth',
            vcode: 'V-YAGNI',
          },
        ],
      },
    });

    expect(out).toContain('### Issues filed (deferred discoveries)');
    expect(out).toContain('**#46** — Remove synth (`V-YAGNI`)');
  });

  test('renders ledger open with severity and issue_ref', () => {
    const out = formatDashboard({
      ...baseOpts,
      ledger: {
        findings: [
          {
            id: 'F-00001',
            status: 'open',
            vcode: 'V-SCOPE-02',
            severity: 'BLOCK',
            summary: 'Touch-path violation',
            issue_ref: 34,
          },
        ],
      },
    });

    expect(out).toContain('### Ledger open');
    expect(out).toContain('**F-00001** `V-SCOPE-02` BLOCK — Touch-path violation (#34)');
  });

  test('shows forge unavailable when gh fails', () => {
    const out = formatDashboard({
      ...baseOpts,
      forge: { openIssues: 0, openPrs: 0, ok: false, error: 'skipped' },
    });

    expect(out).toContain('**Forge:** unavailable (skipped)');
  });

  // Issue #864: the whole point of `fetchForgeCounts` returning `ok: false` on a `gh pr list`
  // failure is that this renderer — the actual consumer an unattended orchestrator's dashboard
  // read goes through — must show "unavailable", never a PR count it never actually obtained.
  test('shows forge unavailable, not a false-clean PR count, when only the PR-list half of the forge read failed', () => {
    const out = formatDashboard({
      ...baseOpts,
      forge: { openIssues: 3, openPrs: 0, ok: false, error: 'pr list failed' },
    });

    expect(out).toContain('**Forge:** unavailable (pr list failed)');
    expect(out).not.toMatch(/\d+ open PRs?/);
  });

  test('renders active workers from checkpoint body', () => {
    const out = formatDashboard({
      ...baseOpts,
      checkpointBody: `---
orchestrator_turn_id: 5
---

# Campaign Checkpoint

## In-flight workers

- worker_1: issue #34 (plan)
- worker_2: issue #35 (implement)

## Next actions
`,
    });

    expect(out).toContain('### Active workers');
    expect(out).toContain('worker_1: issue #34 (plan)');
    expect(out).toContain('worker_2: issue #35 (implement)');
  });

  test('renders Routing section for issues carrying a route', () => {
    const out = formatDashboard({
      ...baseOpts,
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: {
          '34': {
            title: 'Routed issue',
            phase: 'plan',
            status: 'in-flight',
            route: {
              needs_design: true,
              plan_mode: 'full',
              security_review_required: true,
              confidence: { split: 90, design: 75, plan_mode: 60, security: 88 },
            },
          },
        },
      },
    });

    expect(out).toContain('### Routing');
    expect(out).toContain('#34');
    expect(out).toContain('design-gate');
    expect(out).toContain('Review(security)');
  });

  test('omits Routing section when no issue has a route', () => {
    const out = formatDashboard({
      ...baseOpts,
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: { '34': { title: 'No route', phase: 'plan', status: 'in-flight' } },
      },
    });

    expect(out).not.toContain('### Routing');
  });

  test('renders Waves section from the dependency DAG', () => {
    const out = formatDashboard({
      ...baseOpts,
      queue: {
        refreshed_at: '2026-07-05T18:00:00.000Z',
        issues: {
          '1': { title: 'Root', phase: 'handle', status: 'ready', depends_on: [] },
          '2': { title: 'Child', phase: 'handle', status: 'ready', depends_on: [1] },
        },
      },
    });

    expect(out).toContain('### Waves');
    expect(out).toContain('Wave 0');
    expect(out).toContain('Wave 1');
    expect(out).toContain('#1');
    expect(out).toContain('#2');
  });
});

describe('renderConfigSummary', () => {
  test('renders every campaign-shaping field at its template default for an empty config', () => {
    const out = renderConfigSummary({});

    expect(out).toContain('all open issues');
    // merge_mode is the deliberate no-default exception (ruling R-002,
    // documentation/reference/product-principles.md) — an absent value must render as an
    // explicit unset sentinel, never silently fall back to "immediate".
    expect(out).toContain('**Merge mode:** unset (bootstrap-blocking)');
    expect(out).toContain('**Parallel max:** 4');
    expect(out).toContain('**Kaizen:** disabled');
    // The absent-block default (config-template.md's `docs_governance.enabled` row); the explicit
    // values are covered by the two tests below.
    expect(out).toContain('**Docs governance:** enabled');
    expect(out).toContain('**Incident mode:** disabled');
    // The hardcoded behaviours (worker policy, auto-sync, adaptive routing) are not config: the summary lists none of them.
    expect(out).not.toContain('Worker model policy');
    expect(out).not.toContain('Auto-sync');
    expect(out).not.toContain('Adaptive routing');
  });

  test('renders explicitly-set values over the defaults', () => {
    const out = renderConfigSummary({
      scope_milestone: 'v0.14.0',
      merge_mode: 'gated-batch',
      parallel_max: 2,
      kaizen: { enabled: true },
      docs_governance: { enabled: false },
      incident_mode: { enabled: true },
      // Legacy keys a pre-hardcoding config may still carry: ignored, so the summary reads the same.
      ...({ worker_model_policy: 'quality-first', auto_sync: false, adaptive_routing: false } as object),
    });

    expect(out).toContain('milestone **v0.14.0**');
    expect(out).toContain('**Merge mode:** gated-batch');
    expect(out).toContain('**Parallel max:** 1');
    expect(out).toContain('**Kaizen:** enabled');
    expect(out).toContain('**Docs governance:** disabled');
    expect(out).toContain('**Incident mode:** enabled');
    expect(out).not.toContain('quality-first');
    expect(out).not.toContain('Auto-sync');
    expect(out).not.toContain('Adaptive routing');
  });

  // Explicit-true leg (issue #477): pinned separately from the absent-block case above so a
  // future regression that flips the SSOT default back to "on" is caught even if someone edits
  // this leg's assertion in isolation.
  test('renders explicitly-enabled docs_governance as enabled', () => {
    const out = renderConfigSummary({ docs_governance: { enabled: true } });

    expect(out).toContain('**Docs governance:** enabled');
    expect(out).not.toContain('Docs governance.');
  });

  test('legacy docs_governance sub-flags are ignored: a block that only enables the gate reads the same', () => {
    const plain = renderConfigSummary({ docs_governance: { enabled: true } });
    const legacy = renderConfigSummary({
      docs_governance: { enabled: true, ...({ write_governance: false, companion_files: false, docs_impact_routing: false } as object) },
    });
    expect(legacy).toBe(plain);
  });

  // V-DRY-01 regression guard: the summary must not grow a second scope-label formatter that
  // can drift from the dashboard's. Both render the shared formatScopeLabel output verbatim.
  test('scope wording is byte-identical to the dashboard for the same scope', () => {
    const config = { scope_labels: ['size:xs', 'track:standard'] };
    const expected = formatScopeLabel({ labels: config.scope_labels }, 'markdown');

    expect(expected).toBe('labels `size:xs`, `track:standard`');
    expect(renderConfigSummary(config)).toContain(expected);
    expect(
      formatDashboard({
        checkpoint: { orchestrator_turn_id: 3 },
        queue: { refreshed_at: '2026-07-05T18:00:00.000Z', issues: {} },
        ledger: { findings: [] },
        forge: { openIssues: 6, openPrs: 0, ok: true },
        scope: { labels: config.scope_labels },
      }),
    ).toContain(expected);
  });

  // Issue #3806: Incident mode must use strict incidentArmed() so non-boolean enabled values
  // cannot report "**Incident mode:** enabled" while parallelMaxOf() leaves the override inactive.
  test.each([
    ['string "false"', 'false'],
    ['string "true"', 'true'],
    ['number 1', 1],
  ])('treats non-boolean incident_mode.enabled (%s) as disabled, matching Parallel max', (_label, enabled) => {
    const out = renderConfigSummary({
      parallel_max: 6,
      incident_mode: { enabled: enabled as unknown as boolean },
    });

    expect(out).toContain('**Parallel max:** 6');
    expect(out).toContain('**Incident mode:** disabled');
  });

  test('renders incident_mode.enabled === true as enabled alongside the incident Parallel max override', () => {
    const out = renderConfigSummary({
      parallel_max: 6,
      incident_mode: { enabled: true },
    });

    expect(out).toContain('**Parallel max:** 1');
    expect(out).toContain('**Incident mode:** enabled');
  });
});

describe('fetchForgeCounts', () => {
  const github = createGitHubAdapter('owner/repo');
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;

  afterEach(() => {
    spawnSpy?.mockRestore();
  });

  function fakeChild(result: { status?: number | null; stdout?: string; stderr?: string }): childProcess.ChildProcess {
    const child = new EventEmitter() as childProcess.ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      stdin: EventEmitter & { write: () => boolean; end: () => void };
      kill: () => boolean;
    };
    child.stdout = new EventEmitter() as never;
    child.stderr = new EventEmitter() as never;
    child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} }) as never;
    child.kill = () => true;
    queueMicrotask(() => {
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout, 'utf-8'));
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr, 'utf-8'));
      child.emit('close', result.status ?? 0, null);
    });
    return child;
  }

  // Every forge read is `gh api -X GET <endpoint>` (ADR-048); route the mock by endpoint.
  function mockGhCalls(
    handlers: {
      issue?: () => Partial<childProcess.SpawnSyncReturns<string>>;
      pr?: () => Partial<childProcess.SpawnSyncReturns<string>>;
    },
  ): void {
    spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
      const endpoint = String(args?.[3] ?? '');
      if (endpoint.includes('/issues')) return fakeChild(handlers.issue?.() ?? { status: 0, stdout: '[]', stderr: '' });
      if (endpoint.includes('/pulls')) return fakeChild(handlers.pr?.() ?? { status: 0, stdout: '[]', stderr: '' });
      return fakeChild({ status: 1, stdout: '', stderr: 'unexpected gh api endpoint' });
    });
  }
  const endpointFor = (kind: string): string =>
    String(spawnSpy.mock.calls.find((call) => String(call[1]?.[3]).includes(kind))?.[1]?.[3]);
  const issueRow = (number: number, extra: Record<string, unknown> = {}) => ({
    number,
    title: `t${number}`,
    body: null,
    labels: [],
    milestone: null,
    state: 'open',
    ...extra,
  });
  const prRow = (number: number) => ({
    number,
    title: `p${number}`,
    body: null,
    head: { ref: 'b', sha: 's' },
    state: 'open',
    merged_at: null,
  });

  test('returns open issue and PR counts when both REST reads succeed', async () => {
    mockGhCalls({
      issue: () => ({ status: 0, stdout: JSON.stringify([issueRow(1), issueRow(2)]), stderr: '' }),
      pr: () => ({ status: 0, stdout: JSON.stringify([prRow(10)]), stderr: '' }),
    });

    expect(await fetchForgeCounts({}, github)).toEqual({
      openIssues: 2,
      openPrs: 1,
      openPrList: [{ number: 10, title: 'p10' }],
      ok: true,
    });

    expect(spawnSpy).toHaveBeenCalledTimes(2);
    expect(endpointFor('/issues')).toStartWith('repos/owner/repo/issues?state=open');
    expect(endpointFor('/pulls')).toStartWith('repos/owner/repo/pulls?state=open');
  });

  test('does not count pull requests the issues endpoint returns', async () => {
    mockGhCalls({
      issue: () => ({
        status: 0,
        stdout: JSON.stringify([issueRow(1), issueRow(2, { pull_request: { url: 'x' } })]),
        stderr: '',
      }),
    });

    expect((await fetchForgeCounts({}, github)).openIssues).toBe(1);
  });

  test('returns structured error when issue list fails', async () => {
    mockGhCalls({
      issue: () => ({ status: 1, stdout: '', stderr: 'rate limited' }),
    });

    expect(await fetchForgeCounts({}, github)).toEqual({
      openIssues: 0,
      openPrs: 0,
      ok: false,
      error: 'rate limited',
    });
  });

  test('returns a forge-neutral invalid JSON error when issue stdout is not JSON', async () => {
    mockGhCalls({
      issue: () => ({ status: 0, stdout: 'not-json', stderr: '' }),
    });

    expect(await fetchForgeCounts({}, github)).toEqual({
      openIssues: 0,
      openPrs: 0,
      ok: false,
      error: 'the forge answered with invalid JSON',
    });
  });

  // Issue #864: a PR-list failure used to collapse into `openPrs: 0, ok: true` —
  // indistinguishable from the legitimate "zero open PRs" state. The dashboard (and any other
  // consumer reading `ok`) must be able to tell "forge unreachable" from "forge says zero".
  test('reports ok:false with the stderr text when issue list succeeds but PR list fails', async () => {
    mockGhCalls({
      issue: () => ({ status: 0, stdout: JSON.stringify([issueRow(1), issueRow(2), issueRow(3)]), stderr: '' }),
      pr: () => ({ status: 1, stdout: '', stderr: 'pr list failed' }),
    });

    expect(await fetchForgeCounts({}, github)).toEqual({
      openIssues: 3,
      openPrs: 0,
      ok: false,
      error: 'pr list failed',
    });
  });

  test('applies milestone scope to the fetched issues', async () => {
    mockGhCalls({
      issue: () => ({
        status: 0,
        stdout: JSON.stringify([issueRow(1, { milestone: { title: 'v0.4.2' } }), issueRow(2, { milestone: { title: 'v0.5' } })]),
        stderr: '',
      }),
    });

    expect((await fetchForgeCounts({ milestone: 'v0.4.2' }, github)).openIssues).toBe(1);
  });
});

describe('parseStatusArgs', () => {
  test('--stale-check and --record-refresh select their modes and exclude every other output mode', () => {
    expect(parseStatusArgs(['--stale-check']).mode).toBe('stale-check');
    expect(parseStatusArgs(['--record-refresh', 'w.json']).mode).toBe('record-refresh');
    for (const other of [['--json'], ['--html'], ['--data', 'x'], ['--db-batch', 'x'], ['--record-refresh', 'f']]) {
      expect(() => parseStatusArgs(['--stale-check', ...other])).toThrow(/only one of/);
    }
    expect(() => parseStatusArgs(['--record-refresh'])).toThrow(/requires a file/);
  });

  test('--stale-check gates on the recorded refresh without a forge call', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-cli-'));
    try {
      for (const name of ['queue.json', 'findings-ledger.json', 'owner-decisions.json']) fs.writeFileSync(path.join(dir, name), '{}');
      const run = (...args: string[]) =>
        childProcess.spawnSync('bun', ['run', path.join(root, 'scripts/campaign-status.ts'), ...args, '--campaign-dir', dir], { encoding: 'utf-8', env: hermeticEnv() });
      const command = `bun run "${path.resolve(import.meta.dir, 'campaign-status.ts')}" --db-batch .blackhole/.tmp/status-batch --versions .blackhole/.tmp/status-versions`;
      const missing = run('--record-refresh', path.join(dir, 'absent.json'));
      expect(missing.status).toBe(2);
      expect(fs.existsSync(path.join(dir, 'status-refresh.json'))).toBe(false);
      const never = run('--stale-check');
      expect(never.status).toBe(1);
      expect(never.stdout).toContain(command);
      const batch = path.join(dir, 'writes.json');
      fs.writeFileSync(batch, '[]');
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(batch, later, later);
      expect(run('--record-refresh', batch).status).toBe(0);
      const fresh = run('--stale-check');
      expect(fresh.status).toBe(0);
      expect(fresh.stdout).toBe('');
      const newer = new Date(Date.now() + 10000);
      fs.utimesSync(path.join(dir, 'queue.json'), newer, newer);
      const stale = run('--stale-check');
      expect(stale.status).toBe(1);
      expect(stale.stdout).toContain('queue.json');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--stale-check exits 0 with a disabled line when status_page.enabled is false', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-cli-disabled-'));
    try {
      for (const name of ['queue.json', 'findings-ledger.json', 'owner-decisions.json']) fs.writeFileSync(path.join(dir, name), '{}');
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ status_page: { enabled: false } }));
      const run = (...args: string[]) =>
        childProcess.spawnSync('bun', ['run', path.join(root, 'scripts/campaign-status.ts'), ...args, '--campaign-dir', dir], { encoding: 'utf-8', env: hermeticEnv() });

      // Never refreshed: still exits 0 with a clear disabled message.
      const never = run('--stale-check');
      expect(never.status).toBe(0);
      expect(never.stdout.trim()).toBe('status page disabled (status_page.enabled: false)');

      // Stale refresh record: still exits 0 with the disabled message.
      const batch = path.join(dir, 'writes.json');
      fs.writeFileSync(batch, '[]');
      const past = new Date(Date.now() - 10_000);
      fs.utimesSync(batch, past, past);
      expect(run('--record-refresh', batch).status).toBe(0);
      const stale = run('--stale-check');
      expect(stale.status).toBe(0);
      expect(stale.stdout.trim()).toBe('status page disabled (status_page.enabled: false)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--stale-check preserves exit 1/0 behavior when status_page.enabled is true or omitted in config.json', () => {
    for (const config of [{ status_page: { enabled: true } }, {}]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-cli-enabled-'));
      try {
        for (const name of ['queue.json', 'findings-ledger.json', 'owner-decisions.json']) fs.writeFileSync(path.join(dir, name), '{}');
        fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
        const run = (...args: string[]) =>
          childProcess.spawnSync('bun', ['run', path.join(root, 'scripts/campaign-status.ts'), ...args, '--campaign-dir', dir], { encoding: 'utf-8', env: hermeticEnv() });

        const never = run('--stale-check');
        expect(never.status).toBe(1);
        expect(never.stdout).toContain('never refreshed');

        const batch = path.join(dir, 'writes.json');
        fs.writeFileSync(batch, '[]');
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(batch, later, later);
        expect(run('--record-refresh', batch).status).toBe(0);
        const fresh = run('--stale-check');
        expect(fresh.status).toBe(0);
        expect(fresh.stdout).toBe('');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('no subcommand defaults to the dashboard, preserving existing invocations', () => {
    expect(parseStatusArgs([]).mode).toBe('dashboard');
    expect(parseStatusArgs(['--no-gh'])).toMatchObject({ mode: 'dashboard', skipGh: true });
  });

  test('config-summary subcommand selects the config summary', () => {
    expect(parseStatusArgs(['config-summary']).mode).toBe('config-summary');
  });

  test('flags still parse when combined with a subcommand', () => {
    const parsed = parseStatusArgs(['config-summary', '--campaign-dir', '/tmp/campaign']);
    expect(parsed.mode).toBe('config-summary');
    expect(parsed.campaignDir).toBe('/tmp/campaign');
  });

  test('an unknown subcommand is not silently treated as the dashboard', () => {
    expect(() => parseStatusArgs(['bogus-command'])).toThrow(/bogus-command/);
  });

  test.each([
    [['--campaign-dir=/x', '--json'], 'Unknown argument "--campaign-dir=/x"'],
    [['--jsno'], 'Unknown argument "--jsno"'],
    [['--html', 'page.html'], 'Unknown argument "page.html"'],
    [['--no-gh', 'config-summary'], 'Unknown argument "config-summary"'],
    [['config-summary', '--jsno'], 'Unknown argument "--jsno"'],
    [['--json', '--campaign-dir'], '--campaign-dir requires a directory'],
    [['--campaign-dir', '--json'], '--campaign-dir requires a directory'],
    [['--html', '--out'], '--out requires a file'],
    [['--html', '--out', '--no-gh'], '--out requires a file'],
  ])('rejects %j instead of dropping an argument', (argv, message) => {
    expect(() => parseStatusArgs(argv)).toThrow(message);
  });
});

describe('main() CLI entrypoint — no campaign directory', () => {
  test('missing campaign dir: names the directory, exits 0, no stack trace on stderr', () => {
    const missingDir = path.join(os.tmpdir(), `blackhole-issue928-missing-${Date.now()}`);
    expect(fs.existsSync(missingDir)).toBe(false);
    const proc = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--campaign-dir', missingDir, '--no-gh'],
      cwd: root,
      env: hermeticEnv(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = proc.stdout.toString();
    // stderr emptiness is the falsifiable check — an uncaught throw still emits stack-frame
    // lines on stderr even when stdout also carries text, so stdout content alone can't tell
    // "handled cleanly" from "crashed but happened to log something first".
    expect(proc.stderr.toString()).toBe('');
    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain(missingDir);
    expect(stdout.toLowerCase()).toContain('no campaign');
  });

  test('malformed config.json: stays an error, distinguishable from the absent-directory case (AC 2)', () => {
    const campaignDir = path.join(os.tmpdir(), `blackhole-issue928-corrupt-${Date.now()}`);
    fs.mkdirSync(campaignDir, { recursive: true });
    fs.writeFileSync(path.join(campaignDir, 'config.json'), '{ not valid json', 'utf-8');
    try {
      const proc = Bun.spawnSync({
        cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--campaign-dir', campaignDir, '--no-gh'],
        cwd: root,
        env: hermeticEnv(),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(proc.exitCode).not.toBe(0);
    } finally {
      fs.rmSync(campaignDir, { recursive: true, force: true });
    }
  });
});

const FULL = path.join(root, 'fixtures/campaign-status/full');
const RELEASE_LINE = 'Release contract:';
const RELEASE_LINE_QUOTED = `> ${RELEASE_LINE}`;
const status = (...args: string[]) =>
  Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', ...args], cwd: root, env: hermeticEnv(), stdout: 'pipe', stderr: 'pipe' });

test('slot files that cannot be read are named by error code, without the local path, and the report still prints', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-slots-'));
  const run = (slotsDir: string) => {
    const proc = Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--json', '--no-gh', '--campaign-dir', FULL], cwd: root, env: hermeticEnv({ BLACKHOLE_SLOTS_DIR: slotsDir }), stdout: 'pipe', stderr: 'pipe' });
    return (JSON.parse(proc.stdout.toString()) as { run: { parallel: { slots: unknown[]; slots_error: string | null } } }).run.parallel;
  };
  try {
    fs.writeFileSync(path.join(dir, 'file'), '');
    const { slots, slots_error } = run(path.join(dir, 'file'));
    expect(slots).toEqual([]);
    expect(slots_error).toMatch(/^E[A-Z]+$/);
    expect(run(path.join(dir, 'none'))).toMatchObject({ slots: [], slots_error: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('status --summary (the launch summary)', () => {
  const summary = (...args: string[]) => status('--summary', '--no-gh', ...args);
  // A temp HOME whose installed_plugins.json carries one blackhole row at `version`.
  const homeWithRow = (version: string): Record<string, string> => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-home-'));
    tempDirs.push(home);
    fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'blackhole@blackhole-marketplace': [{ scope: 'user', version }] } }),
    );
    return { HOME: home };
  };
  const summaryWithEnv = (env: Record<string, string>, ...args: string[]) =>
    Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--summary', '--no-gh', ...args], cwd: root, env: hermeticEnv(env), stdout: 'pipe', stderr: 'pipe' });

  test('an answered owner hold moves an open PR to held in the launch summary and in the report', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-owner-hold-'));
    tempDirs.push(dir);
    fs.cpSync(FULL, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '5': { status: 'ready', pr: 50 }, '8': { status: 'ready' } } }));
    fs.writeFileSync(
      path.join(dir, 'owner-decisions.json'),
      JSON.stringify({ decisions: [{ id: 'PD-1', date: '2026-12-22', text: 'hold #50', answer: 'hold', refs: [50] }] }),
    );
    const rows = JSON.parse(summary('--campaign-dir', dir, '--json').stdout.toString()).rows as Array<{ key: string; value: string }>;
    const report = JSON.parse(status('--json', '--no-gh', '--campaign-dir', dir).stdout.toString()) as { config_rows: Array<{ key: string; value: string }> };
    const values = [rows.find((r) => r.key === 'roadmap')?.value, report.config_rows.find((r) => r.key === 'Roadmap')?.value];
    for (const value of values) {
      expect(value).toContain('#8 unscored · held: #5 owner');
      expect(value).not.toContain('#5 router');
    }
  });

  test('a campaign outside a git repository says why no version bump is proposed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-no-git-'));
    tempDirs.push(dir);
    const campaignDir = path.join(dir, '.blackhole');
    fs.cpSync(FULL, campaignDir, { recursive: true });
    const { warnings } = JSON.parse(summaryWithEnv({ LC_ALL: 'C' }, '--campaign-dir', campaignDir, '--json').stdout.toString()) as { warnings: string[] };
    expect(warnings.find((w) => w.startsWith('Release contract: no version bump is proposed (fatal: '))).toMatch(/not a git repository/);
  });

  test('subprocess helpers isolate ambient host, usage, peer, and plugin env vars', () => {
    const ambient: Record<string, string> = {
      ANTIGRAVITY: '1',
      ANTIGRAVITY_CLI: '1',
      ANTIGRAVITY_AGENT: '1',
      ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
      ANTIGRAVITY_LS_VERSION: '1.0.0',
      ANTIGRAVITY_TRAJECTORY_ID: 'traj-1',
      ANTIGRAVITY_AGENTAPI_EXE: '/nonexistent/agy',
      AGY_BIN: '/nonexistent/agy',
      AGY_ACP_FORCE_FILE_STORAGE: '1',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_PROJECTS_SESSION: '1',
      CLAUDE_CODE_REMOTE: 'true',
      CLAUDE_CONFIG_DIR: '/nonexistent/claude',
      CLAUDE_CODE_SESSION_ID: 'session-1',
      CLAUDE_PID: '999999',
      CLAUDE_AGENT_SDK_VERSION: '0.3.0',
      CURSOR_AGENT: '1',
      CURSOR_TRACE_ID: 'trace',
      GROKBOT: '1',
      GROKBOT_AGENT: '1',
      UNHARNESSED_KERNEL_OWNER_PID: '1',
      UNHARNESSED_CODING_AGENT_DIR: '/nonexistent/unharnessed',
      UNHARNESSED_BIN: '/nonexistent/unharnessed',
    };
    const prev = stripHostEnv(process.env);
    const checkIsolated = (proc: ReturnType<typeof summary>) => {
      expect(proc.exitCode).toBe(0);
      const parsed = JSON.parse(proc.stdout.toString()) as { rows: Array<{ key: string; value: string }> };
      const budget = parsed.rows.find((r) => r.key === 'budget')?.value ?? '';
      expect(budget).toContain('host unknown');
    };
    try {
      process.env.ANTIGRAVITY = '1';
      process.env.ANTIGRAVITY_AGENT = '1';
      process.env.AGY_BIN = '/nonexistent/agy';
      checkIsolated(summary('--campaign-dir', FULL, '--json'));

      Object.assign(process.env, ambient);
      checkIsolated(summary('--campaign-dir', FULL, '--json'));
      checkIsolated(summaryWithEnv(homeWithRow('999.0.0'), '--campaign-dir', FULL, '--json'));
      checkIsolated(status('--summary', '--no-gh', '--campaign-dir', FULL, '--json'));
    } finally {
      restoreHostEnv(process.env, prev);
    }
  });

  test('the fixture campaign is outside any clone for peer detection: Peers shows the configured role', () => {
    const peers = JSON.parse(summary('--campaign-dir', FULL, '--json').stdout.toString()).rows.find((r: { key: string }) => r.key === 'peers');
    expect(peers.value).toBe('solo');
  });

  test('a live peer record in a temp clone turns the Peers row into the gate question', () => {
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-peer-'));
    tempDirs.push(clone);
    expect(childProcess.spawnSync('git', ['-C', clone, 'init', '-q']).status).toBe(0);
    const dir = path.join(clone, '.blackhole');
    fs.cpSync(FULL, dir, { recursive: true });
    const registry = path.join(clone, '.git', 'blackhole', 'campaigns');
    fs.mkdirSync(registry, { recursive: true });
    const session = 'a1b2c3d4-0000-4000-8000-000000000001';
    const now = new Date().toISOString();
    fs.writeFileSync(
      path.join(registry, `${session}.json`),
      JSON.stringify({ version: 1, session, worktree: '/elsewhere/wt-peer', host: 'otherbox', host_session: null, role: 'solo', manager_session: null, turn: 42, started_at: now, heartbeat_at: now, claims: [7] }),
    );
    const out = JSON.parse(summary('--campaign-dir', dir, '--json').stdout.toString());
    expect(out.rows.find((r: { key: string }) => r.key === 'peers').value).toBe('1 live peer in this clone: wt-peer (turn 42, heartbeat 0m ago)');
    const question = out.cards.flatMap((c: { questions: Array<{ row: string; options: Array<{ label: string }> }> }) => c.questions).find((q: { row: string }) => q.row === 'peers');
    expect(question.options.map((o: { label: string }) => o.label)).toEqual(['Stop', 'Take over after drain']);
  });

  test('two accounts in usage-history.jsonl within the peer lease, no lane: Peers carries the second-account note', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-accounts-'));
    tempDirs.push(dir);
    fs.cpSync(FULL, dir, { recursive: true });
    const now = 1_900_000_000;
    const reading = (observed_at: number, resets_at: number) => JSON.stringify({ observed_at, used_percentage: 10, resets_at });
    fs.writeFileSync(path.join(dir, 'usage-history.jsonl'), `${reading(now - 600, now + 86_400)}\n${reading(now - 60, now + 300_000)}\n`);
    const peersAt = (at: number) => JSON.parse(summary('--campaign-dir', dir, '--now', String(at), '--json').stdout.toString()).rows.find((r: { key: string }) => r.key === 'peers').value;
    expect(peersAt(now)).toBe('solo; 2 accounts read usage with no lane set: set catchup.lane per account');
    expect(peersAt(now + 41 * 60)).toBe('solo');
  });

  test('parses --summary with --usage, --now and --json', () => {
    const parsed = parseStatusArgs(['--summary', '--usage', '{"five_hour":{}}', '--now', '1700000000', '--json']);
    expect(parsed).toMatchObject({ mode: 'summary', usage: '{"five_hour":{}}', now: 1700000000, summaryJson: true });
  });

  test('--unattended is per invocation and goes only with --summary', () => {
    expect(parseStatusArgs(['--summary', '--json', '--unattended'])).toMatchObject({ mode: 'summary', unattended: true });
    expect(parseStatusArgs(['--summary', '--json'])).toMatchObject({ unattended: false });
    expect(() => parseStatusArgs(['--json', '--unattended'])).toThrow('--unattended requires --summary');
  });

  test('run-mode launch flags parse only with --unattended and validate per flag', () => {
    const parsed = parseStatusArgs(['--summary', '--unattended', '--merge-mode', 'leave-open', '--scope-milestone', 'v3', '--scope-labels', 'a, b', '--parallel-max', '4', '--stop-workers-at', '60', '--usage-budget', 'on', '--kaizen', 'off', '--staging', 'on']);
    expect(parsed.launchFlags).toEqual({ mergeMode: 'leave-open', scopeMilestone: 'v3', scopeLabels: ['a', 'b'], parallelMax: 4, stopWorkersAt: 60, usageBudget: true, kaizen: false, staging: true });
    expect(parsed.catchup).toBeNull();
    expect(parseStatusArgs(['--summary', '--unattended']).launchFlags).toEqual({});
    expect(parseStatusArgs(['--summary']).launchFlags).toBeNull();
    expect(parseStatusArgs(['--summary', '--mode', 'catchup', '--unattended']).launchFlags).toBeNull();
    expect(() => parseStatusArgs(['--summary', '--merge-mode', 'immediate'])).toThrow(/--unattended/);
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--merge-mode', 'immediate'])).toThrow(/--merge-mode/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--merge-mode', 'yolo'])).toThrow(/--merge-mode/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--parallel-max', '0'])).toThrow(/--parallel-max/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--stop-workers-at', '5'])).toThrow(/--stop-workers-at/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--kaizen', 'maybe'])).toThrow(/--kaizen/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--usage-budget'])).toThrow(/--usage-budget/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--scope-milestone', ''])).toThrow(/--scope-milestone requires a name/);
    expect(() => parseStatusArgs(['--summary', '--unattended', '--scope-labels', 'bug', '--scope-labels', 'ui'])).toThrow(/--scope-labels given more than once/);
  });

  test.each([
    [['--merge-mode=leave-open'], '"--merge-mode=leave-open"'],
    [['--mergemode', 'leave-open'], '"--mergemode", "leave-open"'],
    [['--scope-labels', 'bug,', 'ui'], '"ui"'],
    [['--mode=catchup'], '"--mode=catchup"'],
  ])('--summary refuses %j, naming what it does not know', (args, named) => {
    expect(() => parseStatusArgs(['--summary', '--unattended', ...args])).toThrow(`Unknown argument ${named}`);
    expect(() => parseStatusArgs(['--summary', ...args.slice(-1)])).toThrow('Unknown argument');
  });

  test('--summary combined with --html or --data throws', () => {
    expect(() => parseStatusArgs(['--summary', '--html'])).toThrow(/--summary/);
    expect(() => parseStatusArgs(['--summary', '--data', 'd'])).toThrow(/--summary/);
  });

  test('--usage or --now without --summary throws', () => {
    expect(() => parseStatusArgs(['--usage', '{}'])).toThrow(/--summary/);
    expect(() => parseStatusArgs(['--now', '1'])).toThrow(/--summary/);
  });

  test('prints the 14-row table for the fixture campaign', () => {
    const proc = summary('--campaign-dir', FULL, '--now', '1763026200');
    expect(proc.exitCode).toBe(0);
    const out = proc.stdout.toString();
    expect(out).toContain('## Launch summary');
    for (const label of ['Scope', 'Order', 'Roadmap', 'Merge', 'Pacing', 'Budget', 'Status page', 'Kaizen and staging', 'Autonomy', 'Resource policy', 'Wave scheduling', 'Peers', 'Decisions', 'Other config']) expect(out).toContain(`| ${label} |`);
    expect(out).toContain('stops 5h 85/90%, weekly 92/95%');
  });

  test('--json returns the rows and the question cards', () => {
    const proc = summary('--campaign-dir', FULL, '--json');
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString());
    expect(parsed.rows.map((r: { key: string }) => r.key)).toEqual([
      'scope', 'order', 'roadmap', 'merge', 'pacing', 'budget', 'status_page', 'kaizen_staging',
      'autonomy', 'resource_policy', 'wave_scheduling', 'peers', 'decisions', 'other_config',
    ]);
    expect(Array.isArray(parsed.cards)).toBe(true);
  });

  // `hermeticEnv` sets the git ceiling at the repo root, so the fixture campaign (inside it) has no readable git
  // history: the Release contract row is omitted and the summary still prints. A campaign inside its own git
  // repo gets the row.
  test('--json omits the Release contract row when git cannot be read, and the summary still succeeds', () => {
    const proc = summary('--campaign-dir', FULL, '--json');
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString());
    expect(parsed.rows.some((r: { key: string }) => r.key === 'release_contract')).toBe(false);
    expect(parsed.cards.flatMap((c: { questions: { row: string }[] }) => c.questions.map((q) => q.row))).not.toContain('release_contract');
  });

  test('--json carries the Release contract row, and its question, for an undeclared contract in a git repo', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-summary-git-'));
    tempDirs.push(repo);
    const dir = path.join(repo, '.blackhole');
    fs.cpSync(FULL, dir, { recursive: true });
    for (const args of [['init', '-q'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'feat: a\n\nRelease: immediate']]) {
      expect(Bun.spawnSync({ cmd: ['git', ...args], cwd: repo }).exitCode).toBe(0);
    }
    const proc = summary('--campaign-dir', dir, '--json');
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString());
    expect(parsed.rows.map((r: { key: string }) => r.key)).toEqual([
      'scope', 'order', 'roadmap', 'merge', 'pacing', 'budget', 'status_page', 'kaizen_staging', 'release_contract',
      'autonomy', 'resource_policy', 'wave_scheduling', 'peers', 'decisions', 'other_config',
    ]);
    const release = parsed.rows.find((r: { key: string }) => r.key === 'release_contract');
    expect(release.value).toContain('undeclared');
    expect(release.value).toContain('Release');
    expect(parsed.cards.flatMap((c: { questions: { row: string }[] }) => c.questions.map((q) => q.row))).toContain('release_contract');
  });

  test('a newer installed plugin version adds exactly one warning line, in text and in --json', () => {
    const env = homeWithRow('999.0.0');
    const text = summaryWithEnv(env, '--campaign-dir', FULL, '--now', '1763026200').stdout.toString();
    const quoted = text.split('\n').filter((l) => l.startsWith('> ') && !l.startsWith(RELEASE_LINE_QUOTED));
    expect(quoted).toHaveLength(1);
    expect(quoted[0]).toContain('999.0.0');
    const json = JSON.parse(summaryWithEnv(env, '--campaign-dir', FULL, '--json').stdout.toString());
    expect(json.warnings.filter((w: string) => !w.startsWith(RELEASE_LINE))).toHaveLength(1);
  });

  test('a non-empty CLAUDE_CONFIG_DIR is where the installed version is read', () => {
    const { HOME } = homeWithRow('999.0.0');
    const other = { HOME: homeWithRow('0.0.1').HOME, CLAUDE_CONFIG_DIR: path.join(HOME, '.claude') };
    expect(summaryWithEnv(other, '--campaign-dir', FULL, '--json').stdout.toString()).toContain('999.0.0');
  });

  test('no newer installed version: warnings is empty and no blockquote line prints', () => {
    const env = homeWithRow('0.0.1');
    expect(summaryWithEnv(env, '--campaign-dir', FULL, '--now', '1763026200').stdout.toString().split('\n').some((l) => l.startsWith('> ') && !l.startsWith(RELEASE_LINE_QUOTED))).toBe(false);
    expect(JSON.parse(summaryWithEnv(env, '--campaign-dir', FULL, '--json').stdout.toString()).warnings.filter((w: string) => !w.startsWith(RELEASE_LINE))).toEqual([]);
  });

  test('the launch summary carries one Release contract line, in text and in --json', () => {
    const env = homeWithRow('0.0.1');
    const json = JSON.parse(summaryWithEnv(env, '--campaign-dir', FULL, '--json').stdout.toString());
    expect(json.warnings.filter((w: string) => w.startsWith('Release contract: undeclared'))).toHaveLength(1);
    const text = summaryWithEnv(env, '--campaign-dir', FULL, '--now', '1763026200').stdout.toString();
    expect(text.split('\n').filter((l) => l.startsWith(`${RELEASE_LINE_QUOTED} undeclared`))).toHaveLength(1);
  });

  test('--mode catchup parses the catchup flags; inline --usage and stray catchup flags are rejected', () => {
    const parsed = parseStatusArgs(['--summary', '--mode', 'catchup', '--floor', '80', '--lane', 'b', '--no-spawn-at', '70', '--parallel-max', '3']);
    expect(parsed.catchup).toMatchObject({ floorPct: 80, lane: 'b', noSpawnAt: 70, stopWorkersAt: null, usageFile: null, parallelMax: 3 });
    expect(parseStatusArgs(['--summary', '--mode', 'catchup', '--weekly-target', '100', '--five-hour-target', '95']).catchup).toMatchObject({ weeklyTarget: 100, fiveHourTarget: 95, floorPct: null, parallelMax: null });
    expect(parseStatusArgs(['--summary', '--mode', 'catchup']).catchup).toMatchObject({ weeklyTarget: null, fiveHourTarget: null, parallelMax: null });
    expect(parseStatusArgs(['--summary']).catchup).toBeNull();
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--usage', '{}'])).toThrow(/--usage-file/);
    expect(() => parseStatusArgs(['--summary', '--floor', '80'])).toThrow(/--mode catchup/);
    expect(() => parseStatusArgs(['--summary', '--parallel-max', '3'])).toThrow(/--mode catchup/);
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--parallel-max', '0'])).toThrow(/--parallel-max/);
    expect(() => parseStatusArgs(['--summary', '--mode', 'catchup', '--floor', '101'])).toThrow(/--floor/);
    expect(() => parseStatusArgs(['--summary', '--mode', 'other'])).toThrow(/--mode/);
  });

  test('--mode catchup --usage-file prints 14 rows and the pacing object; a run prints 14 too', () => {
    const NOW_FRI = '1794562200';
    const file = path.join(FULL, 'usage.catchup.json');
    const catchup = summary('--campaign-dir', FULL, '--mode', 'catchup', '--usage-file', file, '--now', NOW_FRI, '--json');
    expect(catchup.exitCode).toBe(0);
    const parsed = JSON.parse(catchup.stdout.toString());
    expect(parsed.rows.map((r: { key: string }) => r.key)).toEqual([
      'scope', 'order', 'roadmap', 'merge', 'pacing', 'budget', 'status_page', 'kaizen_staging',
      'autonomy', 'resource_policy', 'wave_scheduling', 'peers', 'decisions', 'other_config',
    ]);
    expect(parsed.pacing).toMatchObject({ status: 'ok', floor_pct: 51.43, elapsed_h: 96, target_pct: 90, shortfall_pct: 21.43 });
    expect(JSON.parse(summary('--campaign-dir', FULL, '--now', NOW_FRI, '--json').stdout.toString()).rows).toHaveLength(14);
    const adjusted = JSON.parse(summary('--campaign-dir', FULL, '--mode', 'catchup', '--usage-file', file, '--floor', '80', '--now', NOW_FRI, '--json').stdout.toString());
    expect(adjusted.pacing).toMatchObject({ floor_pct: 80, shortfall_pct: 50 });
    const target = JSON.parse(summary('--campaign-dir', FULL, '--mode', 'catchup', '--usage-file', file, '--weekly-target', '100', '--now', NOW_FRI, '--json').stdout.toString());
    expect(target.pacing).toMatchObject({ floor_pct: 57.14, target_pct: 100 });
    expect(target.rows.find((r: { key: string }) => r.key === 'pacing').value).toContain('override: --weekly-target');
    const again = JSON.parse(summary('--campaign-dir', FULL, '--mode', 'catchup', '--usage-file', file, '--now', NOW_FRI, '--json').stdout.toString());
    expect(again.pacing).toMatchObject({ floor_pct: 51.43, target_pct: 90 });
    expect(again.rows.find((r: { key: string }) => r.key === 'pacing').value).toContain('override: none');
  });

  test('catchup exits 2 on inline --usage, a stray --floor, a bad override and a missing usage file', () => {
    expect(summary('--campaign-dir', FULL, '--mode', 'catchup', '--usage', '{}').exitCode).toBe(2);
    expect(summary('--campaign-dir', FULL, '--floor', '80').exitCode).toBe(2);
    expect(summary('--campaign-dir', FULL, '--mode', 'catchup', '--no-spawn-at', '90', '--stop-workers-at', '80').exitCode).toBe(2);
    expect(summary('--campaign-dir', FULL, '--mode', 'catchup', '--usage-file', '/nonexistent/usage.json').exitCode).toBe(2);
  });

  test('a malformed --usage exits 2', () => {
    const proc = summary('--campaign-dir', FULL, '--usage', '{not json');
    expect(proc.exitCode).toBe(2);
    expect(proc.stderr.toString()).toContain('--usage');
  });

  // A copy of the fixture campaign with `config` merged over its config and the extra state files written.
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tempCampaign = (config: Record<string, unknown>, files: Record<string, unknown> = {}): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-summary-'));
    tempDirs.push(dir);
    fs.cpSync(FULL, dir, { recursive: true });
    const base = JSON.parse(fs.readFileSync(path.join(FULL, 'config.json'), 'utf-8'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ...base, ...config }));
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(body));
    return dir;
  };
  const summaryJson = (dir: string, ...args: string[]) => {
    const proc = summary('--campaign-dir', dir, '--json', ...args);
    expect(proc.exitCode).toBe(0);
    return JSON.parse(proc.stdout.toString()) as { rows: Array<{ key: string; value: string; consequence: string }>; cards: unknown[] };
  };
  const row = (out: ReturnType<typeof summaryJson>, key: string) => out.rows.find((r) => r.key === key) as { value: string; consequence: string };

  test('--mode catchup autoscales Budget past config.parallel_max and supports per-invocation --parallel-max cap without touching config.json', () => {
    const dir = tempCampaign({ parallel_max: 2 });
    const nowS = 1794562200; // Fri 13 Nov 2026 09:30 UTC (96h elapsed of 168h -> weekly line 51.43%)
    const usageFile = path.join(dir, 'usage-autoscale.json');
    fs.writeFileSync(usageFile, JSON.stringify({
      plan: 'max',
      windows: [
        { name: 'five_hour', used_pct: 10, resets_at: nowS + 3600 }, // 240/300 min -> line 64%, gap 54 -> 7 workers
        { name: 'seven_day', used_pct: 30, resets_at: nowS + 72 * 3600 }, // gap 21.43 -> 142 workers
      ],
    }));
    const configBefore = fs.readFileSync(path.join(dir, 'config.json'));
    const auto = summaryJson(dir, '--mode', 'catchup', '--usage-file', usageFile, '--now', String(nowS));
    expect(row(auto, 'budget').value).toContain('autoscaled: 7 workers now (smaller gap under lines; resource & gh gates cap)');
    expect(row(auto, 'budget').consequence).toContain('7 workers start now (autoscaled from pace lines');
    expect(row(auto, 'pacing').value).toContain('override: none');

    const capped = summaryJson(dir, '--mode', 'catchup', '--usage-file', usageFile, '--now', String(nowS), '--parallel-max', '3');
    expect(row(capped, 'budget').value).toContain('autoscaled: 3 workers now (capped at 3 by --parallel-max)');
    expect(row(capped, 'budget').consequence).toContain('3 workers start now (autoscaled, capped at 3');
    expect(row(capped, 'pacing').value).toContain('override: --parallel-max');
    expect(fs.readFileSync(path.join(dir, 'config.json')).equals(configBefore)).toBe(true);
  });

  test('--mode catchup --floor pins the floor so the Budget row reports STOP-CAMPAIGN, matching usage-budget.ts --pinned-floor (#3814)', () => {
    const dir = tempCampaign({ catchup: { weekly_target_pct: 90 } });
    const nowS = 1_800_000_000;
    const usageFile = path.join(dir, 'usage-pinned-floor.json');
    fs.writeFileSync(usageFile, JSON.stringify({
      plan: 'max',
      read_at: nowS,
      windows: [{ name: 'seven_day', used_pct: 40, resets_at: nowS + 100 * 3600 }],
    }));

    const pinned = summaryJson(dir, '--mode', 'catchup', '--floor', '40', '--usage-file', usageFile, '--now', String(nowS));
    expect(row(pinned, 'budget').value).toStartWith('STOP-CAMPAIGN ·');
    expect(row(pinned, 'budget').value).not.toContain('PACE-WAIT');
    expect(row(pinned, 'budget').consequence).toContain('drains and stops');

    const gate = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/usage-budget.ts', '--floor', '40', '--pinned-floor', '--config', path.join(dir, 'config.json'), '--usage-file', usageFile, '--now', String(nowS)],
      cwd: root,
      env: hermeticEnv(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(gate.exitCode).toBe(0);
    expect(JSON.parse(gate.stdout.toString()).verdict).toBe('STOP-CAMPAIGN');

    const rising = summaryJson(dir, '--mode', 'catchup', '--usage-file', usageFile, '--now', String(nowS));
    expect(row(rising, 'budget').value).toStartWith('PACE-WAIT ·');
  });

  test('--mode catchup --floor says in both rows that the campaign stops at the pinned line', () => {
    const dir = tempCampaign({ catchup: { weekly_target_pct: 90 } });
    const nowS = 1_800_000_000;
    const usageFile = path.join(dir, 'usage-pinned-rows.json');
    const consequences = (used_pct: number) => {
      fs.writeFileSync(usageFile, JSON.stringify({ plan: 'max', read_at: nowS, windows: [{ name: 'seven_day', used_pct, resets_at: nowS + 100 * 3600 }] }));
      const summary = summaryJson(dir, '--mode', 'catchup', '--floor', '40', '--usage-file', usageFile, '--now', String(nowS));
      return { pacing: row(summary, 'pacing').consequence, budget: row(summary, 'budget').consequence };
    };
    for (const used of [40, 39.5]) expect(consequences(used).pacing).toStartWith('The catchup stops at the pinned 40% line');
    expect(consequences(40).budget).toContain('weekly usage is at or past 40%');
    expect(consequences(39.5).budget).toContain('no worker fits under the pinned 40% line');
  });

  const NOW_S = '1763026200';
  const runContext = (host: string, questions: string) => ({ context: { host: { value: host } }, route: { question_channel: questions } });

  test('--unattended: print-only, no question card; default parking keeps the gate interactive', () => {
    const awake = summaryJson(tempCampaign({}));
    expect(awake.cards.length).toBeGreaterThan(0);
    expect(summaryJson(tempCampaign({ decisions: { mode: 'park' } })).cards.length).toBeGreaterThan(0);
    expect(summaryJson(tempCampaign({}), '--unattended').cards).toEqual([]);
  });

  describe('run --unattended (headless launch)', () => {
    const R002 = 'merge_mode is unset; print-only mode cannot ask for it (R-002)';
    type Effective = { 'merge_mode': string | null; parallel_max: number; 'decisions.mode': string };
    const unattendedJson = (dir: string, ...args: string[]) => {
      const proc = summary('--campaign-dir', dir, '--json', '--unattended', '--now', NOW_S, ...args);
      return { proc, out: proc.exitCode === 0 ? (JSON.parse(proc.stdout.toString()) as { cards: unknown[]; effective_config: Effective; rows: Array<{ key: string; value: string; consequence: string }> }) : null };
    };
    const withoutMergeMode = (dir: string): string => {
      const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));
      delete config.merge_mode;
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
      return dir;
    };

    test('a full config and no flags: no cards, effective_config present, exit 0', () => {
      const { proc, out } = unattendedJson(tempCampaign({}));
      expect(proc.exitCode).toBe(0);
      expect(out?.cards).toEqual([]);
      expect(out?.effective_config).toMatchObject({ merge_mode: 'leave-open', parallel_max: 3, 'decisions.mode': 'park' });
    });

    test('the Decisions row does not claim the gate still asks', () => {
      const { out } = unattendedJson(tempCampaign({}));
      const decisions = (out?.rows as Array<{ key: string; consequence: string }>).find((r) => r.key === 'decisions');
      expect(decisions?.consequence).not.toContain('still asks');
      expect(summaryJson(tempCampaign({})).rows.find((r) => r.key === 'decisions')?.consequence).toContain('still asks');
    });

    test('the text output carries an Effective config block', () => {
      const proc = summary('--campaign-dir', tempCampaign({}), '--unattended', '--now', NOW_S);
      expect(proc.exitCode).toBe(0);
      const text = proc.stdout.toString();
      expect(text).toContain('Effective config');
      expect(text).toContain('merge_mode: leave-open');
    });

    test('merge_mode unset exits 4 with exactly the R-002 line on stderr and nothing on stdout', () => {
      const proc = summary('--campaign-dir', withoutMergeMode(tempCampaign({})), '--json', '--unattended', '--now', NOW_S);
      expect(proc.exitCode).toBe(4);
      expect(proc.stderr.toString().trim()).toBe(R002);
      expect(proc.stdout.toString()).toBe('');
    });

    test('an unknown merge_mode and decisions.mode ask each exit 4 with one line naming the key', () => {
      const unknown = unattendedJson(tempCampaign({ merge_mode: 'yolo' }));
      expect(unknown.proc.exitCode).toBe(4);
      expect(unknown.proc.stderr.toString().trim().split('\n')).toHaveLength(1);
      expect(unknown.proc.stderr.toString()).toContain('merge_mode');
      const ask = unattendedJson(tempCampaign({ decisions: { mode: 'ask' } }));
      expect(ask.proc.exitCode).toBe(4);
      expect(ask.proc.stderr.toString().trim().split('\n')).toHaveLength(1);
      expect(ask.proc.stderr.toString()).toContain('decisions.mode');
    });

    test.each([
      [['--merge-mode', 'immediate'], ['merge_mode leave-open']],
      [['--scope-milestone', 'v2.0'], ['scope_milestone v1.0']],
      [['--scope-labels', 'bug'], ['scope_labels none']],
      [['--merge-mode', 'immediate', '--parallel-max', '2', '--kaizen', 'off'], ['merge_mode leave-open', 'parallel_max 3']],
    ])('%j differs from config.json: exit 4, one line per flag naming its key, nothing printed or written', (flags, keys) => {
      const dir = tempCampaign({ scope_milestone: 'v1.0', scope_labels: [] });
      const before = fs.readFileSync(path.join(dir, 'config.json'));
      const { proc } = unattendedJson(dir, ...flags);
      expect(proc.exitCode).toBe(4);
      expect(proc.stdout.toString()).toBe('');
      const lines = proc.stderr.toString().trim().split('\n');
      expect(lines).toHaveLength(keys.length);
      keys.forEach((key, i) => {
        expect(lines[i]).toStartWith(`${flags[2 * i]} ${flags[2 * i + 1]} refused`);
        expect(lines[i]).toContain(`config.json gives ${key}`);
      });
      expect(fs.readFileSync(path.join(dir, 'config.json')).equals(before)).toBe(true);
    });

    test('flags that match config.json start the run with its config', () => {
      const { proc, out } = unattendedJson(tempCampaign({ scope_milestone: 'v1.0' }), '--merge-mode', 'leave-open', '--scope-milestone', 'v1.0', '--parallel-max', '3');
      expect(proc.exitCode).toBe(0);
      expect(out?.effective_config).toMatchObject({ merge_mode: 'leave-open', parallel_max: 3 });
    });

    test('--merge-mode does not supply the merge_mode a config lacks', () => {
      const { proc } = unattendedJson(withoutMergeMode(tempCampaign({})), '--merge-mode', 'gated-batch');
      expect(proc.exitCode).toBe(4);
      expect(proc.stderr.toString()).toContain('--merge-mode gated-batch refused: config.json gives merge_mode unset');
    });

    test('a differing flag and a missing merge_mode are both named', () => {
      const { proc } = unattendedJson(withoutMergeMode(tempCampaign({})), '--parallel-max', '5');
      expect(proc.exitCode).toBe(4);
      expect(proc.stderr.toString().trim().split('\n')).toEqual([expect.stringContaining('--parallel-max 5 refused'), R002]);
    });

    test('a campaign without config.json exits 4 with one stderr line and nothing on stdout', () => {
      const dir = tempCampaign({});
      fs.rmSync(path.join(dir, 'config.json'));
      const { proc } = unattendedJson(dir, '--merge-mode', 'leave-open');
      expect(proc.exitCode).toBe(4);
      expect(proc.stdout.toString()).toBe('');
      expect(proc.stderr.toString().trim()).toMatch(/^Campaign not configured yet: no config\.json in .*$/);
      expect(summary('--campaign-dir', dir, '--now', NOW_S).exitCode).toBe(0);
    });

    test('a launch flag written as one word with its value exits 2', () => {
      const { proc } = unattendedJson(tempCampaign({ merge_mode: 'immediate' }), '--merge-mode=leave-open');
      expect(proc.exitCode).toBe(2);
      expect(proc.stderr.toString()).toContain('Unknown argument "--merge-mode=leave-open"');
    });

    test('a run-mode flag without --unattended exits 2', () => {
      const proc = summary('--campaign-dir', tempCampaign({}), '--merge-mode', 'immediate');
      expect(proc.exitCode).toBe(2);
    });

    test('an invalid flag value exits 2', () => {
      expect(unattendedJson(tempCampaign({}), '--merge-mode', 'yolo').proc.exitCode).toBe(2);
      expect(unattendedJson(tempCampaign({}), '--stop-workers-at', '3').proc.exitCode).toBe(2);
    });

    test('catchup is unchanged: an unset merge_mode still exits 0 and carries no effective_config', () => {
      const proc = summary('--campaign-dir', withoutMergeMode(tempCampaign({})), '--json', '--mode', 'catchup', '--unattended', '--now', NOW_S);
      expect(proc.exitCode).toBe(0);
      expect(JSON.parse(proc.stdout.toString())).not.toHaveProperty('effective_config');
    });
  });

  test('a retired sleep_mode block no longer makes the gate print-only: without --unattended it asks', () => {
    const legacy = tempCampaign({ sleep_mode: { enabled: true, since: '2026-11-17T02:00:00.000Z' } });
    const out = summaryJson(legacy);
    expect(out.cards.length).toBeGreaterThan(0);
    expect(row(out, 'decisions').value).toContain('retired sleep_mode ignored');
  });

  test('a run context with no question channel: no question card', () => {
    expect(summaryJson(tempCampaign({}, { 'run-context.json': runContext('claude', 'none') })).cards).toEqual([]);
    expect(summaryJson(tempCampaign({}, { 'run-context.json': runContext('claude', 'ask-user-question') })).cards.length).toBeGreaterThan(0);
  });

  test('the CI wait of --json and of the dashboard comes from agent-wait.json, and a missing or broken file is no reading', () => {
    const run = (dir: string, ...flags: string[]) => {
      const proc = Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--no-gh', '--campaign-dir', dir, ...flags], cwd: root, env: hermeticEnv() });
      expect(proc.exitCode).toBe(0);
      return { out: proc.stdout.toString(), err: proc.stderr.toString() };
    };
    const reading = { issue: 1, pr: 2, merged_at: new Date().toISOString(), source: 'github-actions-runs', heads: 1, agent_wait_ms: 120_000, reason: null };
    const recorded = tempCampaign({}, { 'agent-wait.json': { schema_version: 1, readings: [reading] } });
    expect(JSON.parse(run(recorded, '--json').out).agent_wait).toEqual({ median_ms: 120_000, pull_requests: 1, without_reading: 0 });
    expect(run(recorded).out).toContain('**CI wait (7 days):** median 2 min over 1 merged pull request');

    const missing = run(tempCampaign({}), '--json');
    expect(JSON.parse(missing.out).issues_per_pr).toMatchObject({ week: null, not_read: 'merged pull requests not read' });
    expect(run(recorded).out).toContain('**Issues per merged pull request (7 days):** not read (merged pull requests not read)');
    expect(JSON.parse(missing.out).agent_wait).toBeNull();
    expect(missing.err).not.toContain('CI wait not read');
    for (const readings of [undefined, [null], [{ ...reading, agent_wait_ms: undefined }]]) {
      const broken = run(tempCampaign({}, { 'agent-wait.json': { schema_version: 1, readings } }));
      expect(broken.out).toContain('**CI wait (7 days):** no reading\n');
      expect(broken.err).toContain('status: CI wait not read');
    }
  });

  test('--data reads a recorded worker-context.json into the overview, and omits worker columns without one', () => {
    const overviewOf = (dir: string) => {
      const out = path.join(dir, 'data-out');
      const proc = Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--no-gh', '--campaign-dir', dir, '--data', out], cwd: root, env: hermeticEnv() });
      expect(proc.exitCode).toBe(0);
      return JSON.parse(fs.readFileSync(path.join(out, 'overview.json'), 'utf-8'))[0] as Record<string, unknown>;
    };
    const none = overviewOf(tempCampaign({}));
    expect(Object.keys(none).filter((k) => k.startsWith('worker_'))).toEqual([]);
    const record = { recorded_at: '2026-11-11T11:30:00.000Z', workers: 9, unattributed: 1, median_first_turn_tokens: 110_228, roles: {}, merged_prs: 2, spawns_per_merged_pr: 3.5, respawns: { total: 4, warm: 1, cold: 3 } };
    expect(overviewOf(tempCampaign({}, { 'worker-context.json': record }))).toMatchObject({ worker_median_first_turn_tokens: 110_228, worker_respawns_cold: 3 });
  });

  test('--db-batch prints writes.json whose file_path entries all exist, with an if_version only for a doc in --versions', () => {
    const dir = tempCampaign({});
    const out = path.join(dir, 'batch-out');
    const versions = path.join(dir, 'versions');
    fs.mkdirSync(path.join(versions, 'data/team/status-rows'), { recursive: true });
    fs.writeFileSync(path.join(versions, 'data/team/status-rows/overview.json'), JSON.stringify({ version: 3, data: {} }));
    const proc = Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--no-gh', '--campaign-dir', dir, '--db-batch', out, '--versions', versions], cwd: root, env: hermeticEnv() });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString().trim()).toBe(path.join(out, 'writes.json'));
    const writes = JSON.parse(fs.readFileSync(path.join(out, 'writes.json'), 'utf8')) as { collection: string; doc_id: string; file_path: string; if_version?: number }[];
    expect(writes.length).toBeLessThanOrEqual(50);
    for (const w of writes) expect(fs.existsSync(w.file_path)).toBe(true);
    expect(writes.find((w) => w.doc_id === 'overview' && w.collection === 'data/team/status-rows')?.if_version).toBe(3);
    expect(writes.filter((w) => w.if_version !== undefined)).toHaveLength(1);
  });

  test('--db-batch exits 1 with a status: line on stderr when the versions listing is malformed', () => {
    const dir = tempCampaign({});
    const versions = path.join(dir, 'versions');
    fs.mkdirSync(path.join(versions, 'data/team/status-rows'), { recursive: true });
    fs.writeFileSync(path.join(versions, 'data/team/status-rows/overview.json'), '{ not json');
    const proc = Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', '--no-gh', '--campaign-dir', dir, '--db-batch', path.join(dir, 'batch-out'), '--versions', versions], cwd: root, env: hermeticEnv(), stdout: 'pipe', stderr: 'pipe' });
    expect(proc.exitCode).toBe(1);
    expect(proc.stderr.toString()).toMatch(/^status: /m);
    expect(proc.stdout.toString()).toBe('');
  });

  test('a valid --usage changes the Budget row', () => {
    const dir = tempCampaign({ usage_budget: { enabled: true } }, { 'run-context.json': runContext('cursor', 'ask-user-question') });
    const before = row(summaryJson(dir, '--now', NOW_S), 'budget');
    expect(before.value).toContain('not probed');
    const usage = JSON.stringify({ five_hour: { used_percentage: 30, resets_at: 1763026200 + 3600 }, seven_day: { used_percentage: 40, resets_at: 1763026200 + 72 * 3600 } });
    const after = row(summaryJson(dir, '--now', NOW_S, '--usage', usage), 'budget');
    expect(after.value).toContain('5h 30%');
    expect(after.value).toContain('weekly 40%');
    expect(after.value).not.toContain('not probed');
  });

  test('--usage honours usage_budget.windows, and the summary and usage-budget.ts agree', () => {
    const config = { usage_budget: { enabled: true, windows: ['seven_day'] } };
    const dir = tempCampaign(config);
    const usage = JSON.stringify({ five_hour: { used_percentage: 88, resets_at: 1763026200 + 3600 }, seven_day: { used_percentage: 20, resets_at: 1763026200 + 72 * 3600 } });
    const budget = row(summaryJson(dir, '--now', NOW_S, '--usage', usage), 'budget');
    expect(budget.value).toStartWith('GO · weekly 20%');
    expect(budget.value).not.toContain('NO-SPAWN');
    const gate = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/usage-budget.ts', '--parallel-max', '3', '--config', path.join(dir, 'config.json'), '--now', NOW_S, '--usage', usage],
      cwd: root,
      env: hermeticEnv(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(gate.exitCode).toBe(0);
    expect(JSON.parse(gate.stdout.toString()).verdict).toBe('GO');
  });

  test('an invalid usage_budget.windows with --usage shows unavailable, not a crash', () => {
    const usage = JSON.stringify({ seven_day: { used_percentage: 20, resets_at: 1763026200 + 72 * 3600 } });
    const budget = row(summaryJson(tempCampaign({ usage_budget: { enabled: true, windows: ['hourly'] } }), '--now', NOW_S, '--usage', usage), 'budget');
    expect(budget.value).toContain('unavailable');
  });

  test('a page built on an older template offers refresh template', () => {
    const dir = tempCampaign({}, {
      'run-context.json': runContext('claude', 'ask-user-question'),
      'status-artifact.json': { url: 'https://claude.ai/code/artifact/abc', kind: 'data', template_version: 1 },
    });
    expect(row(summaryJson(dir), 'status_page').value).toContain('refresh template to v');
  });

  test('corrupt run-context.json keeps --summary --json valid JSON and surfaces a warning', () => {
    const dir = tempCampaign({});
    fs.writeFileSync(path.join(dir, 'run-context.json'), '{not valid json');
    const proc = summary('--campaign-dir', dir, '--json');
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString()) as { rows: Array<{ key: string; value: string }>; warnings: string[]; cards: unknown[] };
    expect(parsed.warnings.some((w) => w.includes('run-context.json'))).toBe(true);
    expect(proc.stderr.toString()).toContain('run-context.json');
  });

  test('corrupt status-artifact.json renders unreadable in --summary --json instead of never published', () => {
    const dir = tempCampaign({}, { 'run-context.json': runContext('claude', 'ask-user-question') });
    fs.writeFileSync(path.join(dir, 'status-artifact.json'), '{not valid json');
    const out = summaryJson(dir);
    const statusPage = row(out, 'status_page');
    expect(statusPage.value).toContain('unreadable');
    expect(statusPage.value).not.toBe('never published');
  });

  test('valid JSON status-artifact.json without a string url renders never published in --summary --json', () => {
    const dir = tempCampaign({}, {
      'run-context.json': runContext('claude', 'ask-user-question'),
      'status-artifact.json': { url: 123 },
    });
    expect(row(summaryJson(dir), 'status_page').value).toBe('never published');
  });

  test('collectStatusReport counts the issues the merged pull requests of the last days close', async () => {
    const merged = (n: number, body: string) => prRow(n, { state: 'MERGED', mergedAt: '2026-11-12T08:00:00Z', body });
    const forge = fakeForge({ issues: [], prs: { open: [], all: [merged(1, 'Closes #7, closes #8'), merged(2, 'Part of #7'), merged(3, 'Closes #9')] } });
    const { report } = await collectStatusReport(tempCampaign({ repo: 'acme/widgets' }), false, '2026-11-12T12:00:00.000Z', forge);
    expect(report.issues_per_pr).toMatchObject({ week: { merged_prs: 3, issues: 3, closing_none: 1, closing_several: 1 }, not_read: null });
    expect(renderViewSection(report, 'all').join('\n')).toContain('**Issues per merged pull request (7 days):** 1.00 (target 2): 3 issues in 3 merged pull requests');
  });

  test('collectStatusReport surfaces corrupt_state alerts for corrupt run-context.json and status-artifact.json', async () => {
    const dir = tempCampaign({});
    fs.writeFileSync(path.join(dir, 'run-context.json'), '{bad');
    fs.writeFileSync(path.join(dir, 'status-artifact.json'), '{bad');
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { report } = await collectStatusReport(dir, true, '2026-11-12T12:00:00.000Z');
      const corruptAlerts = report.alerts.filter((a) => a.kind === 'corrupt_state');
      expect(corruptAlerts.length).toBe(2);
      expect(corruptAlerts.some((a) => a.message.includes('run-context.json'))).toBe(true);
      expect(corruptAlerts.some((a) => a.message.includes('status-artifact.json'))).toBe(true);
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  test('no .blackhole prints the not-found message and exits 0', () => {
    const missing = path.join(os.tmpdir(), `blackhole-summary-missing-${Date.now()}`);
    const proc = summary('--campaign-dir', missing);
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString().toLowerCase()).toContain('no campaign');
    expect(proc.stderr.toString()).toBe('');
  });
});

describe('activity subcommand', () => {
  const run = (...flags: string[]) => Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', 'activity', ...flags], cwd: root, env: hermeticEnv(), stdout: 'pipe', stderr: 'pipe' });
  const event = (daysAgo: number, seconds: number) => JSON.stringify({ ts: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), initiative_id: 'cashflow', action: 'run', reason: 'implementer run ended (implement)', actor: 'acct', refs: { issues: [1], seconds } });

  test('reports the last 7 days by default, as text or JSON, and takes another window', () => {
    withTempDir('blackhole-activity-', (dir) => {
      fs.writeFileSync(path.join(dir, 'decisions.jsonl'), `${event(10, 600)}\n${event(1, 120)}\n`);
      const text = run('--campaign-dir', dir);
      expect(text.exitCode).toBe(0);
      expect(text.stdout.toString()).toMatch(/\ncashflow +1 +2m +0 +0\n/);
      expect(JSON.parse(run('--campaign-dir', dir, '--json').stdout.toString())).toMatchObject({ days: 7, initiatives: [{ initiative_id: 'cashflow', runs: 1, agent_seconds: 120 }] });
      expect(JSON.parse(run('--campaign-dir', dir, '--json', '--window', '30d').stdout.toString()).initiatives[0].runs).toBe(2);
    });
  });

  test('says so when nothing was logged; a bad window or an unknown flag exits 2', () => {
    withTempDir('blackhole-activity-', (dir) => {
      expect(run('--campaign-dir', dir).stdout.toString()).toContain('no decision logged yet');
      for (const bad of [['--window', '7'], ['--window'], ['--days', '7'], ['--json', '30d'], ['30d'], ['--window', '7d', '30d']]) expect(run('--campaign-dir', dir, ...bad).exitCode).toBe(2);
      expect(run('30d', '--campaign-dir', dir).exitCode).toBe(2);
    });
  });
});

describe('usage-caps subcommand', () => {
  const run = (campaign: string, ...flags: string[]) =>
    Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', 'usage-caps', '--campaign-dir', campaign, ...flags], cwd: root, env: hermeticEnv(), stdout: 'pipe', stderr: 'pipe' });
  const campaignWith = (config: object): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-usage-caps-'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
    return dir;
  };

  test('a first bootstrap has no config.json yet: the block is built from nothing and no file is written', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-usage-caps-'));
    try {
      const proc = run(dir, '--enabled', 'true', '--stop-workers-at', '50');
      expect(proc.stderr.toString()).toBe('');
      expect(proc.exitCode).toBe(0);
      expect(JSON.parse(proc.stdout.toString())).toMatchObject({ enabled: true, five_hour: { stop_workers_at: 50 } });
      expect(fs.existsSync(path.join(dir, 'config.json'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a config.json that does not parse still fails', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-usage-caps-'));
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), '{ not json');
      const proc = run(dir, '--enabled', 'true', '--stop-workers-at', '50');
      expect(proc.exitCode).toBe(2);
      expect(proc.stderr.toString()).toContain('config.json');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('prints the merged usage_budget block and exits 0, leaving config.json untouched', () => {
    const dir = campaignWith({ parallel_max: 3, usage_budget: { rates: { worker_pct_per_hour: 9 } } });
    try {
      const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
      const proc = run(dir, '--enabled', 'true', '--stop-workers-at', '50', '--target-at-reset', '80');
      expect(proc.exitCode).toBe(0);
      expect(JSON.parse(proc.stdout.toString())).toEqual({
        rates: { worker_pct_per_hour: 9 },
        enabled: true,
        five_hour: { no_spawn_at: 45, stop_workers_at: 50 },
        weekly: { target_at_reset: 80 },
      });
      expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--target-at-reset none clears the target', () => {
    const dir = campaignWith({ usage_budget: { weekly: { target_at_reset: 60 } } });
    try {
      const proc = run(dir, '--enabled', 'true', '--target-at-reset', 'none');
      expect(proc.exitCode).toBe(0);
      expect(JSON.parse(proc.stdout.toString()).weekly).toEqual({ target_at_reset: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reconciles existing weekly stop lines when raising or clearing --target-at-reset (#3813)', () => {
    const raised = campaignWith({ usage_budget: { enabled: true, weekly: { no_new_starts_at: 78, stop_campaign_at: 80 } } });
    const partial = campaignWith({ usage_budget: { enabled: true, weekly: { no_new_starts_at: 78, stop_campaign_at: 95 } } });
    const equalCleared = campaignWith({ usage_budget: { enabled: true, weekly: { no_new_starts_at: 85, stop_campaign_at: 85, target_at_reset: 85 } } });
    const preservedHigh = campaignWith({ usage_budget: { enabled: true, weekly: { no_new_starts_at: 92, stop_campaign_at: 95 } } });
    const preservedSplit = campaignWith({ usage_budget: { enabled: true, weekly: { no_new_starts_at: 78, stop_campaign_at: 85, target_at_reset: 75 } } });
    try {
      const r1 = run(raised, '--enabled', 'true', '--target-at-reset', '90');
      expect(r1.exitCode).toBe(0);
      expect(JSON.parse(r1.stdout.toString()).weekly).toEqual({ no_new_starts_at: 90, stop_campaign_at: 90, target_at_reset: 90 });

      const r2 = run(partial, '--enabled', 'true', '--target-at-reset', '90');
      expect(r2.exitCode).toBe(0);
      expect(JSON.parse(r2.stdout.toString()).weekly).toEqual({ no_new_starts_at: 90, stop_campaign_at: 95, target_at_reset: 90 });

      const r3 = run(equalCleared, '--enabled', 'true', '--target-at-reset', 'none');
      expect(r3.exitCode).toBe(0);
      expect(JSON.parse(r3.stdout.toString()).weekly).toEqual({ no_new_starts_at: 82, stop_campaign_at: 85, target_at_reset: null });

      const stopAlone = campaignWith({ usage_budget: { weekly: { stop_campaign_at: 90 } } });
      try {
        const rStop = run(stopAlone, '--enabled', 'true', '--target-at-reset', 'none');
        expect(rStop.exitCode).toBe(0);
        expect(JSON.parse(rStop.stdout.toString()).weekly).toEqual({ stop_campaign_at: 90, target_at_reset: null });
      } finally {
        fs.rmSync(stopAlone, { recursive: true, force: true });
      }

      const r4 = run(preservedHigh, '--enabled', 'true', '--target-at-reset', '85');
      expect(r4.exitCode).toBe(0);
      expect(JSON.parse(r4.stdout.toString()).weekly).toEqual({ no_new_starts_at: 92, stop_campaign_at: 95, target_at_reset: 85 });

      const r5 = run(preservedSplit, '--enabled', 'true', '--target-at-reset', 'none');
      expect(r5.exitCode).toBe(0);
      expect(JSON.parse(r5.stdout.toString()).weekly).toEqual({ no_new_starts_at: 78, stop_campaign_at: 85, target_at_reset: null });
    } finally {
      for (const dir of [raised, partial, equalCleared, preservedHigh, preservedSplit]) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('exits 2 with the validation message on an invalid stop line, a bad flag value or a missing --enabled', () => {
    const dir = campaignWith({});
    try {
      const low = run(dir, '--enabled', 'true', '--stop-workers-at', '5');
      expect(low.exitCode).toBe(2);
      expect(low.stderr.toString()).toContain('stop_workers_at');
      expect(low.stdout.toString()).toBe('');
      expect(run(dir, '--enabled', 'true', '--stop-workers-at', 'abc').exitCode).toBe(2);
      const typo = run(dir, '--enabled', 'true', '--stop-worker-at', '50');
      expect(typo.exitCode).toBe(2);
      expect(typo.stderr.toString()).toContain('--stop-worker-at');
      expect(typo.stdout.toString()).toBe('');
      expect(run(dir, '--enabled', 'maybe').exitCode).toBe(2);
      expect(run(dir, '--stop-workers-at', '50').exitCode).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the launch target (issue #1410)', () => {
  test('the summary heading names owner/repo and the absolute campaign directory', () => {
    const out = status('--summary', '--no-gh', '--campaign-dir', FULL).stdout.toString();
    expect(out.split('\n')[0]).toBe(`## Launch summary — acme/widgets · ${FULL}`);
    const json = JSON.parse(status('--summary', '--no-gh', '--campaign-dir', FULL, '--json').stdout.toString());
    expect(json.target).toEqual({ repo: 'acme/widgets', campaign_dir: FULL, source: 'config' });
  });

  test('target prints the resolved target and exits 0 with no stated target or a matching one', () => {
    const plain = status('target', '--campaign-dir', FULL);
    expect(plain.exitCode).toBe(0);
    expect(plain.stdout.toString().trim()).toBe(`Target: acme/widgets · ${FULL}`);
    expect(status('target', '--campaign-dir', FULL, '--stated', 'widgets').exitCode).toBe(0);
    expect(status('target', '--campaign-dir', FULL, '--stated', 'ACME/widgets').exitCode).toBe(0);
  });

  test('a stated target naming another repository exits 3 with the one Continue here / Stop question', () => {
    const text = status('target', '--campaign-dir', FULL, '--stated', 'monorepo');
    expect(text.exitCode).toBe(3);
    expect(text.stdout.toString()).toContain(`Target: acme/widgets · ${FULL}`);
    expect(text.stdout.toString()).toContain('monorepo');
    const json = status('target', '--campaign-dir', FULL, '--stated', 'monorepo', '--json');
    expect(json.exitCode).toBe(3);
    const out = JSON.parse(json.stdout.toString());
    expect(out).toMatchObject({ repo: 'acme/widgets', campaign_dir: FULL, stated: 'monorepo', mismatch: true });
    expect(out.card.questions).toHaveLength(1);
    expect(out.card.questions[0].options.map((o: { label: string }) => o.label)).toEqual(['Continue here', 'Stop']);
  });

  test('target needs no campaign yet: it falls back to the origin remote, and writes nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-target-'));
    try {
      childProcess.execFileSync('git', ['init', '-q', dir]);
      childProcess.execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'git@github.com:someone/elsewhere.git']);
      const campaign = path.join(dir, '.blackhole');
      const proc = Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', 'target', '--campaign-dir', campaign, '--stated', 'monorepo', '--json'], cwd: root, env: hermeticEnv(), stdout: 'pipe', stderr: 'pipe' });
      expect(proc.exitCode).toBe(3);
      expect(JSON.parse(proc.stdout.toString())).toMatchObject({ repo: 'someone/elsewhere', source: 'origin', mismatch: true });
      expect(fs.existsSync(campaign)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a malformed config.json exits 1 with one line naming the file, never a stack trace', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-target-bad-'));
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), '{ not json');
      const proc = status('target', '--campaign-dir', dir);
      expect(proc.exitCode).toBe(1);
      expect(proc.stdout.toString()).toBe('');
      const err = proc.stderr.toString().trim();
      expect(err.split('\n')).toHaveLength(1);
      expect(err).toStartWith('status target: ');
      expect(err).toContain(path.join(dir, 'config.json'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('target refuses an unknown flag or an empty --stated with exit 2', () => {
    expect(status('target', '--campaign-dir', FULL, '--state', 'x').exitCode).toBe(2);
    expect(status('target', '--campaign-dir', FULL, '--stated', '').exitCode).toBe(2);
  });
});

describe('cross-repo queue keys (#1499)', () => {
  test('computeStatusCounts leaves a cross-repo key out of by_status', () => {
    const { queue } = computeStatusCounts({ '10': { status: 'ready' }, 'blackhole#1162': { status: 'ready' } }, []);
    expect(queue.by_status).toEqual({ ready: 1 });
    expect(queue.ready).toBe(1);
  });

  test('readDocCarry skips a cross-repo key instead of reporting issue NaN', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-carry-'));
    try {
      const campaignDir = path.join(dir, '.blackhole');
      fs.mkdirSync(campaignDir);
      const queue = {
        issues: {
          '10': { status: 'in-flight', phase: 'review' },
          'blackhole#1162': { status: 'in-flight', phase: 'review' },
        },
      };
      const read = readDocCarry(campaignDir, { docs_governance: { enabled: true } }, queue, {});
      expect(read).toMatchObject({ unrouted: [10] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doc_lifecycle in campaign-status', () => {
  let savedHostEnv: SavedHostEnv | undefined;
  beforeEach(() => {
    savedHostEnv = stripHostEnv(process.env);
  });
  afterEach(() => {
    if (savedHostEnv) {
      restoreHostEnv(process.env, savedHostEnv);
      savedHostEnv = undefined;
    }
  });
  const staleDate = new Date(Date.now() - (BUNDLED_DOC_CONTRACT.thresholds.deprecation_window_days + 5) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const staleDoc = [
    '---',
    'type: analysis',
    'status: deprecated',
    'review_trigger: "on release"',
    'created: 2025-01-01',
    `last_updated: ${staleDate}`,
    '---',
    '',
    '# Stale analysis',
    '',
  ].join('\n');

  function makeLifecycleRepo(opts: {
    config: Record<string, unknown>;
    withDocs?: boolean;
    withStaleDoc?: boolean;
    issues?: Record<string, unknown>;
    findings?: unknown[];
  }): { rootDir: string; campaignDir: string } {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-lifecycle-'));
    const campaignDir = path.join(rootDir, '.blackhole');
    fs.mkdirSync(campaignDir);
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', ...opts.config }));
    fs.writeFileSync(
      path.join(campaignDir, 'queue.json'),
      JSON.stringify({ refreshed_at: '2026-11-17T00:00:00.000Z', issues: opts.issues ?? {} }),
    );
    fs.writeFileSync(
      path.join(campaignDir, 'findings-ledger.json'),
      JSON.stringify({ findings: opts.findings ?? [] }),
    );
    if (opts.withDocs !== false) {
      const docsDir = path.join(rootDir, 'documentation', 'notes');
      fs.mkdirSync(docsDir, { recursive: true });
      if (opts.withStaleDoc) {
        fs.writeFileSync(path.join(docsDir, 'old.md'), staleDoc);
      }
    }
    return { rootDir, campaignDir };
  }

  test('docs_governance.enabled false resolves doc_lifecycle to null, and an absent block does not', async () => {
    const absent = makeLifecycleRepo({ config: {}, withDocs: true, withStaleDoc: true });
    try {
      expect(readDocLifecycle(absent.campaignDir, {}, {}, {})).not.toBeNull();
    } finally {
      fs.rmSync(absent.rootDir, { recursive: true, force: true });
    }
    for (const cfg of [{ docs_governance: { enabled: false } }]) {
      const { rootDir, campaignDir } = makeLifecycleRepo({ config: cfg, withDocs: true, withStaleDoc: true });
      try {
        expect(readDocLifecycle(campaignDir, cfg, {}, {})).toBeNull();
        const { report } = await collectStatusReport(campaignDir, true, '2026-11-17T12:00:00.000Z');
        expect(report.run.doc_lifecycle).toBeNull();
        expect(report.run.doc_lifecycle_error).toBeNull();
        expect(runRows(report.run).find((r) => r.key === 'Docs lifecycle')?.value).toBe('off (docs governance off / no documentation/)');
      } finally {
        fs.rmSync(rootDir, { recursive: true, force: true });
      }
    }
  });

  test('missing documentation/ directory resolves doc_lifecycle to null even when docs_governance is enabled', async () => {
    const { rootDir, campaignDir } = makeLifecycleRepo({
      config: { docs_governance: { enabled: true } },
      withDocs: false,
    });
    try {
      expect(readDocLifecycle(campaignDir, { docs_governance: { enabled: true } }, {}, {})).toBeNull();
      const { report } = await collectStatusReport(campaignDir, true, '2026-11-17T12:00:00.000Z');
      expect(report.run.doc_lifecycle).toBeNull();
      expect(runRows(report.run).find((r) => r.key === 'Docs lifecycle')?.value).toBe('off (docs governance off / no documentation/)');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('counts archivable deprecated docs with not filed when no archive task is open, and kaizen disabled does not suppress it', async () => {
    const { rootDir, campaignDir } = makeLifecycleRepo({
      config: { docs_governance: { enabled: true }, kaizen: { enabled: false } },
      withDocs: true,
      withStaleDoc: true,
      issues: { '12': { status: 'merged', phase: 'done', title: 'docs-lifecycle: archive 1 deprecated docs past the deprecation window' } },
    });
    try {
      const { report, state } = await collectStatusReport(campaignDir, true, '2026-11-17T12:00:00.000Z');
      expect(report.run.doc_lifecycle).toEqual({ archivable: 1, skipped: 0, task: null, stale: 'never recorded' });
      expect(report.run.doc_lifecycle_error).toBeNull();
      const dashboard = formatDashboard({
        checkpoint: state.checkpoint,
        queue: state.queue,
        ledger: state.ledger,
        forge: report.forge,
        view: report,
      });
      expect(dashboard).toContain('- **Docs lifecycle:** 1 archivable (not filed) · doc-health.json never recorded');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('finds open docs-lifecycle: archive task from queue, ledger deferred_to_issue, or open forge issues', async () => {
    const fromQueue = makeLifecycleRepo({
      config: { docs_governance: { enabled: true }, kaizen: { enabled: false } },
      withDocs: true,
      withStaleDoc: true,
      issues: {
        '77': { status: 'ready', phase: 'handle', title: 'docs-lifecycle: archive 1 deprecated docs past the deprecation window' },
      },
    });
    try {
      const { report, state } = await collectStatusReport(fromQueue.campaignDir, true, '2026-11-17T12:00:00.000Z');
      expect(report.run.doc_lifecycle).toEqual({ archivable: 1, skipped: 0, task: 77, stale: 'never recorded' });
      const dashboard = formatDashboard({
        checkpoint: state.checkpoint,
        queue: state.queue,
        ledger: state.ledger,
        forge: report.forge,
        view: report,
      });
      expect(dashboard).toContain('- **Docs lifecycle:** 1 archivable (task #77)');
    } finally {
      fs.rmSync(fromQueue.rootDir, { recursive: true, force: true });
    }

    const fromLedger = makeLifecycleRepo({
      config: { docs_governance: { enabled: true } },
      withDocs: true,
      withStaleDoc: true,
      findings: [
        { id: 'F-9', status: 'deferred', deferred_to_issue: 88, summary: 'docs-lifecycle: archive 1 deprecated docs past the deprecation window' },
      ],
    });
    try {
      const { report } = await collectStatusReport(fromLedger.campaignDir, true, '2026-11-17T12:00:00.000Z');
      expect(report.run.doc_lifecycle).toEqual({ archivable: 1, skipped: 0, task: 88, stale: 'never recorded' });
    } finally {
      fs.rmSync(fromLedger.rootDir, { recursive: true, force: true });
    }

    const fromForge = makeLifecycleRepo({
      config: { docs_governance: { enabled: true } },
      withDocs: true,
      withStaleDoc: true,
    });
    try {
      const forge = fakeForge({
        issues: [
          {
            number: 99,
            title: 'docs-lifecycle: archive 1 deprecated docs past the deprecation window',
            body: '',
            labels: [],
            milestone: null,
            state: 'OPEN',
          },
        ],
        prs: { open: [], all: [] },
      });
      const { report } = await collectStatusReport(fromForge.campaignDir, false, '2026-11-17T12:00:00.000Z', forge);
      expect(report.run.doc_lifecycle).toEqual({ archivable: 1, skipped: 0, task: 99, stale: 'never recorded' });
    } finally {
      fs.rmSync(fromForge.rootDir, { recursive: true, force: true });
    }
  });

  test('ledger fallback ignores resolved/archived findings, foreign summaries and deferred targets already done', async () => {
    const title = 'docs-lifecycle: archive 1 deprecated docs past the deprecation window';
    const cases: Array<{ findings: Array<Record<string, unknown>>; issues?: Record<string, unknown> }> = [
      { findings: [{ id: 'F-1', status: 'resolved', deferred_to_issue: 71, summary: title }] },
      { findings: [{ id: 'F-2', status: 'archived', deferred_to_issue: 72, summary: title }] },
      { findings: [{ id: 'F-3', status: 'deferred', deferred_to_issue: 73, summary: 'unrelated cleanup task' }] },
      {
        findings: [{ id: 'F-4', status: 'deferred', deferred_to_issue: 74, summary: title }],
        issues: { '74': { status: 'merged', phase: 'done', title: 'unrelated title' } },
      },
    ];
    for (const c of cases) {
      const repo = makeLifecycleRepo({
        config: { docs_governance: { enabled: true } },
        withDocs: true,
        withStaleDoc: true,
        findings: c.findings,
        issues: c.issues,
      });
      try {
        const { report } = await collectStatusReport(repo.campaignDir, true, '2026-11-17T12:00:00.000Z');
        expect(report.run.doc_lifecycle).toEqual({ archivable: 1, skipped: 0, task: null, stale: 'never recorded' });
      } finally {
        fs.rmSync(repo.rootDir, { recursive: true, force: true });
      }
    }
  });

  test('captures errors into doc_lifecycle_error when reading documentation/ fails', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-lifecycle-err-'));
    const campaignDir = path.join(rootDir, '.blackhole');
    fs.mkdirSync(campaignDir);
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', docs_governance: { enabled: true } }));
    fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: {} }));
    fs.writeFileSync(path.join(campaignDir, 'findings-ledger.json'), JSON.stringify({ findings: [] }));
    const docsDir = path.join(rootDir, 'documentation');
    fs.mkdirSync(docsDir);
    const origReaddir = fs.readdirSync;
    const spy = spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      if (String(p) === docsDir) throw new Error('simulated read failure');
      return origReaddir(p, opts as never);
    }) as typeof fs.readdirSync);
    try {
      const res = readDocLifecycle(campaignDir, { docs_governance: { enabled: true } }, {}, {});
      expect(res).toEqual({ error: 'simulated read failure' });
      const { report } = await collectStatusReport(campaignDir, true, '2026-11-17T12:00:00.000Z');
      expect(report.run.doc_lifecycle).toBeNull();
      expect(report.run.doc_lifecycle_error).toBe('simulated read failure');
      expect(runRows(report.run).find((r) => r.key === 'Docs lifecycle')?.value).toBe('unreadable (simulated read failure)');
    } finally {
      spy.mockRestore();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  test('offline status displays doc-health.json metrics and completed-issue unpromoted_merged counts in Run panel', async () => {
    const { rootDir, campaignDir } = makeLifecycleRepo({
      config: { docs_governance: { enabled: true } },
      withDocs: true,
      withStaleDoc: true,
      issues: { '50': { status: 'merged', phase: 'done', title: 'Merged issue with unpromoted plan' } },
    });
    try {
      fs.writeFileSync(
        path.join(campaignDir, 'doc-health.json'),
        JSON.stringify({ version: 1, refreshed_at: '2026-11-14T12:00:00.000Z', doc_debt: 'yes', lifecycle_debt: 12, decision_log_silent_prs: 44 }),
      );
      const stagedDir = path.join(campaignDir, 'staged', '50');
      fs.mkdirSync(stagedDir, { recursive: true });
      fs.writeFileSync(path.join(stagedDir, 'plan.md'), '# Plan\n');
      fs.writeFileSync(
        path.join(stagedDir, 'manifest.json'),
        JSON.stringify({
          issue: 50,
          updated_at: '2026-11-17T00:00:00.000Z',
          entries: [
            {
              route: 'plan',
              sub_mode: null,
              produced_by: 'planner',
              declared_at: '2026-11-17T00:00:00.000Z',
              staged_path: '.blackhole/staged/50/plan.md',
              target_path: 'documentation/plans/unpromoted-50.md',
              target_kind: 'new_file',
            },
          ],
        }),
      );
      const { report, state } = await collectStatusReport(campaignDir, true, '2026-11-17T12:00:00.000Z');
      expect(report.run.doc_lifecycle).toEqual({
        archivable: 1,
        skipped: 0,
        task: null,
        doc_debt: 'yes',
        lifecycle_debt: 12,
        decision_log_silent_prs: 44,
        stale: '3 days old',
      });
      expect(report.run.doc_carry?.unpromoted_merged).toBe(1);
      const dashboard = formatDashboard({
        checkpoint: state.checkpoint,
        queue: state.queue,
        ledger: state.ledger,
        forge: report.forge,
        view: report,
      });
      expect(dashboard).toContain('unpromoted_merged 1');
      expect(dashboard).toContain('doc_debt yes · lifecycle_debt 12 · decision_log_silent_prs 44 · doc-health.json 3 days old');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

describe('release-contract subcommand', () => {
  const run = (campaign: string, ...flags: string[]) =>
    Bun.spawnSync({ cmd: ['bun', 'run', 'scripts/campaign-status.ts', 'release-contract', '--campaign-dir', campaign, ...flags], cwd: root, env: hermeticEnv(), stdout: 'pipe', stderr: 'pipe' });
  const campaignWith = (config: object): string => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-release-contract-'));
    const dir = path.join(repo, '.blackhole');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
    return dir;
  };
  const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));
  const cleanup = (dir: string) => fs.rmSync(path.dirname(dir), { recursive: true, force: true });

  test('--answer edit writes the owner block and keeps every other key', () => {
    const dir = campaignWith({ parallel_max: 3, repo: 'a/b' });
    try {
      const proc = run(dir, '--answer', 'edit', '--release-json', '{"version_bump":"per-pr","pr_trailers":["Release"]}');
      expect(proc.exitCode).toBe(0);
      expect(read(dir)).toEqual({ parallel_max: 3, repo: 'a/b', release: { version_bump: 'per-pr', pr_trailers: ['Release'] } });
    } finally {
      cleanup(dir);
    }
  });

  test('--answer confirm writes the proposed block from the repo history and keeps every other key', () => {
    const dir = campaignWith({ parallel_max: 3 });
    try {
      const repo = path.dirname(dir);
      for (const args of [['init', '-q'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-q', '-m', 'feat: a\n\nRelease: immediate']]) {
        expect(Bun.spawnSync({ cmd: ['git', ...args], cwd: repo }).exitCode).toBe(0);
      }
      const proc = run(dir, '--answer', 'confirm');
      expect(proc.exitCode).toBe(0);
      expect(read(dir)).toEqual({ parallel_max: 3, release: { version_bump: 'at-cut', pr_trailers: ['Release'] } });
    } finally {
      cleanup(dir);
    }
  });

  test('--answer keep leaves config.json byte-identical', () => {
    const dir = campaignWith({ parallel_max: 3 });
    try {
      const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
      expect(run(dir, '--answer', 'keep').exitCode).toBe(0);
      expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(before);
    } finally {
      cleanup(dir);
    }
  });

  test('exits 2 with the key path on an invalid block, a missing answer or an already declared contract, writing nothing', () => {
    const dir = campaignWith({ parallel_max: 3 });
    const declared = campaignWith({ release: { version_bump: 'per-pr' } });
    try {
      const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
      const bad = run(dir, '--answer', 'edit', '--release-json', '{"pr_trailers":["bad name"]}');
      expect(bad.exitCode).toBe(2);
      expect(bad.stderr.toString()).toContain('release.pr_trailers');
      expect(run(dir, '--answer', 'edit').exitCode).toBe(2);
      expect(run(dir).exitCode).toBe(2);
      const again = run(declared, '--answer', 'edit', '--release-json', '{"version_bump":"at-cut"}');
      expect(again.exitCode).toBe(2);
      expect(again.stderr.toString()).toContain('already declared');
      expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(before);
      expect(read(declared)).toEqual({ release: { version_bump: 'per-pr' } });
    } finally {
      cleanup(dir);
      cleanup(declared);
    }
  });
});

describe('status before the first sync (#2955)', () => {
  const cli = path.join(root, 'scripts', 'campaign-status.ts');
  const run = (dir: string, ...args: string[]) =>
    childProcess.spawnSync('bun', [cli, ...args, '--campaign-dir', path.join(dir, '.blackhole')], { cwd: dir, encoding: 'utf-8', env: hermeticEnv() });

  test('a campaign directory without config.json says it is not configured, without a stack trace', () => {
    withTempDir('status-unconfigured', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'));
      for (const args of [['--no-gh'], ['--json', '--no-gh'], ['config-summary'], ['--summary', '--no-gh']]) {
        const out = run(dir, ...args);
        expect({ args, status: out.status, stderr: out.stderr }).toEqual({ args, status: 0, stderr: '' });
        expect(out.stdout).toContain('not configured yet');
      }
    });
  });

  test('a config without queue or ledger renders, and the dashboard says to run forge-sync', () => {
    withTempDir('status-unsynced', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ repo: 'a/b', target_branch: 'main' }));
      const html = path.join(dir, 'status.html');
      for (const args of [['--no-gh'], ['--json', '--no-gh'], ['config-summary'], ['--summary', '--no-gh'], ['--html', '--out', html, '--no-gh']]) {
        const out = run(dir, ...args);
        expect({ args, status: out.status }).toEqual({ args, status: 0 });
      }
      const dashboard = run(dir, '--no-gh').stdout;
      expect(dashboard).toMatch(/Not synced yet: run .*forge-sync\.ts/);
      expect(dashboard).not.toContain('checkpoint may have stopped');
    });
  });

  test('a queue without a ledger is lost state, not a campaign waiting for its first sync (#2955)', () => {
    withTempDir('status-no-ledger', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify({ repo: 'a/b', target_branch: 'main' }));
      fs.writeFileSync(path.join(dir, '.blackhole', 'queue.json'), JSON.stringify({ refreshed_at: '2026-01-01T00:00:00Z', issues: {} }));
      const result = run(dir, '--no-gh');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('findings-ledger.json');
    });
  });
});
describe('unreadable status inputs', () => {
  const campaign = (dir: string) => {
    fs.writeFileSync(path.join(dir, 'config.json'), '{}');
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: {} }));
    fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ findings: [] }));
  };

  test('a corrupt CI-wait record and an unreadable slot dir are reported without stopping the report', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-unreadable-'));
    const saved = process.env.BLACKHOLE_SLOTS_DIR;
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      campaign(dir);
      fs.writeFileSync(path.join(dir, 'agent-wait.json'), JSON.stringify({ readings: 'no' }));
      fs.writeFileSync(path.join(dir, 'not-a-dir'), '');
      process.env.BLACKHOLE_SLOTS_DIR = path.join(dir, 'not-a-dir');
      const { report } = await collectStatusReport(dir, true, '2026-11-17T12:00:00.000Z');
      expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('status: CI wait not read: ');
      expect(runRows(report.run).map((r) => r.value).join('\n')).toContain('ENOTDIR');
    } finally {
      error.mockRestore();
      if (saved === undefined) delete process.env.BLACKHOLE_SLOTS_DIR;
      else process.env.BLACKHOLE_SLOTS_DIR = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('readTemplateVersion reads the meta tag, and null when there is none or no template', () => {
    withTempDir('status-template-', (dir) => {
      expect(readTemplateVersion(dir)).toBeNull();
      const folder = path.join(dir, 'templates', 'status-dashboard');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'index.html'), '<html></html>');
      expect(readTemplateVersion(dir)).toBeNull();
      fs.writeFileSync(path.join(folder, 'index.html'), '<meta name="bh-template-version" content="12">');
      expect(readTemplateVersion(dir)).toBe(12);
    });
  });

  test('readDocCarry and readDocLifecycle report a read that throws as an error', () => {
    withTempDir('status-doc-error-', (dir) => {
      fs.mkdirSync(path.join(dir, 'documentation'));
      const config = { docs_governance: { enabled: true } };
      const queue = {
        get issues(): never {
          throw new Error('queue unreadable');
        },
      };
      expect(readDocCarry(path.join(dir, '.blackhole'), config, queue, {})).toEqual({ error: 'queue unreadable' });
      expect(readDocLifecycle(path.join(dir, '.blackhole'), config, queue, {})).toEqual({ error: 'queue unreadable' });
    });
  });
});

test('readDocCarry counts an open issue with a corrupt manifest as unreadable and skips a done one', () => {
  withTempDir('status-doc-manifest-', (dir) => {
    for (const n of ['10', '11']) {
      fs.mkdirSync(path.join(dir, 'staged', n), { recursive: true });
      fs.writeFileSync(path.join(dir, 'staged', n, 'manifest.json'), '{bad');
    }
    const queue = { issues: { '10': { status: 'in-flight', phase: 'implement' }, '11': { status: 'merged' } } };
    expect(readDocCarry(dir, { docs_governance: { enabled: true } }, queue, {})).toMatchObject({ unreadable: 1, unrouted: [] });
  });
});
