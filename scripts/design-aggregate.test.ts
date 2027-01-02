import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  aggregateDesign,
  resolveAdrAmendmentTruth,
  type AdrCitation,
  type ColumnScore,
  type ColumnWeights,
  type CriticScore,
  type DesignAggregateInput,
  type DesignFinding,
  type PrimaryDesignInput,
  type RefactoringImpactRow,
} from './design-aggregate';
import { withTempDir } from './lib/test-fixtures.ts';

// Single-column weight set (weight 100 on "Risk") — keeps weighted_total == raw score so
// dominance-percentage math in fixtures is easy to reason about and verify by hand.
const WEIGHTS: ColumnWeights = { Risk: 100 };

const scores = (a: number, b: number): Record<string, ColumnScore> => ({
  'Option A': { Risk: a },
  'Option B': { Risk: b },
});

const basePrimaryInput = (overrides: Partial<PrimaryDesignInput> = {}): PrimaryDesignInput => ({
  per_option_scores: scores(5, 3),
  refactoring_impact: [],
  ...overrides,
});

const baseCriticScore = (overrides: Partial<CriticScore> = {}): CriticScore => ({
  per_option_scores: scores(5, 3),
  findings: [],
  ...overrides,
});

const baseFinding = (overrides: Partial<DesignFinding> = {}): DesignFinding => ({
  option: 'Option A',
  tag: 'discriminating',
  severity: 'CRITICAL',
  note: 'finding',
  ...overrides,
});

const baseInput = (overrides: Partial<DesignAggregateInput> = {}): DesignAggregateInput => ({
  weights: WEIGHTS,
  primary: basePrimaryInput(),
  critics: [baseCriticScore(), baseCriticScore()],
  ...overrides,
});

describe('aggregateDesign — dominance', () => {
  test('all three scorers agree the winner dominates by more than design_dominance_delta → ready', () => {
    // margin = (5 - 3) / 5 = 40% > 30% default delta
    const result = aggregateDesign(baseInput());
    expect(result.status).toBe('ready');
    expect(result.winner).toBe('Option A');
    expect(result.reasons).toEqual([]);
  });

  test('dominance holds on 2 of 3 scorers, near-tie on the third → blocked', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [baseCriticScore(), baseCriticScore({ per_option_scores: scores(4, 4) })],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toContain('dominance');
  });

  test('tie score (0% dominance) → blocked', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ per_option_scores: scores(4, 4) }),
        critics: [
          baseCriticScore({ per_option_scores: scores(4, 4) }),
          baseCriticScore({ per_option_scores: scores(4, 4) }),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['dominance']);
    expect(result.winner).toBeNull();
  });

  test('exactly at design_dominance_delta threshold (boundary) → blocked — delta must be exceeded, not met', () => {
    // margin = (5 - 3.5) / 5 = 30% exactly == default delta 30
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ per_option_scores: scores(5, 3.5) }),
        critics: [
          baseCriticScore({ per_option_scores: scores(5, 3.5) }),
          baseCriticScore({ per_option_scores: scores(5, 3.5) }),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['dominance']);
  });

  test('a design_dominance_delta in the input is ignored: the fixed 30% margin still blocks a 20% lead', () => {
    // margin = (5 - 4) / 5 = 20%
    const scoresA = scores(5, 4);
    const input = baseInput({
      primary: basePrimaryInput({ per_option_scores: scoresA }),
      critics: [
        baseCriticScore({ per_option_scores: scoresA }),
        baseCriticScore({ per_option_scores: scoresA }),
      ],
    });

    const atDefault = aggregateDesign(input);
    expect(atDefault.status).toBe('blocked');
    expect(atDefault.reasons).toContain('dominance');

    const withLegacyDelta = aggregateDesign({ ...input, design_dominance_delta: 15 } as typeof input);
    expect(withLegacyDelta.status).toBe('blocked');
    expect(withLegacyDelta.reasons).toContain('dominance');
  });
});

describe('aggregateDesign — critic disagreement', () => {
  test('one critic ranks a different option as winner → blocked', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore(),
          baseCriticScore({ per_option_scores: scores(3, 5) }), // critic_b picks Option B
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['disagreement']);
    expect(result.winner).toBeNull();
  });
});

describe('aggregateDesign — critical findings', () => {
  test('a discriminating CRITICAL finding tagged on the winning option → blocked even when dominance and Refactoring Impact both pass', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({
            findings: [baseFinding({ option: 'Option A', tag: 'discriminating', severity: 'CRITICAL' })],
          }),
          baseCriticScore(),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['critical-finding']);
  });

  test('a domain-inherent CRITICAL finding (not discriminating) on the winner → does NOT block', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({
            findings: [baseFinding({ option: 'Option A', tag: 'domain-inherent', severity: 'CRITICAL' })],
          }),
          baseCriticScore(),
        ],
      }),
    );
    expect(result.status).toBe('ready');
    expect(result.reasons).toEqual([]);
  });

  test('a discriminating finding with severity NOTABLE (not CRITICAL) on the winner → does NOT block', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({
            findings: [baseFinding({ option: 'Option A', tag: 'discriminating', severity: 'NOTABLE' })],
          }),
          baseCriticScore(),
        ],
      }),
    );
    expect(result.status).toBe('ready');
  });

  test('a discriminating CRITICAL finding tagged on the LOSING option → does NOT block', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({
            findings: [baseFinding({ option: 'Option B', tag: 'discriminating', severity: 'CRITICAL' })],
          }),
          baseCriticScore(),
        ],
      }),
    );
    expect(result.status).toBe('ready');
  });
});

describe('aggregateDesign — refactoring impact', () => {
  const breakingRow: RefactoringImpactRow = {
    consumer: 'src/agents/orchestrator.md:90',
    classification: 'BREAKING',
    note: 'dispatch branch depends on the removed field',
  };

  test('Refactoring Impact table contains ≥1 BREAKING consumer → blocked regardless of scores', () => {
    const result = aggregateDesign(
      baseInput({ primary: basePrimaryInput({ refactoring_impact: [breakingRow] }) }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['breaking-consumer']);
  });

  test('DEPRECATION/TRANSPARENT-only refactoring impact rows do NOT block', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({
          refactoring_impact: [
            { consumer: 'a.ts:1', classification: 'DEPRECATION', note: 'migrate later' },
            { consumer: 'b.ts:2', classification: 'TRANSPARENT' },
          ],
        }),
      }),
    );
    expect(result.status).toBe('ready');
  });

  test('dominance failure AND a BREAKING row combine into two reasons, deterministic order', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({
          per_option_scores: scores(4, 4),
          refactoring_impact: [breakingRow],
        }),
        critics: [
          baseCriticScore({ per_option_scores: scores(4, 4) }),
          baseCriticScore({ per_option_scores: scores(4, 4) }),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['dominance', 'breaking-consumer']);
  });

  test('minimal BREAKING row without optional metadata still blocks with breaking-consumer', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({
          refactoring_impact: [{ classification: 'BREAKING' } as unknown as RefactoringImpactRow],
        }),
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['breaking-consumer']);
  });
});

describe('aggregateDesign — ADR citation gate (issue #775, V-ADR-06 reader)', () => {
  // has_amendment is a resolved-ground-truth field the CLI layer attaches via
  // resolveAdrAmendmentTruth (see the describe block below) — set directly here so these cases
  // exercise the pure gate logic in aggregateDesign without touching the filesystem.
  const citation = (overrides: Partial<AdrCitation> = {}): AdrCitation => ({
    adr: 'ADR-007',
    option: 'Option A',
    amendment_acknowledged: false,
    has_amendment: true,
    ...overrides,
  });

  test('primary cites an amended ADR without acknowledging it → blocked, unverified-adr-citation', () => {
    const result = aggregateDesign(
      baseInput({ primary: basePrimaryInput({ adr_citations: [citation()] }) }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['unverified-adr-citation']);
  });

  test('either critic cites an amended ADR without acknowledging it → blocked, unverified-adr-citation', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [baseCriticScore({ adr_citations: [citation()] }), baseCriticScore()],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['unverified-adr-citation']);
  });

  test('an acknowledged citation to an amended ADR does not block', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ adr_citations: [citation({ amendment_acknowledged: true })] }),
      }),
    );
    expect(result.status).toBe('ready');
    expect(result.reasons).toEqual([]);
  });

  test('a citation to a non-amended ADR never blocks, regardless of amendment_acknowledged', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({
          adr_citations: [citation({ has_amendment: false, amendment_acknowledged: false })],
        }),
      }),
    );
    expect(result.status).toBe('ready');
    expect(result.reasons).toEqual([]);
  });

  test('a malformed adr_citations[] entry is caught by validateInput as malformed-input', () => {
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-007' } as unknown as AdrCitation],
        }),
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
  });

  test('explicit adr_citations: null on primary or critic fails closed as malformed-input', () => {
    const primaryNull = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ adr_citations: null as unknown as AdrCitation[] }),
      }),
    );
    expectMalformedBlocked(primaryNull, 'primary.adr_citations');

    const criticNull = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({ adr_citations: null as unknown as AdrCitation[] }),
          baseCriticScore(),
        ],
      }),
    );
    expectMalformedBlocked(criticNull, 'critic 0');
  });

  test('absent adr_citations on both primary and critics behaves exactly as before this change', () => {
    const result = aggregateDesign(baseInput());
    expect(result.status).toBe('ready');
    expect(result.reasons).toEqual([]);
    expect(result.winner).toBe('Option A');
  });
});

describe('aggregateDesign — malformed/missing input (fail-safe default)', () => {
  test('only 1 of 2 critics returned → blocked, fail-safe default', () => {
    const result = aggregateDesign(baseInput({ critics: [baseCriticScore()] }));
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
    expect(result.scorer_results).toEqual([]);
  });

  test('a critic returned an invalid shape (findings not an array) → blocked, fail-safe default', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore(),
          { per_option_scores: scores(5, 3), findings: undefined as unknown as DesignFinding[] },
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
  });

  test('weights that do not sum to 100 → blocked, fail-safe default', () => {
    const result = aggregateDesign(baseInput({ weights: { Risk: 90 } }));
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
  });

  test('empty/zero-row trade-off matrix → blocked with a descriptive error, not a throw', () => {
    const result = aggregateDesign(
      baseInput({ primary: basePrimaryInput({ per_option_scores: {} }) }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
    expect(result.detail).toMatch(/empty|zero.?row/i);
  });

  test('single-option matrix (no runner-up to compare against) → blocked, fail-safe default', () => {
    const result = aggregateDesign(
      baseInput({ primary: basePrimaryInput({ per_option_scores: { 'Option A': { Risk: 5 } } }) }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
  });

  // Regression: a missing rubric column must never silently score as 0 — omitting one column
  // for the runner-up used to flip the verdict from blocked to ready with the wrong winner.
  test('primary omits a weights column for one option → blocked, not a silent 0 score', () => {
    const multiWeights: ColumnWeights = { Simplicity: 30, Performance: 30, Maintainability: 40 };
    const complete: Record<string, ColumnScore> = {
      'Option A': { Simplicity: 4, Performance: 4, Maintainability: 3 },
      'Option B': { Simplicity: 3, Performance: 3, Maintainability: 5 },
    };
    const missingColumn: Record<string, ColumnScore> = {
      ...complete,
      'Option B': { Simplicity: 3, Performance: 3 }, // Maintainability omitted
    };
    const result = aggregateDesign(
      baseInput({
        weights: multiWeights,
        primary: basePrimaryInput({ per_option_scores: missingColumn }),
        critics: [
          baseCriticScore({ per_option_scores: complete }),
          baseCriticScore({ per_option_scores: complete }),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
    expect(result.detail).toMatch(/Maintainability/);
  });

  test('a critic omits a weights column for one option → blocked, fail-safe default', () => {
    const multiWeights: ColumnWeights = { Simplicity: 50, Risk: 50 };
    const complete: Record<string, ColumnScore> = {
      'Option A': { Simplicity: 5, Risk: 4 },
      'Option B': { Simplicity: 3, Risk: 3 },
    };
    const result = aggregateDesign(
      baseInput({
        weights: multiWeights,
        primary: basePrimaryInput({ per_option_scores: complete }),
        critics: [
          baseCriticScore({ per_option_scores: complete }),
          baseCriticScore({
            per_option_scores: {
              ...complete,
              'Option A': { Simplicity: 5 }, // Risk omitted
            },
          }),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.reasons).toEqual(['malformed-input']);
    expect(result.detail).toMatch(/Risk/);
  });

  // Regression (#3639): a critic omitting the runner-up option in a 3-option matrix used to
  // compute dominance against a weaker third option and flip a blocked verdict to ready.
  test('a critic omits the runner-up option from a 3-option matrix → blocked, malformed-input', () => {
    const threeOptions: Record<string, ColumnScore> = {
      'Option A': { Risk: 5 },
      'Option B': { Risk: 3 },
      'Option C': { Risk: 1 },
    };
    const result = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ per_option_scores: threeOptions }),
        critics: [
          baseCriticScore({ per_option_scores: threeOptions }),
          baseCriticScore({
            per_option_scores: {
              'Option A': { Risk: 5 },
              'Option C': { Risk: 1 }, // Option B omitted
            },
          }),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.winner).toBeNull();
    expect(result.reasons).toEqual(['malformed-input']);
    expect(result.detail).toContain('critic 1');
    expect(result.detail).toContain('Option B');
  });

  test('a critic scores an extra unknown option not present in primary → blocked, malformed-input', () => {
    const result = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({
            per_option_scores: {
              'Option A': { Risk: 5 },
              'Option B': { Risk: 3 },
              'Option C': { Risk: 1 }, // not in primary
            },
          }),
          baseCriticScore(),
        ],
      }),
    );
    expect(result.status).toBe('blocked');
    expect(result.winner).toBeNull();
    expect(result.reasons).toEqual(['malformed-input']);
    expect(result.detail).toContain('critic 0');
    expect(result.detail).toContain('Option C');
  });

  test('non-plain-object (array / null) per_option_scores on primary or critic → blocked, malformed-input', () => {
    const arrayScores = [{ Risk: 5 }, { Risk: 3 }] as unknown as Record<string, ColumnScore>;

    const primaryArray = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ per_option_scores: arrayScores }),
        critics: [
          baseCriticScore({ per_option_scores: arrayScores }),
          baseCriticScore({ per_option_scores: arrayScores }),
        ],
      }),
    );
    expect(primaryArray.status).toBe('blocked');
    expect(primaryArray.reasons).toEqual(['malformed-input']);
    expect(primaryArray.detail).toContain('primary.per_option_scores');

    const primaryNull = aggregateDesign(
      baseInput({
        primary: basePrimaryInput({ per_option_scores: null as unknown as Record<string, ColumnScore> }),
      }),
    );
    expect(primaryNull.status).toBe('blocked');
    expect(primaryNull.reasons).toEqual(['malformed-input']);
    expect(primaryNull.detail).toContain('primary.per_option_scores');

    const criticArray = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore(),
          baseCriticScore({ per_option_scores: arrayScores }),
        ],
      }),
    );
    expect(criticArray.status).toBe('blocked');
    expect(criticArray.reasons).toEqual(['malformed-input']);
    expect(criticArray.detail).toContain('critic 1');

    const criticNull = aggregateDesign(
      baseInput({
        critics: [
          baseCriticScore({ per_option_scores: null as unknown as Record<string, ColumnScore> }),
          baseCriticScore(),
        ],
      }),
    );
    expect(criticNull.status).toBe('blocked');
    expect(criticNull.reasons).toEqual(['malformed-input']);
    expect(criticNull.detail).toContain('critic 0');
  });
});

describe('aggregateDesign — scorer_results shape', () => {
  test('ready verdict reports per-scorer winner and margin for primary + both critics', () => {
    const result = aggregateDesign(baseInput());
    expect(result.scorer_results).toHaveLength(3);
    expect(result.scorer_results.map((r) => r.scorer)).toEqual(['primary', 'critic_a', 'critic_b']);
    for (const r of result.scorer_results) {
      expect(r.winner).toBe('Option A');
      expect(r.margin).toBeCloseTo(40, 5);
    }
  });
});

// AMENDED_ADR / UNAMENDED_ADR fixtures mirror verify.adr-supersession.test.ts's own fixtures —
// resolveAdrAmendmentTruth is a thin CLI-layer wrapper around the same
// hasPostAcceptanceAmendmentSection export that file already tests against these bodies.
const AMENDED_ADR = `---\ntype: adr\nstatus: accepted\n---\n\n# ADR-007: Fixture\n\n## Post-acceptance amendments\n\n- 2026-09-02 — #712 reverses R3′.\n`;
const UNAMENDED_ADR = `---\ntype: adr\nstatus: accepted\n---\n\n# ADR-007: Fixture\n`;

const MALFORMED_RESOLVE_CASES: Array<[string, Record<string, unknown>, string]> = [
  ['critics containing null elements', { critics: [null, null] }, 'critic 0'],
  ['primary.adr_citations is null', { primary: { ...basePrimaryInput(), adr_citations: null } }, 'primary.adr_citations'],
  ['primary.adr_citations is a non-array', { primary: { ...basePrimaryInput(), adr_citations: 'ADR-007' } }, 'primary.adr_citations'],
  ['primary.adr_citations contains null element', { primary: { ...basePrimaryInput(), adr_citations: [null] } }, 'primary.adr_citations'],
  [
    'primary.adr_citations contains non-string adr',
    { primary: { ...basePrimaryInput(), adr_citations: [{ adr: 123, option: 'Option A', amendment_acknowledged: true }] } },
    'primary.adr_citations',
  ],
  [
    'critic has null adr_citations',
    { critics: [{ ...baseCriticScore(), adr_citations: null }, baseCriticScore()] },
    'critic 0',
  ],
  [
    'second critic has null adr_citations',
    { critics: [baseCriticScore(), { ...baseCriticScore(), adr_citations: null }] },
    'critic 1',
  ],
  [
    'critic has non-array adr_citations',
    { critics: [{ ...baseCriticScore(), adr_citations: 'ADR-007' }, baseCriticScore()] },
    'critic 0',
  ],
  [
    'critic has adr_citations containing null element',
    { critics: [baseCriticScore(), { ...baseCriticScore(), adr_citations: [null] }] },
    'critic 1',
  ],
  ['primary is an array', { primary: [] }, 'missing primary input'],
];

const NON_ARRAY_CRITICS_CASES: Array<[string, unknown]> = [
  ['object', {}],
  ['string', 'none'],
  ['number', 2],
  ['boolean', true],
  ['null', null],
];

describe('resolveAdrAmendmentTruth (CLI-layer ground-truth resolver)', () => {
  test('resolves has_amendment: true for a cited ADR carrying the amendments section', () => {
    withTempDir('design-aggregate-', (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ADR-007-fixture.md'), AMENDED_ADR);

      const input = baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-007', option: 'Option A', amendment_acknowledged: false }],
        }),
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      expect(resolved.primary.adr_citations).toEqual([
        { adr: 'ADR-007', option: 'Option A', amendment_acknowledged: false, has_amendment: true },
      ]);
    });
  });

  test('resolves has_amendment: false for a cited ADR without the amendments section', () => {
    withTempDir('design-aggregate-', (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ADR-007-fixture.md'), UNAMENDED_ADR);

      const input = baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-007', option: 'Option A', amendment_acknowledged: false }],
        }),
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      expect(resolved.primary.adr_citations?.[0].has_amendment).toBe(false);
    });
  });

  test('an unresolvable ADR reference fails open — has_amendment: false, never blocks (Design Decision 3)', () => {
    withTempDir('design-aggregate-', (dir) => {
      const input = baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-999', option: 'Option A', amendment_acknowledged: false }],
        }),
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      expect(resolved.primary.adr_citations?.[0].has_amendment).toBe(false);
      expect(aggregateDesign(resolved).status).toBe('ready');
    });
  });

  test('resolves citations on both critics independently of the primary', () => {
    withTempDir('design-aggregate-', (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ADR-007-fixture.md'), AMENDED_ADR);

      const input = baseInput({
        critics: [
          baseCriticScore({
            adr_citations: [{ adr: 'ADR-007', option: 'Option A', amendment_acknowledged: false }],
          }),
          baseCriticScore(),
        ],
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      expect(resolved.critics[0].adr_citations?.[0].has_amendment).toBe(true);
    });
  });

  // Characterization tests for the private findAdrFileByNumber lookup, exercised indirectly
  // through resolveAdrAmendmentTruth — pinned baseline before issue #903 extracts it into
  // lib/check-common.ts (must reproduce all three cases unchanged).
  test('a not-found ADR reference resolves has_amendment: false, never throws (findAdrFileByNumber characterization)', () => {
    withTempDir('design-aggregate-', (dir) => {
      const input = baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-042', option: 'Option A', amendment_acknowledged: false }],
        }),
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      expect(resolved.primary.adr_citations?.[0].has_amendment).toBe(false);
    });
  });

  test('prefix-match discriminator: ADR-007 resolves only ADR-007-foo.md, never ADR-0071-bar.md (findAdrFileByNumber characterization)', () => {
    withTempDir('design-aggregate-', (dir) => {
      fs.writeFileSync(path.join(dir, 'ADR-007-foo.md'), UNAMENDED_ADR);
      fs.writeFileSync(path.join(dir, 'ADR-0071-bar.md'), AMENDED_ADR);

      const input = baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-007', option: 'Option A', amendment_acknowledged: false }],
        }),
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      // ADR-007-foo.md (UNAMENDED_ADR) must win — a naive .startsWith(adrRef)/.includes(adrRef)
      // match would incorrectly resolve ADR-0071-bar.md (AMENDED_ADR) instead, flipping this to true.
      expect(resolved.primary.adr_citations?.[0].has_amendment).toBe(false);
    });
  });

  test('a missing decisionsDir resolves has_amendment: false, never an ENOENT throw (findAdrFileByNumber characterization)', () => {
    withTempDir('design-aggregate-', (dir) => {
      const missingDir = path.join(dir, 'does-not-exist');
      const input = baseInput({
        primary: basePrimaryInput({
          adr_citations: [{ adr: 'ADR-007', option: 'Option A', amendment_acknowledged: false }],
        }),
      });
      const resolved = resolveAdrAmendmentTruth(input, missingDir);
      expect(resolved.primary.adr_citations?.[0].has_amendment).toBe(false);
    });
  });

  test.each(MALFORMED_RESOLVE_CASES)(
    'passes malformed input through to validateInput without throwing: %s',
    (_label, overrides, expectedDetail) => {
      withTempDir('design-aggregate-', (dir) => {
        const input = baseInput(overrides as never);
        const resolved = resolveAdrAmendmentTruth(input, dir);
        expectMalformedBlocked(aggregateDesign(resolved), expectedDetail);
      });
    },
  );

  test.each(NON_ARRAY_CRITICS_CASES)(
    'passes non-array critics (%s) through to validateInput as fail-safe blocked without throwing',
    (_label, critics) => {
      withTempDir('design-aggregate-', (dir) => {
        const input = baseInput({ critics: critics as unknown as CriticScore[] });
        const resolved = resolveAdrAmendmentTruth(input, dir);
        expect(resolved.critics).toBe(critics as unknown as CriticScore[]);
        expectMalformedBlocked(aggregateDesign(resolved), 'got non-array');
      });
    },
  );

  test('passes non-string adr citation entry through unchanged without attaching has_amendment', () => {
    withTempDir('design-aggregate-', (dir) => {
      const entry = { adr: 123, option: 'Option A', amendment_acknowledged: true };
      const input = baseInput({
        primary: basePrimaryInput({ adr_citations: [entry as unknown as AdrCitation] }),
      });
      const resolved = resolveAdrAmendmentTruth(input, dir);
      expect(resolved.primary.adr_citations).toEqual([entry as unknown as AdrCitation]);
    });
  });
});

function expectMalformedBlocked(result: ReturnType<typeof aggregateDesign>, detailFragment: string): void {
  expect(result.status).toBe('blocked');
  expect(result.winner).toBeNull();
  expect(result.reasons).toEqual(['malformed-input']);
  expect(result.scorer_results).toEqual([]);
  expect(result.detail).toContain(detailFragment);
}

describe('aggregateDesign — malformed input is blocked with its reason', () => {
  const primary = (overrides: Record<string, unknown>) => ({ ...basePrimaryInput(), ...overrides });
  test.each([
    ['missing or invalid weights', { weights: [] }],
    ['weights must declare at least one column', { weights: {} }],
    ['missing primary input', { primary: null }],
    ['primary.refactoring_impact must be an array', { primary: primary({ refactoring_impact: 'none' }) }],
    ['primary.per_option_scores has a malformed column-score entry', { primary: primary({ per_option_scores: { A: { Risk: 'high' }, B: { Risk: 1 } } }) }],
  ])('%s', (reason, overrides) => {
    const result = aggregateDesign(baseInput(overrides as never));
    expect(result.status).toBe('blocked');
    expect(JSON.stringify(result)).toContain(reason);
  });
});

const MALFORMED_REFACTORING_IMPACT_CASES: Array<[string, unknown[], string]> = [
  ['null row', [null], 'primary.refactoring_impact[0]'],
  ['primitive string row', ['x'], 'primary.refactoring_impact[0]'],
  ['array row', [[]], 'primary.refactoring_impact[0]'],
  ['wrong-cased classification ("breaking")', [{ classification: 'breaking' }], 'primary.refactoring_impact[0]'],
  ['unknown classification', [{ consumer: 'a.ts:1', classification: 'UNKNOWN' }], 'primary.refactoring_impact[0]'],
  ['missing classification', [{ consumer: 'a.ts:1' }], 'primary.refactoring_impact[0]'],
  ['non-string classification', [{ consumer: 'a.ts:1', classification: 123 }], 'primary.refactoring_impact[0]'],
  ['non-string consumer', [{ consumer: 123, classification: 'TRANSPARENT' }], 'primary.refactoring_impact[0]'],
  ['non-string note', [{ consumer: 'a.ts:1', classification: 'TRANSPARENT', note: 123 }], 'primary.refactoring_impact[0]'],
  [
    'malformed row after valid row',
    [{ consumer: 'a.ts:1', classification: 'TRANSPARENT' }, { classification: 'breaking' }],
    'primary.refactoring_impact[1]',
  ],
];

describe('aggregateDesign — malformed refactoring_impact rows (#4053)', () => {
  test.each(MALFORMED_REFACTORING_IMPACT_CASES)(
    'rejects %s as malformed-input instead of crashing or returning ready',
    (_label, rows, expectedDetail) => {
      const result = aggregateDesign(
        baseInput({
          primary: basePrimaryInput({
            refactoring_impact: rows as unknown as RefactoringImpactRow[],
          }),
        }),
      );
      expectMalformedBlocked(result, expectedDetail);
    },
  );
});

describe('design-aggregate CLI', () => {
  const cli = (args: string[], stdin = '') =>
    Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dirname, 'design-aggregate.ts'), ...args], { stdin: Buffer.from(stdin), timeout: 60_000 });

  test('prints the aggregation of a well-formed input file and refuses the others (V-AUTO-01 verdict)', () => {
    withTempDir('design-aggregate-cli-', (dir) => {
      const input = path.join(dir, 'input.json');
      fs.writeFileSync(input, JSON.stringify(baseInput()));
      const ok = cli(['--input-file', input, '--repo-root', dir]);
      expect(ok.exitCode).toBe(0);
      expect(JSON.parse(ok.stdout.toString())).toEqual(aggregateDesign(baseInput()) as never);
      fs.writeFileSync(input, '{"weights":{}}');
      const bad = cli(['--input-file', input]);
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr.toString()).toContain('invalid DesignAggregateInput JSON shape');
      expect(cli([]).exitCode).toBe(1);
    });
  });

  test.each(MALFORMED_RESOLVE_CASES)(
    'returns exit 0 with fail-safe blocked JSON when %s',
    (_label, overrides, expectedDetail) => {
      withTempDir('design-aggregate-cli-', (dir) => {
        const inputPath = path.join(dir, 'input.json');
        fs.writeFileSync(inputPath, JSON.stringify(baseInput(overrides as never)));
        const res = cli(['--input-file', inputPath, '--repo-root', dir]);
        expect(res.exitCode).toBe(0);
        expectMalformedBlocked(JSON.parse(res.stdout.toString()), expectedDetail);
      });
    },
  );

  test.each(MALFORMED_REFACTORING_IMPACT_CASES)(
    'returns exit 0 with fail-safe blocked JSON for malformed refactoring_impact row: %s',
    (_label, rows, expectedDetail) => {
      withTempDir('design-aggregate-cli-', (dir) => {
        const inputPath = path.join(dir, 'input.json');
        fs.writeFileSync(
          inputPath,
          JSON.stringify(
            baseInput({
              primary: basePrimaryInput({
                refactoring_impact: rows as unknown as RefactoringImpactRow[],
              }),
            }),
          ),
        );
        const res = cli(['--input-file', inputPath, '--repo-root', dir]);
        expect(res.exitCode).toBe(0);
        expectMalformedBlocked(JSON.parse(res.stdout.toString()), expectedDetail);
      });
    },
  );
});
