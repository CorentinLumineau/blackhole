// Pure coverage model for the behaviour e2e suite (ADR-053 § Coverage, V-E2E-01). The inventory
// lists units from their sources of truth; scenario assertions tag the units they cover; the
// matrix reports one row per unit kind and tier, never an overall percentage. Tag grammar and
// the unit catalog: e2e/behaviours.md. I/O lives in coverage-inputs.ts.
//
// A V-code whose primary enforcement site is the reviewer agent is judged by a model, not a script,
// so its unit sits in tier T5 (the live eval tier) and only a tag from an eval case under e2e/evals/ covers it.
//
// A script that no T2 scenario can run meaningfully (the harness itself, live, network, host or
// credentials, a scanner of this checkout, a library with no CLI) is routed by name to the tier that
// exercises it (`SCRIPT_TIER_ROUTES`) and keeps its own row: a T1 route is covered by the unit test file it
// names (`test`, default `<id>.test.ts`), never by another file that merely shares its prefix.

export const UNIT_KINDS = ['script', 'vcode', 'hook', 'transition', 'behaviour'] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

export const REVIEWER_TIER = 'T5';

export const SCRIPT_TEST_TIER = 'T1';

export type ScriptRoute = { tier: string; reason: string; test?: string };

export const SCRIPT_TIER_ROUTES: Readonly<Record<string, ScriptRoute>> = {
  build: { tier: 'T1', reason: 'the build itself; T0 `bun run verify` runs it on every PR' },
  doctor: { tier: 'T1', reason: "reads this checkout and the host's home directory" },
  e2e: { tier: 'T1', reason: 'the scenario runner, the harness itself' },
  'e2e-forge': { tier: 'T1', reason: 'the fake-forge shim the harness installs' },
  'e2e-inventory': { tier: 'T1', reason: 'the coverage inventory, the harness itself' },
  'eval-live': { tier: 'T5', reason: 'drives `claude plugin eval` against a live model' },
  'eval-record': { tier: 'T1', reason: 'its record path reads OAuth credentials, which a scenario must not reach' },
  'improvement-loop': { tier: 'T1', reason: 'measures real commits in worktrees it creates; its CLI test drives a fixture repo' },
  'improvement-loop-verify': { tier: 'T1', reason: 'measures real commits in worktrees it creates; its CLI test drives a fixture repo' },
  'install-verify': { tier: 'T1', reason: "inspects the host's installed plugin copies" },
  'issues-per-pr': { tier: 'T1', reason: 'reads merges by the clock, so any golden changes with the day' },
  'optimizer-metrics': { tier: 'T1', reason: 'reads merges and budget windows by the clock; its test drives fixture files' },
  profile: { tier: 'T1', reason: "reads the host's forge login and this session's account label" },
  'project-identity': { tier: 'T1', reason: 'a library module with no CLI to run' },
  'session-lot': { tier: 'T1', reason: 'pure config/queue reader; unit tests drive fixtures' },
  'push-recovered': { tier: 'T1', reason: 'its secret scan downloads gitleaks; its test drives a real clone, worktree and remote' },
  release: { tier: 'T1', reason: 'pushes release tags; its validateRelease is unit-tested' },
  'release-policy': { tier: 'T1', reason: "reads this checkout's git history" },
  'sync-shadcn-skill': { tier: 'T1', reason: 'fetches from the network' },
  'tree-shape': { tier: 'T1', reason: 'a library module with no CLI to run' },
  verify: { tier: 'T1', reason: 'the T0 check runner itself', test: 'verify.runner.test.ts' },
};

export const UNIT_TIER: Record<UnitKind, string> = {
  script: 'T2',
  vcode: 'T2',
  hook: 'T3',
  transition: 'T2',
  behaviour: 'T2',
};

// A unit is covered only when every case it requires is tagged: a trigger needs its near-miss,
// a deny needs its allow, so a tag pair cannot be satisfied by one-sided evidence.
const REQUIRED_CASES: Partial<Record<UnitKind, string[]>> = {
  vcode: ['trigger', 'near-miss'],
  hook: ['deny', 'allow'],
};

export type Unit = { kind: UnitKind; id: string; tier?: string; unitTested?: boolean };
export type Tag = { kind: UnitKind; id: string; case?: string; raw: string; where: string; tier?: string };
export type Assertion = { covers?: string[]; golden?: string; expect?: unknown };
export type ScenarioCoverage = {
  id: string;
  /** Set on a live-tier eval case; its tags are not subject to the one-sided pair rule. */
  tier?: string;
  covers?: unknown;
  steps?: { run?: string }[];
  assert?: Assertion[];
};
export type Baseline = { version: 1; uncovered: string[] };
export type Row = { kind: UnitKind; tier: string; total: number; covered: number; uncovered: string[] };

export const unitKey = (u: Unit): string => `${u.kind}:${u.id}`;

const unitTier = (u: Unit): string => u.tier ?? UNIT_TIER[u.kind];

export const edgeId = (from: string, to: string): string => `${from}->${to}`;

// `kind:id` or `kind:id#case`; the id of a transition contains `->`, a behaviour id contains `.`.
export const parseTag = (raw: string, where: string): Tag | null => {
  const m = /^([a-z]+):([^#\s]+)(?:#([a-z-]+))?$/.exec(raw);
  if (!m || !(UNIT_KINDS as readonly string[]).includes(m[1])) return null;
  const kind = m[1] as UnitKind;
  const required = REQUIRED_CASES[kind];
  if (required ? !m[3] || !required.includes(m[3]) : m[3] !== undefined) return null;
  return { kind, id: m[2], case: m[3], raw, where };
};

// Code cells such as `V-SOLID-01/03` or `V-KISS-01 / V-YAGNI-01` expand to one id per code.
const expandCodeCell = (cell: string): string[] => {
  const ids: string[] = [];
  let prefix = '';
  for (const token of cell.split(/\s*\/\s*/)) {
    if (/^V-[A-Z0-9]+-\d+$/.test(token)) {
      ids.push(token);
      prefix = token.replace(/\d+$/, '');
    } else if (/^\d+$/.test(token) && prefix) {
      ids.push(prefix + token);
    }
  }
  return ids;
};

const vcodeRows = (table: string): { cell: string; site: string }[] =>
  table.split('\n').flatMap((line) => {
    const m = /^\|\s*(V-[^|]*?)\s*\|[^|]*\|[^|]*\|\s*([^|]*?)\s*\|/.exec(line);
    return m ? [{ cell: m[1], site: m[2] }] : [];
  });

export const expandVcodeIds = (table: string): string[] => [...new Set(vcodeRows(table).flatMap((r) => expandCodeCell(r.cell)))];

// Reviewer-judgment codes: the row's "Primary enforcement site" begins with reviewer.md.
export const reviewerVcodeIds = (table: string): string[] => [
  ...new Set(vcodeRows(table).filter((r) => r.site.startsWith('reviewer.md')).flatMap((r) => expandCodeCell(r.cell))),
];

// Script entrypoints: top-level `scripts/*.ts` that are not tests.
export const scriptIds = (fileNames: string[]): string[] =>
  fileNames.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => f.slice(0, -3)).sort();

// Behaviour ids are the first cell of the `| id | ...` rows of e2e/behaviours.md.
export const behaviourIds = (catalog: string): string[] =>
  catalog
    .split('\n')
    .map((line) => /^\|\s*([a-z0-9-]+\.[a-z0-9.-]+)\s*\|/.exec(line)?.[1])
    .filter((id): id is string => Boolean(id));

export const buildInventory = (src: {
  scripts: string[];
  /** File names under `scripts/`; a T1 route is covered when the test file it names is among them. */
  testFiles?: string[];
  scriptRoutes?: Readonly<Record<string, ScriptRoute>>;
  vcodes: string[];
  reviewerVcodes?: string[];
  hooks: string[];
  transitions: readonly (readonly [string, string])[];
  behaviours: string[];
}): Unit[] => [
  ...src.scripts.map((id) => {
    const route = src.scriptRoutes?.[id];
    return route ? { kind: 'script' as const, id, tier: route.tier, unitTested: src.testFiles?.includes(route.test ?? `${id}.test.ts`) ?? false } : { kind: 'script' as const, id };
  }),
  ...src.vcodes.map((id) => ({ kind: 'vcode' as const, id, ...(src.reviewerVcodes?.includes(id) ? { tier: REVIEWER_TIER } : {}) })),
  ...src.hooks.map((id) => ({ kind: 'hook' as const, id })),
  ...src.transitions.map(([from, to]) => ({ kind: 'transition' as const, id: edgeId(from, to) })),
  ...src.behaviours.map((id) => ({ kind: 'behaviour' as const, id })),
];

// Tags come only from assertions: a tag on the scenario, or on an assertion with no golden and
// no expect, proves nothing and is reported instead of counted.
export const collectTags = (scenarios: ScenarioCoverage[]): { tags: Tag[]; spawned: Set<string>; problems: string[] } => {
  const tags: Tag[] = [];
  const spawned = new Set<string>();
  const problems: string[] = [];
  for (const scenario of scenarios) {
    if (scenario.covers !== undefined) {
      problems.push(`scenario ${scenario.id}: covers is set on the scenario; tag an assertion instead`);
    }
    for (const step of scenario.steps ?? []) if (step.run) spawned.add(step.run);
    (scenario.assert ?? []).forEach((assertion, i) => {
      if (!assertion.covers?.length) return;
      const where = `${scenario.id} assertion ${i + 1}`;
      if (assertion.golden === undefined && assertion.expect === undefined) {
        problems.push(`${where}: carries covers but no golden or expect, so it cannot fail`);
        return;
      }
      for (const raw of assertion.covers) {
        const tag = parseTag(raw, where);
        if (tag) tags.push(scenario.tier === undefined ? tag : { ...tag, tier: scenario.tier });
        else problems.push(`${where}: malformed tag "${raw}"`);
      }
    });
  }
  return { tags, spawned, problems };
};

const isCovered = (unit: Unit, tags: Tag[], spawned: Set<string>): boolean => {
  if (unit.kind === 'script' && spawned.has(unit.id)) return true;
  if (unit.kind === 'script' && unit.tier === SCRIPT_TEST_TIER && unit.unitTested) return true;
  const mine = tags.filter((t) => t.kind === unit.kind && t.id === unit.id && (unit.tier !== REVIEWER_TIER || t.tier === REVIEWER_TIER));
  const required = REQUIRED_CASES[unit.kind];
  return required ? required.every((c) => mine.some((t) => t.case === c)) : mine.length > 0;
};

// One row per kind and tier that holds a unit; a kind with no units keeps its default-tier row.
export const buildRows = (inventory: Unit[], tags: Tag[], spawned: Set<string>): Row[] =>
  UNIT_KINDS.flatMap((kind) => {
    const kindUnits = inventory.filter((u) => u.kind === kind);
    const tiers = [...new Set(kindUnits.map(unitTier))].sort();
    return (tiers.length ? tiers : [UNIT_TIER[kind]]).map((tier) => {
      const units = kindUnits.filter((u) => unitTier(u) === tier);
      const uncovered = units.filter((u) => !isCovered(u, tags, spawned)).map((u) => unitKey(u));
      return { kind, tier, total: units.length, covered: units.length - uncovered.length, uncovered };
    });
  });

// One line per kind x tier row; ids of uncovered units are listed by the baseline, not here.
export const formatRows = (rows: Row[]): string[] =>
  rows.map((r) => `${r.kind.padEnd(11)} ${r.tier}  ${r.covered}/${r.total} covered`);

export const baselineFromRows = (rows: Row[]): Baseline => ({
  version: 1,
  uncovered: rows.flatMap((r) => r.uncovered).sort(),
});

// Tag-quality failures: a tag naming no unit, a one-sided pair. `where` names the assertion. A
// live-tier eval case lands one half of a pair at a time, so only scenario tags are pair-checked;
// the unit stays uncovered, and in the baseline, until its other half is tagged.
const tagFailures = (inventory: Unit[], tags: Tag[]): string[] => {
  const known = new Map(inventory.map((u) => [unitKey(u), u]));
  const failures: string[] = [];
  for (const tag of tags) {
    const unit = known.get(`${tag.kind}:${tag.id}`);
    if (!unit) failures.push(`${tag.where}: dangling tag "${tag.raw}" names no ${tag.kind} unit`);
    else if (unit.tier === REVIEWER_TIER && tag.tier !== REVIEWER_TIER) {
      failures.push(`${tag.where}: "${tag.raw}" names a ${REVIEWER_TIER} unit, which only an eval case can cover`);
    }
  }
  for (const [kind, [primary, partner]] of Object.entries(REQUIRED_CASES) as [UnitKind, string[]][]) {
    const scenarioTags = tags.filter((t) => t.tier === undefined);
    const ids = new Set(scenarioTags.filter((t) => t.kind === kind).map((t) => t.id));
    for (const id of ids) {
      const cases = new Set(scenarioTags.filter((t) => t.kind === kind && t.id === id).map((t) => t.case));
      if (cases.has(primary) && !cases.has(partner)) failures.push(`${kind} ${id}: #${primary} has no #${partner} case`);
      if (!cases.has(primary) && cases.has(partner)) failures.push(`${kind} ${id}: #${partner} has no #${primary} case`);
    }
  }
  return failures;
};

// V-E2E-01 growth: the baseline may only shrink, so every entry absent from the base branch's
// baseline is a failure naming it. Enforced on PRs by scripts/pr-lint.sh, which has the base ref.
export const baselineGrowth = (base: Baseline, head: Baseline): string[] => {
  const before = new Set(base.uncovered);
  return head.uncovered.filter((key) => !before.has(key)).sort().map((key) => `baseline grew: ${key} was not in the base branch baseline`);
};

// V-E2E-01.
export const evaluateCoverage = (input: {
  inventory: Unit[];
  scenarios: ScenarioCoverage[];
  baseline: Baseline;
  scriptRoutes?: Readonly<Record<string, ScriptRoute>>;
}): string[] => {
  const { inventory, scenarios, baseline } = input;
  const scripts = new Set(inventory.filter((u) => u.kind === 'script').map((u) => u.id));
  const staleRoutes = Object.keys(input.scriptRoutes ?? {})
    .filter((id) => !scripts.has(id))
    .sort()
    .map((id) => `script route "${id}" names no script in scripts/; remove it from SCRIPT_TIER_ROUTES`);
  const { tags, spawned, problems } = collectTags(scenarios);
  const rows = buildRows(inventory, tags, spawned);
  const uncovered = new Set(rows.flatMap((r) => r.uncovered));
  const accepted = new Set(baseline.uncovered);
  const failures = [...staleRoutes, ...problems, ...tagFailures(inventory, tags)];
  for (const key of [...uncovered].sort()) {
    if (!accepted.has(key)) {
      const [kind, ...rest] = key.split(':');
      failures.push(`unmapped ${kind} ${rest.join(':')}: no covering case and not in e2e/coverage-baseline.json`);
    }
  }
  for (const key of [...accepted].sort()) {
    if (!uncovered.has(key)) failures.push(`baseline lists ${key}, which is covered or no longer a unit; remove it`);
  }
  return failures;
};
