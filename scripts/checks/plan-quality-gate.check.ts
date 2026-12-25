import { read, type CheckResult } from './check-utils.ts';
import {
  findMissingGateMarkers,
  PLANNER_TRACK_MODULE_DIR,
  readPlannerWithTracks,
} from '../lib/check-common.ts';

// Static repo prose-grounding checks for Plan Quality Gate (`V-PLANGATE-01/02/03`).
// Pure runtime plan-section detectors live in `scripts/lib/plan-quality-gate.ts` (split out in
// issue #3425) and are invoked by the CLI wrapper `scripts/plan-quality-gate.ts` (issue #716).

// Grounding check (regression guard, same shape as design-track.check.ts's V-DESIGN-02):
// planner.md Step 8 and worker-schemas.md's Plan quality gate checks list must both still name
// the documented failing_checks and advisory values — a silent prose drop would leave this
// mechanical parity documented nowhere a reviewer can audit.
export const PLAN_QUALITY_GATE_REQUIRED_MARKERS = [
  'critical_files_exist',
  'mitigation_concrete',
  'ac_sweep_conflict',
  'ac_sweep_scope',
  'ac_facts_literal_bump',
  'touch_paths_ssot_gap',
  'member_ac_mapping',
  'plan_over_budget',
];

// Heading spelling drift guard (issue #519 gap 3): plan-template.md's actual Standard Track
// heading is "Execution Strategy & Stop Conditions" — it is literally what the planner writes
// into every generated plan file, making it the canonical spelling. planner.md's prose
// previously cited a drifted "Execution Strategy (Stop Conditions)" parenthetical instead; a
// hand-typed citation like that can drift again silently. Originally folded into V-PLANGATE-01
// to avoid touching a locked facts.ts (issue #519); split into its own V-PLANGATE-02 CheckResult
// once facts.ts unlocked (issue #534) — see checkExecutionStrategyHeadingGrounding below for why.
export const EXECUTION_STRATEGY_HEADING = 'Execution Strategy & Stop Conditions';
const STALE_EXECUTION_STRATEGY_SPELLINGS = ['Execution Strategy (Stop Conditions)'];

export const findExecutionStrategyHeadingDrift = (content: string): string[] =>
  STALE_EXECUTION_STRATEGY_SPELLINGS.filter((stale) => content.includes(stale));

// Issue #533 — Standard Track bugfix-classification symmetry: reviewer.md § Decision Record
// Audit's V-FIX-01 BLOCK branch reads the plan frontmatter's `task_type: bugfix` field regardless
// of track, but only Quick Track's own "Bugfix classification" bullet ever stamped it — a
// Standard Track bugfix plan (the multi-file/logic case where root-cause correctness carries the
// highest risk) never got the chance to carry the field, so the BLOCK could never fire there.
// Section-scoped extraction, not a whole-file `findMissingGateMarkers` call: Quick Track already
// carries this bullet's exact wording, so a whole-file check would report "present" even if
// Standard Track's own copy silently regressed. Originally folded into V-PLANGATE-01 alongside
// the heading-drift guard above (issue #533, same facts.ts-lock rationale); split into its own
// V-PLANGATE-03 CheckResult once facts.ts unlocked (issue #534) — see
// checkStandardTrackBugfixGrounding below.
const STANDARD_TRACK_START_MARKER = '### 2. Standard Track';
const STANDARD_TRACK_END_MARKER = '### 3. Skip Track';

export const extractStandardTrackSection = (content: string): string => {
  const start = content.indexOf(STANDARD_TRACK_START_MARKER);
  const end = content.indexOf(STANDARD_TRACK_END_MARKER);
  if (start === -1 || end === -1 || end <= start) return '';
  return content.slice(start, end);
};

export const STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS = [
  'Bugfix classification',
  'stamp `task_type: bugfix`',
];

// V-PLANGATE-01 (issue #459): mercure-parity marker grounding — the mechanical Plan Quality Gate
// checks must stay documented in both planner.md (where the planner performs them) and
// worker-schemas.md (where their `failing_checks` values are contracted). Same shape as
// design-track.check.ts's V-DESIGN-02: one concern, grounded across two files that must agree —
// not split further (V-KISS-01).
export const checkPlanQualityGateGrounding = (): CheckResult => {
  const plannerContent = readPlannerWithTracks();
  const schemaContent = read('src/references/worker-schemas.md');

  const errors = [
    ...findMissingGateMarkers(plannerContent, PLAN_QUALITY_GATE_REQUIRED_MARKERS).map(
      (m) => `planner.md missing "${m}"`,
    ),
    ...findMissingGateMarkers(schemaContent, PLAN_QUALITY_GATE_REQUIRED_MARKERS).map(
      (m) => `worker-schemas.md missing "${m}"`,
    ),
  ];

  if (errors.length) return { id: 'V-PLANGATE-01', ok: false, detail: errors.join('; ') };
  return { id: 'V-PLANGATE-01', ok: true };
};

// V-PLANGATE-02 (issue #519 gap 3, split out by #534): planner.md's prose citation of the
// Standard Track heading must stay the canonical spelling — see the heading-drift guard comment
// above for why this is a distinct regression class from V-PLANGATE-01's marker presence check
// (a spelling drift, not a missing marker).
export const checkExecutionStrategyHeadingGrounding = (): CheckResult => {
  const plannerContent = readPlannerWithTracks();
  const drift = findExecutionStrategyHeadingDrift(plannerContent);

  if (drift.length) {
    return {
      id: 'V-PLANGATE-02',
      ok: false,
      detail: drift
        .map(
          (stale) =>
            `planner.md uses stale heading spelling "${stale}" (canonical: "${EXECUTION_STRATEGY_HEADING}")`,
        )
        .join('; '),
    };
  }
  return { id: 'V-PLANGATE-02', ok: true };
};

// V-PLANGATE-03 (issue #533, split out by #534): planner.md's Standard Track section must carry
// the bugfix-classification stamp — see the section-scoped-extraction comment above for why this
// is a distinct regression class from V-PLANGATE-01/02 (a track-symmetry gap, not a marker
// presence or spelling concern).
export const checkStandardTrackBugfixGrounding = (): CheckResult => {
  // The module ends its file, so close it with the Skip Track stub heading that follows in planner.md.
  const moduleContent = read(`${PLANNER_TRACK_MODULE_DIR}/02-standard-track.md`);
  const standardTrackSection = extractStandardTrackSection(
    `${moduleContent}\n${STANDARD_TRACK_END_MARKER}`,
  );
  const missing = findMissingGateMarkers(
    standardTrackSection,
    STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS,
  );

  if (missing.length) {
    return {
      id: 'V-PLANGATE-03',
      ok: false,
      detail: missing
        .map(
          (m) =>
            `planner.md Standard Track section missing "${m}" (V-FIX-01 BLOCK cannot fire on Standard-track bugfixes without this stamp)`,
        )
        .join('; '),
    };
  }
  return { id: 'V-PLANGATE-03', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared
// contract (pure, no side effects, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] => [
  checkPlanQualityGateGrounding(),
  checkExecutionStrategyHeadingGrounding(),
  checkStandardTrackBugfixGrounding(),
];
