import { describe, expect, test } from 'bun:test';
import {
  PLANNER_DOC_RELATED_REQUIRED_MARKERS,
  findDocRelatedGroundingErrors,
} from './doc-related.check.ts';

const GOOD_PLANNER = PLANNER_DOC_RELATED_REQUIRED_MARKERS.join('\n');
const GOOD_CLI = "import { parseFlags, requireFlag } from './lib/argv-flags.ts';";

describe('findDocRelatedGroundingErrors', () => {
  test('passes when the planner names every marker and the CLI imports parseFlags', () => {
    expect(findDocRelatedGroundingErrors(GOOD_PLANNER, GOOD_CLI)).toEqual([]);
  });

  test('removing a planner marker is reported', () => {
    const stripped = GOOD_PLANNER.replace('never auto-applied', '');
    expect(findDocRelatedGroundingErrors(stripped, GOOD_CLI)).toEqual(['planner.md missing "never auto-applied"']);
  });

  test('a missing or flag-parser-less CLI is reported', () => {
    expect(findDocRelatedGroundingErrors(GOOD_PLANNER, null)).toEqual(['scripts/doc-related.ts does not exist']);
    expect(findDocRelatedGroundingErrors(GOOD_PLANNER, 'const x = 1;')).toEqual([
      'scripts/doc-related.ts does not import parseFlags from argv-flags',
    ]);
  });
});
