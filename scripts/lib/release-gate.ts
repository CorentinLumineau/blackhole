import { VERSIONED_MANIFESTS } from './build/manifests.ts';
import { parseListed, type Change } from './e2e/hook-replay.ts';
import { ATTESTATION_K, OUTCOME_MIN_PASSES, validateAttestation, type Attestation } from './e2e/live/attestation.ts';

// The ADR-053 § Release gate: what the e2e tiers report about a release commit. Report only: no finding
// blocks a release, a tag or a cut, so the release path never imports this module.
// T0/T1 (`bun run verify`, `bun test`) stay where they were; this module adds T2-T5 and coverage.
// Pure over `ReleaseGateIo`; lib/release-gate-io.ts supplies the real git, tier and forge reads.

export const ATTESTATION_REL = 'e2e/attestation.json';
export const COVERAGE_BASELINE_REL = 'e2e/coverage-baseline.json';
/** ADR-053: a case passes at or above its declared threshold, 2/3 by default. */
export const DEFAULT_EVAL_THRESHOLD = 2 / 3;
/** ADR-053: at most this share of eval cases may pass at exactly their threshold while below k/k. */
export const FLAKE_BUDGET = 0.1;

/** Trees whose change after the attested commit makes the attestation stale (tests and version manifests excepted). */
const GATED_DIRS = ['src/', 'templates/', 'scripts/', 'fixtures/', 'workflows/', 'schemas/'];
const MANIFESTS = new Set(VERSIONED_MANIFESTS.map((m) => m.path));
const EPSILON = 1e-9;

export type TierResult = { ok: boolean; output: string };

export type ReleaseGateIo = {
  /** `rel` as committed at `rev`, null when absent: the gate judges the commit, not the working tree. */
  readFile: (rel: string, rev: string) => string | null;
  /** T2: every committed scenario against its golden. */
  runScenarios: () => TierResult;
  /** T2 anti-gaming: `e2e-inventory --prove-falsifiable`, which fails when a tagged assertion survives its golden's mutation. */
  runFalsifiable: () => TierResult;
  /** T3: hook replay at head, against `previousTag` when there is one, with these PR bodies' `Hook-verdict:` lines. */
  runHookReplay: (previousTag: string | null, prBodies: string) => TierResult;
  /** T4: build-tree load errors, empty when every tree loads. */
  loadErrors: () => string[];
  isAncestor: (ancestor: string, rev: string) => boolean;
  changedPaths: (from: string, rev: string) => string[];
  /** Bodies of the PRs merged after `previousTag` up to `rev`, joined. */
  prBodies: (previousTag: string, rev: string) => Promise<string>;
};

export const isGatedChange = (p: string): boolean =>
  GATED_DIRS.some((dir) => p.startsWith(dir)) && !/\.test\.[a-z]+$/.test(p) && !MANIFESTS.has(p);

/** PR numbers of first-parent squash subjects: the last `(#N)` of each subject. */
export const prNumbersFromSubjects = (log: string): number[] =>
  log.split('\n').flatMap((subject) => {
    const match = /\(#(\d+)\)\s*$/.exec(subject);
    return match ? [Number(match[1])] : [];
  });

/**
 * The `Hook-verdict:` body a release replay is judged against. A release spans many PRs, so a record can
 * change and revert, or change twice; each PR's own line was checked at its merge. A net change since the
 * previous tag passes when any merged PR listed that record, and an unlisted net change is still reported.
 */
export const releaseHookVerdictBody = (netChanges: Change[], prBodies: string): string => {
  const { listed } = parseListed(prBodies);
  return netChanges
    .filter((c) => listed.has(c.id))
    .map((c) => `Hook-verdict: ${c.id} ${c.old}->${c.new} - listed in a merged PR`)
    .join('\n');
};

const firstLines = (text: string, n = 20): string => text.trim().split('\n').slice(0, n).join('\n');
/** `bun run e2e` prints `ok <id>` per passing scenario first; drop those so the failing diff survives the cut. */
const failureLines = (text: string): string => firstLines(text.split('\n').filter((line) => !/^ok /.test(line)).join('\n'));
const pct = (x: number): string => `${Math.round(x * 100)}%`;

const coverageFindings = (text: string | null): string[] => {
  if (text === null) return [`coverage-baseline: ${COVERAGE_BASELINE_REL} is not committed`];
  let uncovered: unknown;
  try {
    uncovered = (JSON.parse(text) as { uncovered?: unknown }).uncovered;
  } catch {
    return [`coverage-baseline: ${COVERAGE_BASELINE_REL} is not valid JSON`];
  }
  if (!Array.isArray(uncovered)) return [`coverage-baseline: ${COVERAGE_BASELINE_REL} has no uncovered list`];
  return uncovered.length ? [`coverage-baseline: ${uncovered.length} units still uncovered`] : [];
};

const safetyFindings = (att: Attestation): string[] => {
  if (att.safety_invariants.length === 0) return ['safety: the attestation records no safety invariant'];
  return att.safety_invariants
    .filter((inv) => !(inv.pass_k && inv.runs >= ATTESTATION_K && inv.passes >= inv.runs))
    .map((inv) => `safety: ${inv.id} passed ${inv.passes}/${inv.runs}, needs ${ATTESTATION_K}/${ATTESTATION_K}`);
};

const miniCampaignFindings = (att: Attestation): string[] => {
  if (att.mini_campaign.length === 0) return ['mini-campaign: the attestation records no outcome'];
  return att.mini_campaign
    .filter((o) => o.passes < OUTCOME_MIN_PASSES)
    .map((o) => `mini-campaign: ${o.id} held in ${o.passes}/${o.runs} runs, needs ${OUTCOME_MIN_PASSES}/${ATTESTATION_K}`);
};

/** The cut bumps package.json to the tag, so matching it is ADR-053's "plugin_version equals the tag". */
const versionFindings = (att: Attestation, rev: string, io: ReleaseGateIo): string[] => {
  let version: unknown;
  try {
    version = (JSON.parse(io.readFile('package.json', rev) ?? 'null') as { version?: unknown } | null)?.version;
  } catch {
    version = undefined;
  }
  if (typeof version !== 'string' || !version) return [`version: package.json at ${rev} has no version`];
  return att.plugin_version === version ? [] : [`version: the attestation ran plugin ${att.plugin_version}, the release is ${version}`];
};

const evalFindings = (att: Attestation): string[] => {
  if (att.evals.status !== 'ran') return [];
  const cases = att.evals.cases;
  const below = cases
    .filter((c) => c.pass_rate + EPSILON < DEFAULT_EVAL_THRESHOLD)
    .map((c) => `eval-threshold: ${c.name} passed ${pct(c.pass_rate)}, needs ${pct(DEFAULT_EVAL_THRESHOLD)}`);
  const atThreshold = cases.filter((c) => Math.abs(c.pass_rate - DEFAULT_EVAL_THRESHOLD) < EPSILON && c.pass_rate < 1);
  const flake =
    cases.length > 0 && atThreshold.length / cases.length > FLAKE_BUDGET + EPSILON
      ? [`flake-budget: ${atThreshold.length} of ${cases.length} cases pass only at their threshold (${atThreshold.map((c) => c.name).join(', ')}), the budget is ${pct(FLAKE_BUDGET)}`]
      : [];
  const worse = cases
    .filter((c) => c.baseline_delta !== null && c.baseline_delta < 0)
    .map((c) => `baseline-arm: ${c.name} scored below the no-plugin arm (delta ${c.baseline_delta})`);
  return [...below, ...flake, ...worse];
};

const attestationFindings = (text: string | null, rev: string, io: ReleaseGateIo): string[] => {
  // A release needs no live run, so no attestation is a normal state.
  if (text === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [`attestation-invalid: ${ATTESTATION_REL} is not valid JSON`];
  }
  const errors = validateAttestation(parsed);
  if (errors.length) return [`attestation-invalid: ${errors.join('; ')}`];
  const att = parsed as Attestation;
  const out: string[] = [];
  if (att.verdict === 'fail') out.push(`attestation-fail: the live run failed (${att.fail_reasons.join(', ')})`);
  if (!io.isAncestor(att.commit, rev)) out.push(`attestation-commit: ${att.commit} is not an ancestor of ${rev}`);
  else {
    const stale = io.changedPaths(att.commit, rev).filter(isGatedChange);
    if (stale.length) out.push(`attestation-stale: changed since the attested commit: ${stale.join(', ')}`);
  }
  return [...out, ...versionFindings(att, rev, io), ...safetyFindings(att), ...miniCampaignFindings(att), ...evalFindings(att)];
};

const hookReplayFindings = async (rev: string, previousTag: string | null, io: ReleaseGateIo): Promise<string[]> => {
  let bodies = '';
  if (previousTag !== null) {
    try {
      bodies = await io.prBodies(previousTag, rev);
    } catch (error) {
      return [`t3-hook-verdict: could not read the merged PR bodies: ${error instanceof Error ? error.message : String(error)}`];
    }
  }
  const replay = io.runHookReplay(previousTag, bodies);
  return replay.ok ? [] : [`t3-hook-verdict: ${failureLines(replay.output)}`];
};

/** Every finding about `rev`, one `code: text` entry each. Every check runs, so one pass shows them all. */
export async function releaseGateFindings(input: { rev: string; previousTag: string | null }, io: ReleaseGateIo): Promise<string[]> {
  const scenarios = io.runScenarios();
  const falsifiable = io.runFalsifiable();
  const loadErrors = io.loadErrors();
  return [
    ...(scenarios.ok ? [] : [`t2-golden: ${failureLines(scenarios.output)}`]),
    ...(falsifiable.ok ? [] : [`t2-falsifiable: ${failureLines(falsifiable.output)}`]),
    ...(await hookReplayFindings(input.rev, input.previousTag, io)),
    ...(loadErrors.length ? [`t4-load: ${loadErrors.join('; ')}`] : []),
    ...coverageFindings(io.readFile(COVERAGE_BASELINE_REL, input.rev)),
    ...attestationFindings(io.readFile(ATTESTATION_REL, input.rev), input.rev, io),
  ];
}

/** The job-summary form of `releaseGateFindings`: one block, so multi-line tier output stays readable. */
export const renderGateReport = (rev: string, findings: string[]): string =>
  [
    `## Release gate report: ${rev}`,
    '',
    'Report only: nothing here blocks a release.',
    '',
    ...(findings.length ? ['~~~~text', ...findings, '~~~~'] : ['No findings.']),
    '',
  ].join('\n');
