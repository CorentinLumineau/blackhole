import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkGroupPlan, parseGroupSize, parseIssuesSection } from './group-plan.ts';
import { PR_SIZING_DEFAULTS } from './pr-sizing.ts';

const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dir, 'fixtures', 'group-plans', name), 'utf-8');
const check = (name: string, members: number[]) => checkGroupPlan({ planText: fixture(name), members, sizing: PR_SIZING_DEFAULTS });

describe('parseIssuesSection', () => {
  test('reads one block per member with the test target of each criterion', () => {
    const blocks = parseIssuesSection(fixture('complete.md'));
    expect(blocks.map((b) => b.member)).toEqual([12, 13]);
    expect(blocks[0].criteria.map((c) => [c.index, c.test])).toEqual([
      [1, 'scripts/lib/foo.test.ts::parses the section'],
      [2, 'e2e/scenarios/gap'],
    ]);
    expect(blocks[1].criteria[0].test).toBe('scripts/bar.spec.ts');
  });

  test('a test cell that names no path is unmapped', () => {
    const blocks = parseIssuesSection(fixture('unmapped-criterion.md'));
    expect(blocks[0].criteria[1].test).toBeNull();
  });

  const targetOf = (cell: string): string | null =>
    parseIssuesSection(`## Issues\n\n### #7\n- #7.1: it works - test: ${cell}\n`)[0].criteria[0].test;

  test.each([
    'internal/parse/parse_test.go::TestHeader',
    'tests/test_empty.py::test_rejects',
    'app/header_test.py',
    'hooks/guard.bats',
    'src/a.test.tsx::renders',
    'e2e/scenarios/gap',
  ])('a test target of any language is a proof: %s', (target) => {
    expect(targetOf(`\`${target}\``)).toBe(target);
  });

  test.each(['tbd', 'internal/parse/parse.go', 'app/empty.py', 'src/spec/parser.ts', 'tests/README.md', 'tests/', 'src/a.test.ts:42'])(
    'a target that holds no test is not a proof: %s',
    (target) => {
      expect(targetOf(`\`${target}\``)).toBeNull();
    },
  );
});

describe('parseGroupSize', () => {
  test('reads the hand-written figures and ignores a non-numeric bullet', () => {
    expect(parseGroupSize(fixture('complete.md'))).toEqual({ loc: 340, files: 7, domains: 2 });
    expect(parseGroupSize('## Group Size\n- loc: lots\n- files: 3\n')).toEqual({ files: 3 });
  });
});

describe('checkGroupPlan', () => {
  test('a complete plan has no findings', () => {
    expect(check('complete.md', [12, 13])).toEqual([]);
  });

  test('a member without a block is named', () => {
    const findings = check('missing-member.md', [12, 13]);
    expect(findings).toEqual([{ code: 'missing-member', message: 'issue #13 is a group member but has no ### #13 block' }]);
  });

  test('a block for a non-member is extra', () => {
    expect(check('complete.md', [12]).map((f) => f.code)).toEqual(['extra-member']);
  });

  test('an unmapped criterion is named by its id', () => {
    const findings = check('unmapped-criterion.md', [12, 13]);
    expect(findings.map((f) => f.code)).toEqual(['unmapped-criterion']);
    expect(findings[0].message).toContain('#12.2');
  });

  test('a criterion under the wrong member or out of sequence is a bad id', () => {
    const plan = '## Issues\n### #12\n- #13.1: x - test: `a.test.ts`\n- #12.3: y - test: `a.test.ts`\n### #13\n- #13.1: z - test: `a.test.ts`\n## Group Size\n- loc: 1\n- files: 1\n- domains: 1\n';
    const findings = checkGroupPlan({ planText: plan, members: [12, 13], sizing: PR_SIZING_DEFAULTS });
    expect(findings.map((f) => f.code)).toEqual(['bad-criterion-id', 'bad-criterion-id']);
    expect(findings[0].message).toContain('#13.1');
  });

  test('a block with no criterion lists none', () => {
    const plan = '## Issues\n### #12\n### #13\n- #13.1: z - test: `a.test.ts`\n## Group Size\n- loc: 1\n- files: 1\n- domains: 1\n';
    const findings = checkGroupPlan({ planText: plan, members: [12, 13], sizing: PR_SIZING_DEFAULTS });
    expect(findings).toEqual([{ code: 'no-criteria', message: '#12 lists no criteria' }]);
  });

  test('an over-budget figure and a missing one name their keys', () => {
    const findings = check('over-budget.md', [12, 13]);
    expect(findings).toContainEqual({ code: 'over-budget', message: 'loc 9000 exceeds 600 (max_loc)' });
    expect(findings).toContainEqual({ code: 'size-missing', message: '## Group Size has no domains' });
  });

  test('hand-written files and domains must match the measure of the plan Touch-Paths', () => {
    const touch = '## Touch-Paths\n- `scripts/a.ts`, `scripts/b.ts`\n- `src/c.md`\n';
    const plan = (files: number, domains: number) =>
      `${touch}## Issues\n### #12\n- #12.1: x - test: \`a.test.ts\`\n### #13\n- #13.1: z - test: \`a.test.ts\`\n## Group Size\n- loc: 1\n- files: ${files}\n- domains: ${domains}\n`;
    const run = (files: number, domains: number) => checkGroupPlan({ planText: plan(files, domains), members: [12, 13], sizing: PR_SIZING_DEFAULTS });
    expect(run(3, 2)).toEqual([]);
    expect(run(7, 2)).toEqual([
      { code: 'size-mismatch', message: "## Group Size files 7 differs from files 3 measured on the plan's Touch-Paths" },
    ]);
    expect(run(3, 1).map((f) => f.message)).toEqual(["## Group Size domains 1 differs from domains 2 measured on the plan's Touch-Paths"]);
  });

  test('a member with a solo label is named', () => {
    const plan = '## Issues\n### #12\n- #12.1: x - test: `a.test.ts`\n### #13\n- #13.1: z - test: `a.test.ts`\n## Group Size\n- loc: 1\n- files: 1\n- domains: 1\n';
    const findings = (solo_labels: string[]) => checkGroupPlan({ planText: plan, members: [12, 13], sizing: { ...PR_SIZING_DEFAULTS, solo_labels }, labels: new Map([[13, ['release']]]) });
    expect(findings(['release'])).toEqual([{ code: 'solo-label', message: '#13 carries the label "release" of solo_labels: it needs a pull request of its own, so return this finding instead of changing the plan' }]);
    expect(findings([])).toEqual([]);
  });

  test('a path that may reach a protected zone is named, one outside is not', () => {
    const plan = '## Touch-Paths\n- `db/users.ts`\n- `src/c.md`\n## Issues\n### #12\n- #12.1: x - test: `a.test.ts`\n### #13\n- #13.1: z - test: `a.test.ts`\n## Group Size\n- loc: 1\n- files: 2\n- domains: 2\n';
    const findings = (solo_paths: string[]) => checkGroupPlan({ planText: plan, members: [12, 13], sizing: { ...PR_SIZING_DEFAULTS, solo_paths } });
    expect(findings(['db/**'])).toEqual([{ code: 'solo-path', message: 'db/users.ts may reach the protected db/**: this work needs a pull request of its own' }]);
    expect(findings(['ops/**'])).toEqual([]);
  });

  test('issues and criteria are counted from the section against max_issues and max_criteria', () => {
    const sizing = { ...PR_SIZING_DEFAULTS, max_issues: 1, max_criteria: 2 };
    const findings = checkGroupPlan({ planText: fixture('complete.md'), members: [12, 13], sizing });
    expect(findings.map((f) => f.message)).toEqual([
      'issues 2 exceeds 1 (max_issues)',
      'criteria 3 exceeds 2 (max_criteria)',
    ]);
  });

  test('a duplicate member block is rejected as extra-member even when max_issues allows more', () => {
    const plan =
      '## Issues\n### #12\n- #12.1: first - test: `a.test.ts`\n### #12\n- #12.1: second - test: `b.test.ts`\n## Group Size\n- loc: 10\n- files: 1\n- domains: 1\n';
    const findings = checkGroupPlan({ planText: plan, members: [12], sizing: { ...PR_SIZING_DEFAULTS, max_issues: 3 } });
    expect(findings).toEqual([{ code: 'extra-member', message: 'duplicate ### #12 block' }]);
  });

  test('a duplicate member block does not inflate figures.issues past max_issues', () => {
    const plan =
      '## Issues\n### #12\n- #12.1: first - test: `a.test.ts`\n### #12\n- #12.1: second - test: `b.test.ts`\n## Group Size\n- loc: 10\n- files: 1\n- domains: 1\n';
    const findings = checkGroupPlan({ planText: plan, members: [12], sizing: { ...PR_SIZING_DEFAULTS, max_issues: 1 } });
    expect(findings).toEqual([{ code: 'extra-member', message: 'duplicate ### #12 block' }]);
  });

  test('duplicate non-member and triple duplicate member blocks each report extra-member cleanly', () => {
    const plan =
      '## Issues\n### #12\n- #12.1: a - test: `a.test.ts`\n### #12\n- #12.1: b - test: `b.test.ts`\n### #12\n- #12.1: c - test: `c.test.ts`\n### #99\n- #99.1: d - test: `d.test.ts`\n### #99\n- #99.1: e - test: `e.test.ts`\n## Group Size\n- loc: 10\n- files: 1\n- domains: 1\n';
    const findings = checkGroupPlan({ planText: plan, members: [12], sizing: { ...PR_SIZING_DEFAULTS, max_issues: 2 } });
    expect(findings).toEqual([
      { code: 'extra-member', message: 'duplicate ### #12 block' },
      { code: 'extra-member', message: 'duplicate ### #12 block' },
      { code: 'extra-member', message: '### #99 is not a member of this group' },
      { code: 'extra-member', message: 'duplicate ### #99 block' },
    ]);
  });
});
