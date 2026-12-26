import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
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

// Type-checked via `ts.createProgram` in the test below so drift in re-exports fails `bun test`.
export type TypeIdentityChecks = [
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
];
export const TYPE_IDENTITY_PROBE: TypeIdentityChecks = [true, true, true, true, true, true, true, true, true, true];

describe('review-types leaf module', () => {
  test('re-exports in review-aggregate.ts and eval/types.ts are type-identical to review-types.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..');
    const configPath = path.join(repoRoot, 'tsconfig.json');
    const readRes = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(readRes.error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(readRes.config, ts.sys, repoRoot);
    const selfPath = path.join(import.meta.dirname, 'review-types.test.ts');
    const program = ts.createProgram([selfPath], { ...parsed.options, noEmit: true });
    const diagnostics = ts
      .getPreEmitDiagnostics(program, program.getSourceFile(selfPath))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(diagnostics).toEqual([]);
  });

  test('review-types.ts has zero runtime imports and eval/types.ts does not import review-aggregate.ts', () => {
    const reviewTypesSource = fs.readFileSync(path.join(import.meta.dirname, 'review-types.ts'), 'utf-8');
    const importLines = reviewTypesSource
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('import '));
    expect(importLines.length).toBeGreaterThan(0);
    expect(importLines.every((l) => l.startsWith('import type '))).toBe(true);
    expect(importLines.some((l) => l.includes('review-aggregate'))).toBe(false);

    const evalTypesSource = fs.readFileSync(path.join(import.meta.dirname, 'eval', 'types.ts'), 'utf-8');
    const evalImports = evalTypesSource
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('import '));
    expect(evalImports.some((l) => l.includes('../review-types.ts'))).toBe(true);
    expect(evalImports.some((l) => l.includes('review-aggregate'))).toBe(false);
  });
});
