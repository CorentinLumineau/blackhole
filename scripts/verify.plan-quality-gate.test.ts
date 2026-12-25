import { describe, expect, test, spyOn } from 'bun:test';
import * as fs from 'fs';
import {
  checkExecutionStrategyHeadingGrounding,
  checkPlanQualityGateGrounding,
  checkStandardTrackBugfixGrounding,
  EXECUTION_STRATEGY_HEADING,
  extractStandardTrackSection,
  findExecutionStrategyHeadingDrift,
  PLAN_QUALITY_GATE_REQUIRED_MARKERS,
  runChecks,
  STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS,
} from './checks/plan-quality-gate.check.ts';
import { read } from './checks/check-utils.ts';
import { expectMarkersMissing, expectMarkersPresent } from './lib/marker-fixture-test.ts';

// Static repo prose-grounding tests for V-PLANGATE-01/02/03 (`scripts/checks/plan-quality-gate.check.ts`).
// Pure runtime plan-section detector tests live in `scripts/lib/plan-quality-gate.test.ts` (issue #3425).

describe('PLAN_QUALITY_GATE_REQUIRED_MARKERS grounding', () => {
  test('carries exactly the eight documented markers', () => {
    expect(PLAN_QUALITY_GATE_REQUIRED_MARKERS.length).toBe(8);
  });

  const FIXED = `
8. **Verify Quality Gate**: ...
   * **Critical-file existence** (\`critical_files_exist\`): Glob every path.
   * **Mitigation concreteness** (\`mitigation_concrete\`): scan against the word list.
   * **Sweep/retain overlap** (\`ac_sweep_conflict\`): advisory, never blocking.
   * **Unscoped sweep** (\`ac_sweep_scope\`): advisory, never blocking.
   * **Frozen count** (\`ac_facts_literal_bump\`): advisory, never blocking.
   * **Touch-Paths SSOT gaps** (\`touch_paths_ssot_gap\`): advisory, never blocking.
   * **Member criteria** (\`member_ac_mapping\`): only on a plan carrying \`## Member Criteria\`.
   * **Plan budget** (\`plan_over_budget\`): advisory, never blocking.
`;
  const STALE = `
8. **Verify Quality Gate**: Ensure all Touch-Paths are declared explicitly.
`;

  test('fixed planner.md fixture has both markers present', () => {
    expectMarkersPresent(FIXED, PLAN_QUALITY_GATE_REQUIRED_MARKERS);
  });

  test('stale (pre-#459) planner.md fixture is missing both markers', () => {
    expectMarkersMissing(STALE, PLAN_QUALITY_GATE_REQUIRED_MARKERS);
  });
});

// Issue #519 gap 3 — heading spelling drift: planner.md previously cited
// "Execution Strategy (Stop Conditions)" while plan-template.md's actual heading is
// "Execution Strategy & Stop Conditions" (the canonical form — it is literally what the
// planner writes into every Standard Track plan file). Modeled on
// PLAN_QUALITY_GATE_REQUIRED_MARKERS grounding above: fixture-in, drift-list-out.
describe('findExecutionStrategyHeadingDrift', () => {
  test('a planner.md fixture using the canonical heading has no drift', () => {
    const fixture = `Scan every bullet under \`## ${EXECUTION_STRATEGY_HEADING}\` against the word list.`;
    expect(findExecutionStrategyHeadingDrift(fixture)).toEqual([]);
  });

  test('a planner.md fixture using the stale parenthetical spelling is flagged', () => {
    const fixture = 'Scan every bullet under `## Execution Strategy (Stop Conditions)` against the word list.';
    expect(findExecutionStrategyHeadingDrift(fixture)).toEqual([
      'Execution Strategy (Stop Conditions)',
    ]);
  });

  test('a fixture with no Execution Strategy citation at all has no drift', () => {
    expect(findExecutionStrategyHeadingDrift('## Critical Files\n...\n')).toEqual([]);
  });

  test('EXECUTION_STRATEGY_HEADING matches plan-template.md\'s actual heading text', () => {
    expect(EXECUTION_STRATEGY_HEADING).toBe('Execution Strategy & Stop Conditions');
  });
});

// Issue #533 — Standard Track bugfix-classification symmetry: reviewer.md §15's V-FIX-01 BLOCK
// branch reads the plan frontmatter's `task_type: bugfix` field regardless of track, but only
// Quick Track ever stamped it (planner.md's pre-#533 § Quick Track "Bugfix classification"
// bullet had no Standard Track counterpart) — so the BLOCK could never fire on a Standard-track
// bugfix, exactly the multi-file case where root-cause correctness matters most. Section-scoped
// extraction (not a whole-file marker check) because Quick Track already carries this bullet's
// text verbatim — a whole-file `findMissingGateMarkers` call would report "present" even if
// Standard Track's own copy silently regressed.
describe('extractStandardTrackSection', () => {
  test('extracts only the text between the Standard Track and Skip Track headings', () => {
    const fixture = [
      '### 1. Quick Track',
      'quick track prose',
      '### 2. Standard Track',
      'standard track prose',
      '### 3. Skip Track',
      'skip track prose',
    ].join('\n');
    const section = extractStandardTrackSection(fixture);
    expect(section).toContain('standard track prose');
    expect(section).not.toContain('quick track prose');
    expect(section).not.toContain('skip track prose');
  });

  test('missing either boundary heading returns an empty string', () => {
    expect(extractStandardTrackSection('no headings here')).toBe('');
    expect(extractStandardTrackSection('### 2. Standard Track\nonly the start')).toBe('');
  });
});

describe('STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS grounding', () => {
  const FIXED = [
    '### 2. Standard Track',
    '*   **Bugfix classification**: ... stamp `task_type: bugfix` in the plan\'s frontmatter ...',
    '### 3. Skip Track',
  ].join('\n');
  const STALE = [
    '### 2. Standard Track',
    '*   **Objective**: Issue summary and constraints.',
    '### 3. Skip Track',
  ].join('\n');

  test('fixed planner.md fixture has both markers present in the Standard Track section', () => {
    expectMarkersPresent(extractStandardTrackSection(FIXED), STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS);
  });

  test('stale (pre-#533) planner.md fixture is missing both markers in the Standard Track section', () => {
    expectMarkersMissing(extractStandardTrackSection(STALE), STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS);
  });

  test('real planner Standard Track module carries the Bugfix classification bullet', () => {
    const section = extractStandardTrackSection(`${read('src/references/planner-tracks/02-standard-track.md')}\n### 3. Skip Track`);
    expect(section).not.toBe('');
    expectMarkersPresent(section, STANDARD_TRACK_BUGFIX_REQUIRED_MARKERS);
  });
});

// Issue #534 — split the single V-PLANGATE-01 CheckResult (which had folded in the heading-drift
// guard and the Standard Track bugfix marker check purely to avoid touching a locked facts.ts)
// into three CheckResults: V-PLANGATE-01 keeps the two-file marker-grounding concern (same shape
// as design-track.check.ts's V-DESIGN-02), V-PLANGATE-02 is the heading-spelling-drift concern,
// V-PLANGATE-03 is the Standard Track track-symmetry concern. Each is now independently
// pass/fail instead of one aggregate string conflating three unrelated regression classes — the
// same overload shape #518 had to unpick from V-TEST-09.
describe('checkPlanQualityGateGrounding() against the real src/ files', () => {
  test('returns ok: true — planner.md and worker-schemas.md both carry the required markers', () => {
    const result = checkPlanQualityGateGrounding();
    expect(result.id).toBe('V-PLANGATE-01');
    expect(result.detail ?? '').toBe('');
    expect(result.ok).toBe(true);
  });
});

describe('checkExecutionStrategyHeadingGrounding() against the real src/ files', () => {
  test('returns ok: true — planner.md uses the canonical heading spelling', () => {
    const result = checkExecutionStrategyHeadingGrounding();
    expect(result.id).toBe('V-PLANGATE-02');
    expect(result.detail ?? '').toBe('');
    expect(result.ok).toBe(true);
  });
});

describe('checkStandardTrackBugfixGrounding() against the real src/ files', () => {
  test('returns ok: true — planner.md Standard Track section carries the bugfix stamp', () => {
    const result = checkStandardTrackBugfixGrounding();
    expect(result.id).toBe('V-PLANGATE-03');
    expect(result.detail ?? '').toBe('');
    expect(result.ok).toBe(true);
  });
});

describe('runChecks()', () => {
  test('returns exactly three CheckResults, one per split concern, all passing', () => {
    const results = runChecks();
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.id)).toEqual(['V-PLANGATE-01', 'V-PLANGATE-02', 'V-PLANGATE-03']);
    expect(results.every((r) => r.ok)).toBe(true);
  });
});

describe('grounding checks refuse a planner that lost its text', () => {
  const real = fs.readFileSync.bind(fs);
  const withSources = <T>(rewrite: (rel: string, content: string) => string, run: () => T): T => {
    const spy = spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      const content = (real as (...args: unknown[]) => unknown)(file, ...rest);
      return typeof content === 'string' ? rewrite(String(file), content) : content;
    }) as typeof fs.readFileSync);
    try {
      return run();
    } finally {
      spy.mockRestore();
    }
  };
  const marker = PLAN_QUALITY_GATE_REQUIRED_MARKERS[0];

  test('a missing marker names the file that lost it', () => {
    const result = withSources((_, content) => content.replaceAll(marker, ''), checkPlanQualityGateGrounding);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain(`planner.md missing "${marker}"`);
    expect(result.detail).toContain(`worker-schemas.md missing "${marker}"`);
  });

  test('a Standard Track without the bugfix stamp is refused', () => {
    const result = withSources((_, content) => content.replaceAll('Bugfix classification', ''), checkStandardTrackBugfixGrounding);
    expect(result).toMatchObject({ id: 'V-PLANGATE-03', ok: false });
    expect(result.detail).toContain('Standard Track section missing "Bugfix classification"');
  });

  test('a stale heading spelling is named together with the canonical one', () => {
    const result = withSources((_, content) => `${content}\nExecution Strategy (Stop Conditions)`, checkExecutionStrategyHeadingGrounding);
    expect(result).toMatchObject({ id: 'V-PLANGATE-02', ok: false });
    expect(result.detail).toContain(`(canonical: "${EXECUTION_STRATEGY_HEADING}")`);
  });
});
