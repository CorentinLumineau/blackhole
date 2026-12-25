import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import type {
  AggregateOutput as CliAggregateOutput,
  Finding as CliFinding,
  ParetoCandidate as CliParetoCandidate,
  RecheckEntry as CliRecheckEntry,
  ReviewerInput as CliReviewerInput,
  SlopCheck as CliSlopCheck,
  UnresolvedRecheckEntry as CliUnresolvedRecheckEntry,
  VerificationEntry as CliVerificationEntry,
} from '../review-aggregate.ts';
import type { Finding as EvalFinding, ReviewerInput as EvalReviewerInput } from './eval/types.ts';
import type {
  AggregateOutput,
  Finding,
  ParetoCandidate,
  RecheckEntry,
  ReviewerInput,
  SlopCheck,
  UnresolvedRecheckEntry,
  VerificationEntry,
} from './review-types.ts';

type AssertExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

describe('review-types leaf module', () => {
  test('re-exports in review-aggregate.ts and eval/types.ts are type-identical to review-types.ts', () => {
    const checks: [
      AssertExact<Finding, CliFinding>,
      AssertExact<Finding, EvalFinding>,
      AssertExact<ReviewerInput, CliReviewerInput>,
      AssertExact<ReviewerInput, EvalReviewerInput>,
      AssertExact<SlopCheck, CliSlopCheck>,
      AssertExact<RecheckEntry, CliRecheckEntry>,
      AssertExact<VerificationEntry, CliVerificationEntry>,
      AssertExact<UnresolvedRecheckEntry, CliUnresolvedRecheckEntry>,
      AssertExact<ParetoCandidate, CliParetoCandidate>,
      AssertExact<AggregateOutput, CliAggregateOutput>,
    ] = [true, true, true, true, true, true, true, true, true, true];
    expect(checks.every(Boolean)).toBe(true);
  });

  test('review-types.ts has zero runtime imports and eval/types.ts does not import review-aggregate.ts', () => {
    const reviewTypesSource = fs.readFileSync(path.join(import.meta.dirname, 'review-types.ts'), 'utf-8');
    const importLines = reviewTypesSource
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('import '));
    expect(importLines.length).toBeGreaterThan(0);
    expect(importLines.every((l) => l.startsWith('import type '))).toBe(true);
    expect(reviewTypesSource).not.toContain('review-aggregate');

    const evalTypesSource = fs.readFileSync(path.join(import.meta.dirname, 'eval', 'types.ts'), 'utf-8');
    expect(evalTypesSource).toContain('../review-types.ts');
    expect(evalTypesSource).not.toContain('review-aggregate');
  });
});
