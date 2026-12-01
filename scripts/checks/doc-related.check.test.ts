import { describe, expect, test } from 'bun:test';
import {
  PLANNER_DOC_RELATED_MARKERS,
  evaluateDocRelatedGrounding,
  runChecks,
} from './doc-related.check.ts';

const VALID_PLANNER = [
  '3. **Analyze Codebase**: run `scripts/doc-related.ts` gated by `docs_governance.companion_files`.',
  'Output is advisory, never blocking, never auto-applied.',
].join('\n');

const VALID_CLI = [
  "import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';",
  'const flags = parseFlags(argv);',
].join('\n');

describe('evaluateDocRelatedGrounding', () => {
  test('passes when planner markers and CLI parseFlags adoption are present', () => {
    expect(evaluateDocRelatedGrounding(VALID_PLANNER, VALID_CLI)).toEqual({
      id: 'V-DOC-REL-01',
      ok: true,
    });
  });

  test('fails with ok: false when a required planner marker is removed', () => {
    for (const marker of PLANNER_DOC_RELATED_MARKERS) {
      const broken = VALID_PLANNER.replace(marker, '');
      const result = evaluateDocRelatedGrounding(broken, VALID_CLI);
      expect(result.id).toBe('V-DOC-REL-01');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain(marker);
    }
  });

  test('fails when scripts/doc-related.ts is missing', () => {
    const result = evaluateDocRelatedGrounding(VALID_PLANNER, null);
    expect(result.id).toBe('V-DOC-REL-01');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('scripts/doc-related.ts');
  });

  test('fails when scripts/doc-related.ts does not import and call parseFlags', () => {
    const result = evaluateDocRelatedGrounding(VALID_PLANNER, 'console.log(process.argv);\n');
    expect(result.id).toBe('V-DOC-REL-01');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('parseFlags');
  });
});

describe('runChecks (live tree)', () => {
  test('passes on the live tree', () => {
    const results = runChecks();
    expect(results).toEqual([{ id: 'V-DOC-REL-01', ok: true }]);
  });
});
