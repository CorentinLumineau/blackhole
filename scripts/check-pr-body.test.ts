import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { main, planIsBugfix, rootCauseRecordErrors } from './check-pr-body.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const bugfixPlan = '---\nissue: 7\ntask_type: bugfix\n---\n# Plan\n';
const featurePlan = '---\nissue: 7\ntask_type: feature\n---\n# Plan\n';
const goodBody = 'Closes #7\n\n## Root-Cause Decision Record\n- Root cause: x\n- Alternatives considered: y\n- Why this fix: z\n\n## Reuse Check\nnone\n';

describe('planIsBugfix', () => {
  test('reads task_type from frontmatter only', () => {
    expect(planIsBugfix(bugfixPlan)).toBe(true);
    expect(planIsBugfix(featurePlan)).toBe(false);
    expect(planIsBugfix('# Plan\ntask_type: bugfix\n')).toBe(false);
  });
});

describe('rootCauseRecordErrors (issue #2043)', () => {
  test('bugfix plan with no record heading is refused under V-FIX-01', () => {
    const errors = rootCauseRecordErrors('Closes #7\n\n## Reuse Check\nnone\n', bugfixPlan);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('V-FIX-01');
  });

  test('bugfix plan with a filled record passes', () => {
    expect(rootCauseRecordErrors(goodBody, bugfixPlan)).toEqual([]);
  });

  test('bugfix plan with an empty record section is refused', () => {
    const body = 'Closes #7\n\n## Root-Cause Decision Record\n\n## Reuse Check\nnone\n';
    expect(rootCauseRecordErrors(body, bugfixPlan)[0]).toContain('empty');
  });

  test('a record heading at the end of the body with no content is refused', () => {
    expect(rootCauseRecordErrors('Closes #7\n\n## Root-Cause Decision Record\n', bugfixPlan)).toHaveLength(1);
  });

  test('### sub-headings inside the record do not end the section', () => {
    const body = 'Closes #7\n\n## Root-Cause Decision Record\n### Root cause\nfoo\n### Why\nbar\n\n## Reuse Check\nnone\n';
    expect(rootCauseRecordErrors(body, bugfixPlan)).toEqual([]);
  });

  test('a record heading inside a code fence does not count', () => {
    expect(rootCauseRecordErrors('```\n## Root-Cause Decision Record\nx\n```\n', bugfixPlan)).toHaveLength(1);
  });

  test('non-bugfix plan never requires the record', () => {
    expect(rootCauseRecordErrors('Closes #7\n', featurePlan)).toEqual([]);
  });
});

describe('main', () => {
  test('exit 1 without the record, 0 with it, 2 on missing flags', () => {
    withTempDir('check-pr-body-', (dir) => {
      const plan = path.join(dir, 'plan.md');
      const body = path.join(dir, 'body.md');
      writeFileSync(plan, bugfixPlan);
      writeFileSync(body, 'Closes #7\n');
      expect(main(['--body-file', body, '--plan', plan])).toBe(1);
      writeFileSync(body, goodBody);
      expect(main(['--body-file', body, '--plan', plan])).toBe(0);
      expect(main(['--plan', plan])).toBe(2);
    });
  });

  test('exit 2 with a clear message when an input file is missing', () => {
    withTempDir('check-pr-body-', (dir) => {
      const plan = path.join(dir, 'plan.md');
      const body = path.join(dir, 'body.md');
      writeFileSync(plan, bugfixPlan);
      writeFileSync(body, goodBody);
      expect(main(['--body-file', path.join(dir, 'absent.md'), '--plan', plan])).toBe(2);
      expect(main(['--body-file', body, '--plan', path.join(dir, 'absent-plan.md')])).toBe(2);
    });
  });
});
