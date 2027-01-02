import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  GIT_CAPABLE_REVIEWER_AGENTS,
  findAuthorClosedWithoutRecheck,
  isGitCapableReviewer,
  promotionGap,
} from './review-independence.ts';
import type { LedgerFinding } from '../promote-review-artifact.ts';

const HEAD = 'abc1234';

const row = (overrides: Partial<LedgerFinding> = {}): LedgerFinding => ({
  id: 'F-00001',
  vcode: 'V-KISS-03',
  severity: 'WARN',
  phase: 'review',
  issue_ref: 6900,
  pr_ref: 6910,
  file: 'src/a.ts',
  line: 3,
  summary: 'issue',
  status: 'intentional',
  ...overrides,
});

describe('isGitCapableReviewer', () => {
  test('accepts the closed set', () => {
    expect(GIT_CAPABLE_REVIEWER_AGENTS).toEqual(['reviewer', 'blackhole:reviewer']);
    expect(isGitCapableReviewer('reviewer')).toBe(true);
    expect(isGitCapableReviewer('blackhole:reviewer')).toBe(true);
  });

  test('refuses a reviewer type outside the set and the empty string', () => {
    expect(isGitCapableReviewer('mercure:x-reviewer')).toBe(false);
    expect(isGitCapableReviewer('')).toBe(false);
    expect(isGitCapableReviewer(undefined)).toBe(false);
  });
});

describe('findAuthorClosedWithoutRecheck', () => {
  const find = (rows: LedgerFinding[]) => findAuthorClosedWithoutRecheck(rows, 6910, HEAD).map((f) => f.id);

  test('flags a WARN row closed by ruling with no recheck (the incident shape)', () => {
    expect(find([row()])).toEqual(['F-00001']);
  });

  test('flags BLOCK rows in each author-ruling status', () => {
    const rows = ['wrong', 'intentional', 'not-worth'].map((status, i) =>
      row({ id: `F-0000${i + 1}`, severity: 'BLOCK', status }),
    );
    expect(find(rows)).toEqual(['F-00001', 'F-00002', 'F-00003']);
  });

  test.each(['retracted', 'wontfix', 'accepted', 'noted'])(
    'flags legacy author-ruling status %s without independent recheck and clears it once rechecked',
    (status) => {
      expect(find([row({ severity: 'BLOCK', status })])).toEqual(['F-00001']);
      expect(find([row({ severity: 'WARN', status })])).toEqual(['F-00001']);
      const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'reviewer', head: HEAD }];
      expect(find([row({ severity: 'BLOCK', status, recheck })])).toEqual([]);
    },
  );

  test('clears a row with a closed-set, head-matching, fixed-or-confirming recheck', () => {
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'blackhole:reviewer', head: HEAD }];
    expect(find([row({ recheck })])).toEqual([]);
  });

  test('a recheck by a non-git reviewer type does not clear', () => {
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'mercure:x-reviewer', head: HEAD }];
    expect(find([row({ recheck })])).toEqual(['F-00001']);
  });

  test('a recheck at a stale head does not clear', () => {
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'reviewer', head: 'old0000' }];
    expect(find([row({ recheck })])).toEqual(['F-00001']);
  });

  test('a recheck with no head or no reviewer_agent does not clear', () => {
    expect(find([row({ recheck: [{ verdict: 'fixed', reviewer_agent: 'reviewer' }] })])).toEqual(['F-00001']);
    expect(find([row({ recheck: [{ verdict: 'fixed', head: HEAD }] })])).toEqual(['F-00001']);
  });

  test('a latest not_fixed verdict does not clear', () => {
    const recheck = [{ verdict: 'not_fixed' as const, reviewer_agent: 'reviewer', head: HEAD }];
    expect(find([row({ recheck })])).toEqual(['F-00001']);
  });

  test('#2941 a later not_fixed recheck overrides an earlier fixed one', () => {
    const at = { reviewer_agent: 'reviewer', head: HEAD };
    expect(find([row({ recheck: [{ verdict: 'fixed', ...at }, { verdict: 'not_fixed', ...at }] })])).toEqual(['F-00001']);
  });

  test('ignores INFO rows, other-PR rows and non-ruling statuses', () => {
    expect(
      find([
        row({ severity: 'INFO' }),
        row({ id: 'F-00002', pr_ref: 1 }),
        row({ id: 'F-00003', status: 'fixed-in-pr' }),
        row({ id: 'F-00004', status: 'open' }),
        row({ id: 'F-00005', status: 'deferred' }),
        row({ id: 'F-00006', status: 'fixed' }),
        row({ id: 'F-00007', status: 'archived' }),
        row({ id: 'F-00008', status: 'superseded' }),
        row({ id: 'F-00009', status: 'deferred_to_issue' }),
      ]),
    ).toEqual([]);
  });

  test('#4162 scopes by issues for pr_ref: null and folded-issue rows, clears on independent recheck, and ignores unrelated rows', () => {
    const findWithIssues = (rows: LedgerFinding[], issues: readonly number[]) =>
      findAuthorClosedWithoutRecheck(rows, 6910, HEAD, issues).map((f) => f.id);
    const recheck = [{ verdict: 'fixed' as const, reviewer_agent: 'reviewer', head: HEAD }];

    const nullPrRows = ['wrong', 'intentional', 'not-worth'].map((status, i) =>
      row({ id: `F-NULL-${i + 1}`, severity: 'BLOCK', status, pr_ref: null, issue_ref: 6900 }),
    );
    expect(findWithIssues(nullPrRows, [6900])).toEqual(['F-NULL-1', 'F-NULL-2', 'F-NULL-3']);
    expect(findWithIssues(nullPrRows.map((r) => ({ ...r, recheck })), [6900])).toEqual([]);

    const foldedRow = row({ id: 'F-FOLD', severity: 'WARN', status: 'wrong', pr_ref: 6850, issue_ref: 6800 });
    expect(findWithIssues([foldedRow], [6900, 6800])).toEqual(['F-FOLD']);
    expect(findWithIssues([{ ...foldedRow, recheck }], [6900, 6800])).toEqual([]);

    const unrelated = [
      row({ id: 'F-OTHER-NULL', pr_ref: null, issue_ref: 9999 }),
      row({ id: 'F-OTHER-PR', pr_ref: 9990, issue_ref: 9999 }),
    ];
    expect(findWithIssues(unrelated, [6900, 6800])).toEqual([]);
  });
});

test.each(['CRITICAL', 'HIGH', 'MEDIUM'])('#2959 a %s row closed by ruling needs a recheck', (severity) => {
  expect(findAuthorClosedWithoutRecheck([row({ severity })], 6910, HEAD)).toHaveLength(1);
});

describe('promotionGap', () => {
  const git = (dir: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      encoding: 'utf-8',
    }).trim();
  const commit = (dir: string, files: Record<string, string>): string => {
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'c');
    return git(dir, 'rev-parse', 'HEAD');
  };

  test('carries only across descendant heads that change carry-allowed regular files', () => {
    withTempDir('promotion-gap', (dir) => {
      git(dir, 'init', '-q');
      const reviewed = commit(dir, { 'src/a.ts': 'a' });
      const added = commit(dir, { 'documentation/investigations/note.md': '# note' });
      expect(promotionGap(dir, reviewed, added)).toBeNull();
      const modified = commit(dir, { 'documentation/investigations/note.md': '# updated' });
      expect(promotionGap(dir, added, modified)).toBeNull();
      git(dir, 'rm', '-q', 'documentation/investigations/note.md');
      git(dir, 'commit', '-q', '-m', 'delete');
      const deleted = git(dir, 'rev-parse', 'HEAD');
      expect(promotionGap(dir, modified, deleted)).toBeNull();
      expect(promotionGap(dir, added, reviewed)).toBe(`${added} is not an ancestor of ${reviewed}`);
      const code = commit(dir, { 'src/a.ts': 'b' });
      expect(promotionGap(dir, reviewed, code)).toBe(`changed since ${reviewed}: src/a.ts`);
    });
  });

  test.each([
    ['symlink deletion (120000 -> 000000)', '120000', null, 'documentation/reviews/link.md'],
    ['symlink typechange to regular file (120000 -> 100644)', '120000', '100644', 'documentation/reviews/link.md'],
    ['executable deletion (100755 -> 000000)', '100755', null, 'documentation/reviews/run.sh'],
    ['executable chmod to regular file (100755 -> 100644)', '100755', '100644', 'documentation/reviews/run.sh'],
    ['gitlink deletion (160000 -> 000000)', '160000', null, 'documentation/reviews/sub'],
    ['gitlink replacement with regular file (160000 -> 100644)', '160000', '100644', 'documentation/reviews/sub'],
  ] as const)('#3513 rejects %s under an allowed carry path', (_label, srcMode, dstMode, file) => {
    withTempDir('promotion-gap-src-mode', (dir) => {
      git(dir, 'init', '-q');
      const base = commit(dir, { 'src/a.ts': 'a' });
      const blob = git(dir, 'rev-parse', 'HEAD:src/a.ts');
      git(dir, 'update-index', '--add', '--cacheinfo', `${srcMode},${srcMode === '160000' ? base : blob},${file}`);
      git(dir, 'commit', '-q', '-m', 'add special entry');
      const reviewed = git(dir, 'rev-parse', 'HEAD');

      if (dstMode === null) {
        git(dir, 'rm', '--cached', '-q', file);
      } else {
        git(dir, 'rm', '--cached', '-q', file);
        git(dir, 'update-index', '--add', '--cacheinfo', `${dstMode},${blob},${file}`);
      }
      git(dir, 'commit', '-q', '-m', 'change special entry');
      const head = git(dir, 'rev-parse', 'HEAD');

      expect(promotionGap(dir, reviewed, head)).toBe(`changed since ${reviewed}: ${file}`);
    });
  });
});
