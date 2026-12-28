import { describe, expect, test } from 'bun:test';
import {
  baselineFromRows,
  baselineGrowth,
  behaviourIds,
  buildInventory,
  buildRows,
  collectTags,
  evaluateCoverage,
  expandVcodeIds,
  formatRows,
  parseTag,
  reviewerVcodeIds,
  SCRIPT_TIER_ROUTES,
  scriptIds,
  type Baseline,
  type ScenarioCoverage,
  type Unit,
} from './coverage.ts';
import { QUEUE_STATUSES, QUEUE_TRANSITIONS } from '../campaign-status/queue.ts';

const inventory = buildInventory({
  scripts: ['forge-sync', 'orphan'],
  vcodes: ['V-AAA-01'],
  hooks: ['env'],
  transitions: [['ready', 'in-flight']],
  behaviours: ['dispatch.singleton'],
});

const assertion = (covers: string[]) => ({ covers, expect: { exit: 0 } });
const scenario = (over: Partial<ScenarioCoverage> = {}): ScenarioCoverage => ({
  id: 's1',
  steps: [{ run: 'forge-sync' }],
  assert: [],
  ...over,
});
const FULL: ScenarioCoverage = scenario({
  assert: [
    assertion(['script:orphan', 'vcode:V-AAA-01#trigger', 'hook:env#deny', 'transition:ready->in-flight', 'behaviour:dispatch.singleton']),
    assertion(['vcode:V-AAA-01#near-miss', 'hook:env#allow']),
  ],
});
const emptyBaseline: Baseline = { version: 1, uncovered: [] };
const evaluate = (scenarios: ScenarioCoverage[], baseline: Baseline = emptyBaseline) =>
  evaluateCoverage({ inventory, scenarios, baseline });

describe('evaluateCoverage', () => {
  test('a fully tagged scenario set against an empty baseline passes', () => {
    expect(evaluate([FULL])).toEqual([]);
  });

  test('an unmapped script fails by name', () => {
    const failures = evaluate([scenario({ assert: FULL.assert!.map((a) => ({ ...a, covers: a.covers!.filter((t) => t !== 'script:orphan') })) })]);
    expect(failures).toEqual(['unmapped script orphan: no covering case and not in e2e/coverage-baseline.json']);
  });

  test('a dangling tag fails and names its assertion', () => {
    const failures = evaluate([FULL, scenario({ id: 's2', assert: [assertion(['script:ghost'])] })]);
    expect(failures).toEqual(['s2 assertion 1: dangling tag "script:ghost" names no script unit']);
  });

  test('a tag on the scenario instead of an assertion fails', () => {
    const failures = evaluate([{ ...FULL, covers: ['script:orphan'] }]);
    expect(failures).toEqual(['scenario s1: covers is set on the scenario; tag an assertion instead']);
  });

  test('a tagged assertion with no golden or expect fails and counts nothing', () => {
    const bare = scenario({ assert: [{ covers: ['behaviour:dispatch.singleton'] }] });
    const baseline: Baseline = {
      version: 1,
      uncovered: ['behaviour:dispatch.singleton', 'hook:env', 'script:orphan', 'transition:ready->in-flight', 'vcode:V-AAA-01'],
    };
    expect(evaluate([bare], baseline)).toEqual(['s1 assertion 1: carries covers but no golden or expect, so it cannot fail']);
  });

  test('a #trigger with no #near-miss fails and leaves the code uncovered', () => {
    const only = scenario({ assert: FULL.assert!.map((a) => ({ ...a, covers: a.covers!.filter((t) => t !== 'vcode:V-AAA-01#near-miss') })) });
    expect(evaluate([only])).toEqual([
      'vcode V-AAA-01: #trigger has no #near-miss case',
      'unmapped vcode V-AAA-01: no covering case and not in e2e/coverage-baseline.json',
    ]);
  });

  test('a hook id with only a deny case fails', () => {
    const only = scenario({ assert: FULL.assert!.map((a) => ({ ...a, covers: a.covers!.filter((t) => t !== 'hook:env#allow') })) });
    expect(evaluate([only])).toEqual([
      'hook env: #deny has no #allow case',
      'unmapped hook env: no covering case and not in e2e/coverage-baseline.json',
    ]);
  });

  test('an untaken legal queue edge fails', () => {
    const only = scenario({ assert: FULL.assert!.map((a) => ({ ...a, covers: a.covers!.filter((t) => !t.startsWith('transition:')) })) });
    expect(evaluate([only])).toEqual(['unmapped transition ready->in-flight: no covering case and not in e2e/coverage-baseline.json']);
  });

  test('a baseline entry that is now covered must be removed', () => {
    expect(evaluate([FULL], { version: 1, uncovered: ['script:orphan'] })).toEqual([
      'baseline lists script:orphan, which is covered or no longer a unit; remove it',
    ]);
  });

  test('a baseline accepts a currently uncovered unit', () => {
    const baseline: Baseline = { version: 1, uncovered: ['hook:env', 'vcode:V-AAA-01', 'script:orphan', 'transition:ready->in-flight', 'behaviour:dispatch.singleton'] };
    expect(evaluate([scenario()], baseline)).toEqual([]);
  });
});

describe('baselineGrowth', () => {
  test('names each entry the head baseline added over the base baseline', () => {
    const base: Baseline = { version: 1, uncovered: ['script:orphan'] };
    const head: Baseline = { version: 1, uncovered: ['script:orphan', 'hook:env', 'behaviour:b.c'] };
    expect(baselineGrowth(base, head)).toEqual([
      'baseline grew: behaviour:b.c was not in the base branch baseline',
      'baseline grew: hook:env was not in the base branch baseline',
    ]);
  });

  test('a shrunk or equal baseline passes', () => {
    const base: Baseline = { version: 1, uncovered: ['a:x', 'b:y'] };
    expect(baselineGrowth(base, { version: 1, uncovered: ['a:x'] })).toEqual([]);
    expect(baselineGrowth(base, base)).toEqual([]);
  });
});

describe('matrix rows', () => {
  test('one line per kind and tier, covered over total, no percentage', () => {
    const { tags, spawned } = collectTags([FULL]);
    const lines = formatRows(buildRows(inventory, tags, spawned));
    expect(lines).toEqual([
      'script      T2  2/2 covered',
      'vcode       T2  1/1 covered',
      'hook        T3  1/1 covered',
      'transition  T2  1/1 covered',
      'behaviour   T2  1/1 covered',
    ]);
    expect(lines.join('\n')).not.toContain('%');
  });

  test('a spawned script counts as covered without a tag', () => {
    const { tags, spawned } = collectTags([scenario()]);
    const row = buildRows(inventory, tags, spawned)[0];
    expect(row.uncovered).toEqual(['script:orphan']);
  });

  test('baselineFromRows lists every uncovered unit sorted', () => {
    const { tags, spawned } = collectTags([scenario()]);
    expect(baselineFromRows(buildRows(inventory, tags, spawned)).uncovered).toEqual([
      'behaviour:dispatch.singleton',
      'hook:env',
      'script:orphan',
      'transition:ready->in-flight',
      'vcode:V-AAA-01',
    ]);
  });
});

describe('source parsers', () => {
  test('expandVcodeIds expands slash and spaced groups and ignores prose rows', () => {
    const table = ['| V-SEC-01/02 | x | BLOCK | y |', '| V-KISS-01 / V-YAGNI-01 | x | BLOCK | y |', '| V-E2E-01 | x | BLOCK | y |', '| Code | Rule |', 'V-NOT-01 prose'].join('\n');
    expect(expandVcodeIds(table)).toEqual(['V-SEC-01', 'V-SEC-02', 'V-KISS-01', 'V-YAGNI-01', 'V-E2E-01']);
  });

  test('expandVcodeIds keeps multi-segment codes, alone and in a slash group', () => {
    const table = ['| V-DOC-GOV-01 | x | WARN | y |', '| V-DOC-GOV-02/03 | x | WARN | y |', '| V-QA-LIVE-01 / V-SEC-01 | x | WARN | y |', '| V-DOC-GOV- | x | WARN | y |'].join('\n');
    expect(expandVcodeIds(table)).toEqual(['V-DOC-GOV-01', 'V-DOC-GOV-02', 'V-DOC-GOV-03', 'V-QA-LIVE-01', 'V-SEC-01']);
  });

  test('scriptIds keeps non-test top-level ts files', () => {
    expect(scriptIds(['a.ts', 'a.test.ts', 'lib', 'b.md'])).toEqual(['a']);
  });

  test('behaviourIds reads dotted first cells only', () => {
    expect(behaviourIds('| id | x |\n|---|---|\n| dispatch.singleton | y |\n| Kind | z |')).toEqual(['dispatch.singleton']);
  });

  test('parseTag rejects a vcode without a case and a script with one', () => {
    expect(parseTag('vcode:V-A-01', 'w')).toBeNull();
    expect(parseTag('script:x#deny', 'w')).toBeNull();
    expect(parseTag('transition:a->b', 'w')?.id).toBe('a->b');
  });

  test('QUEUE_TRANSITIONS joins declared statuses only and has no edge out of a terminal one', () => {
    for (const edge of QUEUE_TRANSITIONS) for (const status of edge) expect(QUEUE_STATUSES).toContain(status);
    for (const [from] of QUEUE_TRANSITIONS) expect(['merged', 'closed']).not.toContain(from);
    expect(new Set(QUEUE_TRANSITIONS.map(([f, t]) => `${f}>${t}`)).size).toBe(QUEUE_TRANSITIONS.length);
  });
});

describe('T5 reviewer-judgment codes', () => {
  const table = [
    '| V-SOLID-01/03 | x | BLOCK | reviewer.md § Code Quality |',
    '| V-DRY-02/03 | x | WARN | reviewer.md § Code Quality |',
    '| V-E2E-01 | x | BLOCK | scripts/checks/e2e-coverage.check.ts |',
    '| V-GIT-01 | x | BLOCK | merge-gate.md § 6 (reviewer.md also checks) |',
    '| Code | Rule | Severity | Primary enforcement site |',
  ].join('\n');
  const t5 = buildInventory({
    scripts: [],
    vcodes: ['V-AAA-01', 'V-BBB-01'],
    reviewerVcodes: ['V-BBB-01'],
    hooks: [],
    transitions: [],
    behaviours: [],
  });
  const evalCase = (covers: string[], over: Partial<ScenarioCoverage> = {}): ScenarioCoverage => ({
    id: 'evals/reviewer/c1',
    tier: 'T5',
    assert: [{ covers, golden: 'graders/criteria.md' }],
    ...over,
  });

  test('reviewerVcodeIds takes the codes whose primary enforcement site starts with reviewer.md', () => {
    expect(reviewerVcodeIds(table)).toEqual(['V-SOLID-01', 'V-SOLID-03', 'V-DRY-02', 'V-DRY-03']);
  });

  test('a reviewer-judgment code is a T5 unit and gets its own vcode row', () => {
    const lines = formatRows(buildRows(t5, [], new Set()));
    expect(lines).toContain('vcode       T2  0/1 covered');
    expect(lines).toContain('vcode       T5  0/1 covered');
    expect(lines.filter((l) => l.startsWith('vcode'))).toHaveLength(2);
  });

  test('a kind with no tier split keeps its single default row', () => {
    expect(formatRows(buildRows(inventory, [], new Set())).filter((l) => l.startsWith('vcode'))).toEqual(['vcode       T2  0/1 covered']);
  });

  test('an eval case tagging only #trigger leaves the unit uncovered without a pair failure', () => {
    const { tags, spawned, problems } = collectTags([evalCase(['vcode:V-BBB-01#trigger'])]);
    expect(problems).toEqual([]);
    expect(buildRows(t5, tags, spawned).find((r) => r.kind === 'vcode' && r.tier === 'T5')?.uncovered).toEqual(['vcode:V-BBB-01']);
    const baseline: Baseline = { version: 1, uncovered: ['vcode:V-AAA-01', 'vcode:V-BBB-01'] };
    expect(evaluateCoverage({ inventory: t5, scenarios: [evalCase(['vcode:V-BBB-01#trigger'])], baseline })).toEqual([]);
  });

  test('a trigger from an eval and a near-miss from an eval cover the unit and the baseline entry must go', () => {
    const scenarios = [evalCase(['vcode:V-BBB-01#trigger']), evalCase(['vcode:V-BBB-01#near-miss'], { id: 'evals/reviewer/c2' })];
    const baseline: Baseline = { version: 1, uncovered: ['vcode:V-AAA-01', 'vcode:V-BBB-01'] };
    expect(evaluateCoverage({ inventory: t5, scenarios, baseline })).toEqual(['baseline lists vcode:V-BBB-01, which is covered or no longer a unit; remove it']);
  });

  test('a scenario-sourced one-sided pair still fails', () => {
    const only = scenario({ assert: [assertion(['vcode:V-BBB-01#trigger'])] });
    expect(evaluateCoverage({ inventory: t5, scenarios: [only], baseline: { version: 1, uncovered: ['vcode:V-AAA-01', 'vcode:V-BBB-01'] } })).toContain('vcode V-BBB-01: #trigger has no #near-miss case');
  });

  test('an eval tag naming no unit is dangling, and a graderless eval assertion cannot fail', () => {
    const baseline: Baseline = { version: 1, uncovered: ['vcode:V-AAA-01', 'vcode:V-BBB-01'] };
    expect(evaluateCoverage({ inventory: t5, scenarios: [evalCase(['vcode:V-ZZZ-01#trigger'])], baseline })).toEqual([
      'evals/reviewer/c1 assertion 1: dangling tag "vcode:V-ZZZ-01#trigger" names no vcode unit',
    ]);
    const bare = evalCase([], { assert: [{ covers: ['vcode:V-BBB-01#trigger'] }] });
    expect(evaluateCoverage({ inventory: t5, scenarios: [bare], baseline })).toEqual(['evals/reviewer/c1 assertion 1: carries covers but no golden or expect, so it cannot fail']);
  });
});

describe('script tier routes', () => {
  const routes = {
    tested: { tier: 'T1', reason: 'unit-tested CLI' },
    named: { tier: 'T1', reason: 'evidence is a named test', test: 'named.runner.test.ts' },
    untested: { tier: 'T1', reason: 'r' },
    live: { tier: 'T5', reason: 'live model' },
  } as const;
  const testFiles = ['tested.test.ts', 'named.other.test.ts', 'named.runner.test.ts', 'live.test.ts', 'forge-sync.test.ts', 'untested.extra.test.ts'];
  const routed = buildInventory({
    scripts: ['forge-sync', 'tested', 'named', 'untested', 'live'],
    testFiles,
    scriptRoutes: routes,
    vcodes: [],
    hooks: [],
    transitions: [],
    behaviours: [],
  });

  test('a routed script moves to its tier row; an unrouted one stays T2 even with a unit test', () => {
    const lines = formatRows(buildRows(routed, [], new Set())).filter((l) => l.startsWith('script'));
    expect(lines).toEqual(['script      T1  2/3 covered', 'script      T2  0/1 covered', 'script      T5  0/1 covered']);
  });

  test('a T1 route is covered only by its named test file, never by another file sharing its prefix', () => {
    const rows = buildRows(routed, [], new Set());
    expect(rows.flatMap((r) => r.uncovered).sort()).toEqual(['script:forge-sync', 'script:live', 'script:untested']);
    const withoutRunner = buildInventory({ scripts: ['named'], testFiles: ['named.other.test.ts'], scriptRoutes: routes, vcodes: [], hooks: [], transitions: [], behaviours: [] });
    expect(buildRows(withoutRunner, [], new Set()).flatMap((r) => r.uncovered)).toEqual(['script:named']);
  });

  test('a T5 route is covered by a live-tier eval case tagging it', () => {
    const live = { id: 'evals/live/c1', tier: 'T5', assert: [{ covers: ['script:live'], golden: 'graders/criteria.md' }] };
    const { tags, spawned } = collectTags([live]);
    expect(buildRows(routed, tags, spawned).find((r) => r.kind === 'script' && r.tier === 'T5')?.uncovered).toEqual([]);
  });

  test('a route naming no script fails V-E2E-01', () => {
    const stale = buildInventory({ scripts: ['tested'], testFiles, scriptRoutes: routes, vcodes: [], hooks: [], transitions: [], behaviours: [] });
    expect(evaluateCoverage({ inventory: stale, scenarios: [], baseline: { version: 1, uncovered: [] }, scriptRoutes: routes })).toEqual([
      'script route "live" names no script in scripts/; remove it from SCRIPT_TIER_ROUTES',
      'script route "named" names no script in scripts/; remove it from SCRIPT_TIER_ROUTES',
      'script route "untested" names no script in scripts/; remove it from SCRIPT_TIER_ROUTES',
    ]);
  });

  // Adding a route takes a unit out of T2 without a scenario, so the committed set is pinned here:
  // a new route is an explicit, reviewed edit of this list, as a baseline entry is of the baseline.
  test('the committed routes are exactly this set, each off T2 with a reason', () => {
    expect(Object.keys(SCRIPT_TIER_ROUTES).sort()).toEqual([
      'build', 'doctor', 'e2e', 'e2e-forge', 'e2e-inventory', 'eval-live', 'eval-record',
      'improvement-loop', 'improvement-loop-verify', 'install-verify', 'issues-per-pr', 'project-identity',
      'push-recovered', 'release', 'release-policy', 'review-worktree', 'sync-shadcn-skill', 'tree-shape', 'verify',
    ]);
    for (const [id, route] of Object.entries(SCRIPT_TIER_ROUTES)) {
      expect(route.tier === 'T2' ? id : '').toBe('');
      expect(route.reason.length).toBeGreaterThan(10);
    }
  });
});

describe('#2904 T5 units are covered by eval cases only', () => {
  const t5: Unit[] = [{ kind: 'vcode', id: 'V-BBB-01', tier: 'T5' }];
  const scenarioTags: ScenarioCoverage = {
    id: 's1',
    assert: [{ golden: 'trace.json', covers: ['vcode:V-BBB-01#trigger', 'vcode:V-BBB-01#near-miss'] }],
  };

  test('a scenario tag on a T5 code is refused and leaves the unit uncovered', () => {
    const { tags, spawned } = collectTags([scenarioTags]);
    expect(buildRows(t5, tags, spawned).find((r) => r.tier === 'T5')?.uncovered).toEqual(['vcode:V-BBB-01']);
    expect(evaluateCoverage({ inventory: t5, scenarios: [scenarioTags], baseline: { version: 1, uncovered: ['vcode:V-BBB-01'] } })).toEqual([
      's1 assertion 1: "vcode:V-BBB-01#trigger" names a T5 unit, which only an eval case can cover',
      's1 assertion 1: "vcode:V-BBB-01#near-miss" names a T5 unit, which only an eval case can cover',
    ]);
  });
});
