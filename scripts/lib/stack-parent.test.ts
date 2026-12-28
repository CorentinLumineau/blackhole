import { describe, expect, test } from 'bun:test';
import {
  formatStackMergeOrder,
  globsMatchFiles,
  isFilePath,
  isOwnedQueueBranch,
  mayTouch,
  narrowPaths,
  pickStackParent,
  planPackageRoot,
  planTouchPaths,
  snapshotParentBranches,
  underRoot,
  stackMergeOrder,
  touchPathsOverlap,
  withDispatchPlanTouchPaths,
  withPlanTouchPaths,
} from './stack-parent.ts';

describe('mayTouch', () => {
  test.each<[string, string, boolean]>([
    ['src/secret/k.ts', 'src/secret/**', true],
    ['./src/secret/k.ts', 'src/secret/**', true],
    ['src/secret/k.ts', 'src/secret', true],
    ['src/secretary.ts', 'src/secret', false],
    ['src/a.ts', 'src/secret/**', false],
    ['src/a.ts', 'src/*.sql', false],
    ['a/migrations/1.sql', '**/migrations/**', true],
    ['a/b.ts', '**/migrations/**', false],
    ['src/**', 'src/secret/**', true],
    ['scripts/*.ts', 'src/**', false],
    ['db/migrations/**', 'db/migr*/**', true],
    ['**', 'src/**', true],
    ['src', 'src/secret/**', true],
    ['src/lib', 'src/secret/**', false],
    ['.github', '.github/workflows/**', true],
    ['apps/web', 'apps/**/migrations/*', true],
    ['db/x.sql', 'db/', true],
    ['a/migrations/1.sql', '**/migrations', true],
    ['a/secrets/k.ts', '**/secrets', true],
    ['a/secretsx/k.ts', '**/secrets', false],
    ['DB/x.ts', 'db/**', true],
    ['db/x.ts', 'DB/**', true],
    ['src/../db/a.ts', 'db/**', true],
    ['db/../src/a.ts', 'db/**', false],
    ['.', 'db/**', true],
    ['./', 'db/**', true],
  ])('%s against %s: %p', (declared, glob, expected) => {
    expect(mayTouch(declared, glob)).toBe(expected);
  });

  test('a pattern and a directory are no file path', () => {
    expect(['src/a.ts', 'src/*.ts', 'src/lib', '.github'].map(isFilePath)).toEqual([true, false, false, false]);
  });
});

describe('touchPathsOverlap', () => {
  test('nested literal prefixes overlap', () => {
    expect(touchPathsOverlap(['src/a/**'], ['src/a/b.ts'])).toBe(true);
  });
  test('disjoint prefixes do not overlap', () => {
    expect(touchPathsOverlap(['src/a/**'], ['src/ab/**'])).toBe(false);
  });
  test('a root-only wildcard overlaps nothing', () => {
    expect(touchPathsOverlap(['**'], ['docs/x.md'])).toBe(false);
  });
  test.each<[string, string, boolean]>([
    ['scripts/lib/pace-*.ts', 'scripts/lib/pace-gate.ts', true],
    ['scripts/lib/pace-gate.{ts,test.ts}', 'scripts/lib/pace-gate.ts', true],
    ['src/components/Button*', 'src/components/ButtonGroup.tsx', true],
    ['src/components/Button*', 'src/components/ButtonGroup/index.tsx', true],
    ['{src,docs}/x.ts', 'docs/x.ts', true],
    ['src*/x.ts', 'src/x.ts', true],
    ['scripts/lib/pace-*.ts', 'scripts/lib', true],
    ['scripts/lib/pace-*', 'scripts/lib/pace-gate*', true],
    ['app/[id]/page.tsx', 'app/[id]/page.tsx', true],
    ['[id]/page.tsx', '[id]/page.tsx', true],
    ['*.md', '*.md', true],
    ['*.md', 'README.md', true],
    ['README*', 'README.md', true],
    ['package*.json', 'package.json', true],
    ['*.md', 'docs/x.md', false],
    ['src/' + '{a,b}'.repeat(10), 'lib/x', true],
    ['scripts/lib/pace-*.ts', 'scripts/lib/wave-plan.ts', false],
    ['scripts/lib/pace-*.ts', 'scripts/lib/wave-*.ts', false],
    ['scripts/lib/*.ts', 'scripts/lib/*.md', false],
    ['scripts/lib/pace-gate.{ts,test.ts}', 'scripts/lib/wave-plan.{ts,test.ts}', false],
    ['src/a', 'src/ab', false],
  ])('#2938 %s vs %s: %p, in either order', (a, b, expected) => {
    expect(touchPathsOverlap([a], [b])).toBe(expected);
    expect(touchPathsOverlap([b], [a])).toBe(expected);
  });
});

describe('globsMatchFiles', () => {
  test('a glob matches only concrete files it covers', () => {
    expect(globsMatchFiles(['src/a/*.ts'], ['src/a/x.ts'])).toBe(true);
    expect(globsMatchFiles(['src/a/*.ts'], ['src/a/x.md'])).toBe(false);
  });

  test('a path that names a directory covers the files below it, with or without the trailing slash', () => {
    for (const dir of ['src/a', 'src/a/']) {
      expect(globsMatchFiles([dir], ['src/a/b/x.ts'])).toBe(true);
      expect(globsMatchFiles([dir], ['src/ab/x.ts', 'lib/src/a/x.ts'])).toBe(false);
    }
    expect(globsMatchFiles(['src/a/x.ts'], ['src/a/x.ts'])).toBe(true);
  });

  test.each([
    ['app/[id]/page.tsx', 'app/[id]/page.tsx', true],
    ['app/[id]', 'app/[id]/page.tsx', true],
    ['app/[id]/**', 'app/[id]/page.tsx', true],
    ['app/[...slug]/{page,layout}.tsx', 'app/[...slug]/layout.tsx', true],
    ['app/[id]/**', 'app/i/page.tsx', true],
    ['app/[id]/*.tsx', 'app/[slug]/page.tsx', false],
  ])('a bracket names a dynamic route, or is a character class: %s and %s give %p', (glob, file, expected) => {
    expect(globsMatchFiles([glob], [file])).toBe(expected);
  });
});

describe('a route folder in brackets', () => {
  const route = 'app/[id]/page.tsx';

  test('names one narrowed file', () => {
    expect(isFilePath(route)).toBe(true);
    expect(narrowPaths([route])).toBe(true);
  });

  test('overlaps itself and a pattern that covers it, not another route', () => {
    expect(touchPathsOverlap([route], ['app/[id]/**'])).toBe(true);
    expect(touchPathsOverlap([route], ['app/*/page.tsx'])).toBe(true);
    expect(touchPathsOverlap([route], ['app/[slug]/page.tsx'])).toBe(false);
  });

  test('is reached by a configured pattern that names it, and a character class in such a pattern still counts', () => {
    expect(mayTouch(route, 'app/[id]/*.tsx')).toBe(true);
    expect(mayTouch('db/v1.sql', 'db/v[0-9].sql')).toBe(true);
  });

  test('stacks on the open pull request that changes it', () => {
    const issues = {
      '10': { status: 'in-flight', pr: 100, touch_paths: [route] },
      '11': { status: 'ready', pr: null, touch_paths: [route] },
    };
    expect(pickStackParent(issues, 11, { parentFiles: { '10': [route] } })?.parent).toBe(10);
    expect(pickStackParent(issues, 11)?.parent).toBe(10);
  });
});

describe('pickStackParent', () => {
  const base = {
    '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/**'] },
    '11': { status: 'ready', pr: null, touch_paths: ['src/a/x.ts'] },
  };
  test('stacks on the open-PR overlapping issue', () => {
    expect(pickStackParent(base, 11)).toEqual({
      parent: 10,
      parentBranch: 'blackhole/issue-10',
      parentPr: 100,
      issueLinkKeyword: 'Part of',
    });
  });
  test('ignores merged parents and issues without a PR', () => {
    expect(pickStackParent({ ...base, '10': { ...base['10'], status: 'merged' } }, 11)).toBeNull();
    expect(pickStackParent({ ...base, '10': { ...base['10'], pr: null } }, 11)).toBeNull();
  });
  test('does not restack or form a cycle', () => {
    expect(pickStackParent({ ...base, '11': { ...base['11'], stacked_on: 5 } }, 11)).toBeNull();
    expect(pickStackParent({ ...base, '10': { ...base['10'], stacked_on: 11 } }, 11)).toBeNull();
  });
  test('A->B->C: the third overlapping issue stacks on the chain tip', () => {
    const q = {
      ...base,
      '11': { status: 'in-flight', pr: 101, touch_paths: ['src/a/x.ts'], stacked_on: 10 },
      '12': { status: 'ready', touch_paths: ['src/a/y.ts'] },
    };
    expect(pickStackParent(q, 12)?.parent).toBe(11);
  });
  test('build-output touch_paths stack only in the repo that owns the build', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['skills/blackhole/**', 'src/a.ts'] },
      '11': { status: 'ready', touch_paths: ['skills/blackhole/x.md'] },
    };
    expect(pickStackParent(q, 11)?.parent).toBe(10);
    expect(pickStackParent(q, 11, { buildOutput: true })).toBeNull();
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['skills/blackhole/x.md'] }, buildOutput: true })).toBeNull();
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['skills/blackhole/x.md'] } })?.parent).toBe(10);
  });
  test('default touch_paths never stack', () => {
    const d = ['src/**', 'scripts/**'];
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: d },
      '11': { status: 'ready', touch_paths: d },
    };
    expect(pickStackParent(q, 11, { defaultTouchPaths: d })).toBeNull();
    expect(pickStackParent({ ...q, '11': { status: 'ready', touch_paths: ['**'] } }, 11)).toBeNull();
  });
  test('narrowed overlap stacks, narrowed disjoint pair does not', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/**'] },
      '11': { status: 'ready', touch_paths: ['src/a/x.ts'] },
      '12': { status: 'ready', touch_paths: ['src/b/x.ts'] },
    };
    const o = { defaultTouchPaths: ['src/**'] };
    expect(pickStackParent(q, 11, o)?.parent).toBe(10);
    expect(pickStackParent(q, 12, o)).toBeNull();
  });
  test('parent PR changed files take precedence over declared globs', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/**'] },
      '11': { status: 'ready', touch_paths: ['src/a/x.ts'] },
    };
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['docs/z.md'] } })).toBeNull();
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['src/a/x.ts'] } })?.parent).toBe(10);
  });
  test('a parent that only adds rows to an append-only index is no overlap; any other shared file still is', () => {
    const IDX = 'documentation/decisions/INDEX.md';
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: [IDX] },
      '11': { status: 'ready', touch_paths: [IDX, 'documentation/decisions/ADR-070.md'] },
    };
    const parentFiles = { '10': [IDX] };
    expect(pickStackParent(q, 11, { parentFiles })?.parent).toBe(10);
    expect(pickStackParent(q, 11, { parentFiles, pureAdditions: { '10': [IDX] } })).toBeNull();
    expect(pickStackParent(q, 11, { parentFiles: { '10': [IDX, 'documentation/decisions/ADR-070.md'] }, pureAdditions: { '10': [IDX] } })?.parent).toBe(10);
  });
  test('each default or broad glob is dropped individually from a mixed list', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/x.ts'] },
      '11': { status: 'ready', touch_paths: ['src/a/x.ts', 'src/**', 'scripts/**'] },
      '12': { status: 'ready', touch_paths: ['src/**', 'scripts/**'] },
    };
    const o = { defaultTouchPaths: ['src/**', 'scripts/**'] };
    expect(pickStackParent(q, 11, o)?.parent).toBe(10);
    expect(pickStackParent(q, 12, o)).toBeNull();
  });
  test('broad globs are unknown even when no defaults are supplied', () => {
    for (const g of ['src/**', 'scripts/**', '**', '*.md']) {
      const q = {
        '10': { status: 'in-flight', pr: 100, touch_paths: [g] },
        '11': { status: 'ready', touch_paths: [g] },
      };
      expect(pickStackParent(q, 11)).toBeNull();
    }
  });
  test('an empty parentFiles list is unknown and falls back to the parent narrowed touch_paths', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/**'] },
      '11': { status: 'ready', touch_paths: ['src/a/x.ts'] },
    };
    expect(pickStackParent(q, 11, { parentFiles: { '10': [] } })?.parent).toBe(10);
  });
  test('a child glob must match a concrete parent file, not just share a prefix', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/**'] },
      '11': { status: 'ready', touch_paths: ['src/a/*.ts'] },
    };
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['src/a/x.md'] } })).toBeNull();
  });
  test('a touch path that names a directory stacks on the open PR changing a file below it', () => {
    for (const dir of ['scripts/lib/gate', 'scripts/lib/gate/']) {
      const issues = { '1': { pr: 10, touch_paths: ['scripts/lib/gate/x.ts'] }, '2': { touch_paths: [dir] } };
      expect(pickStackParent(issues, 2, { parentFiles: { '1': ['scripts/lib/gate/x.ts'] } })?.parent).toBe(1);
      expect(pickStackParent(issues, 2, { parentFiles: { '1': ['scripts/lib/gateway.ts'] } })).toBeNull();
    }
  });

  test('#1303 a parent PR changing only documentation/INDEX.md is a known no-overlap', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['documentation/INDEX.md'] },
      '11': { status: 'ready', touch_paths: ['documentation/INDEX.md', 'scripts/x.ts'] },
    };
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['documentation/INDEX.md'] } })).toBeNull();
  });
  test('#1303 touch_paths sharing only documentation/INDEX.md do not stack', () => {
    const q = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['documentation/INDEX.md'] },
      '11': { status: 'ready', touch_paths: ['documentation/INDEX.md', 'scripts/x.ts'] },
    };
    expect(pickStackParent(q, 11)).toBeNull();
  });
});

describe('stackMergeOrder', () => {
  const pr = (n: number, extra: Record<string, unknown> = {}) => ({ [String(n)]: { status: 'in-flight', pr: n + 1000, ...extra } });
  const fmt = (issues: Record<string, never>) => stackMergeOrder(issues).map(formatStackMergeOrder);

  test('linear chain', () => {
    const issues = { ...pr(1), ...pr(2, { stacked_on: 1 }), ...pr(3, { stacked_on: 2 }) } as never;
    expect(fmt(issues)).toEqual(['merge #1, then #2 (stacked on #1), then #3 (stacked on #2)']);
  });
  test('branching: lowest-numbered child first, depth-first', () => {
    const issues = { ...pr(1), ...pr(5, { stacked_on: 1 }), ...pr(2, { stacked_on: 1 }), ...pr(3, { stacked_on: 2 }) } as never;
    expect(fmt(issues)).toEqual([
      'merge #1, then #2 (stacked on #1), then #3 (stacked on #2), then #5 (stacked on #1)',
    ]);
  });
  test('independent PRs are not listed', () => {
    expect(stackMergeOrder({ ...pr(1), ...pr(2) } as never)).toEqual([]);
  });
  test('merged parent is dropped; child heads the remaining stack', () => {
    const issues = {
      '1': { status: 'merged', pr: 1001 },
      ...pr(2, { stacked_on: 1 }),
      ...pr(3, { stacked_on: 2 }),
    } as never;
    expect(fmt(issues)).toEqual(['merge #2, then #3 (stacked on #2)']);
  });
  test('empty queue yields no stacks', () => {
    expect(stackMergeOrder({})).toEqual([]);
  });
});

describe('pickStackParent with a broad child glob', () => {
  const q = {
    '10': { status: 'in-flight', pr: 100, touch_paths: ['src/**'] },
    '11': { status: 'ready', touch_paths: ['src/**'] },
  };
  test('stacks when it matches the parent PR real changed files', () => {
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['src/a/x.ts'] } })?.parent).toBe(10);
  });
  test('does not stack when the real changed files lie elsewhere', () => {
    expect(pickStackParent(q, 11, { parentFiles: { '10': ['docs/x.md'] } })).toBeNull();
  });
  test('does not stack on declared globs alone', () => {
    expect(pickStackParent(q, 11)).toBeNull();
  });
  test('prefixless globs and defaults stay unknown against concrete files', () => {
    for (const g of ['**', '*.md']) {
      const p = { ...q, '11': { status: 'ready', touch_paths: [g] } };
      expect(pickStackParent(p, 11, { parentFiles: { '10': ['a.md'] } })).toBeNull();
    }
    expect(
      pickStackParent(q, 11, { parentFiles: { '10': ['src/a/x.ts'] }, defaultTouchPaths: ['src/**'] }),
    ).toBeNull();
  });
});

describe('stacked_on_pr edges (restack from a PR number)', () => {
  const q = {
    '7': { status: 'in-flight', pr: 70, touch_paths: ['src/a/**'] },
    '9': { status: 'in-flight', pr: 90, touch_paths: ['src/a/**'], stacked_on_pr: 70 },
  };
  test('stackMergeOrder sees the child of a stacked_on_pr edge', () => {
    expect(stackMergeOrder(q).map(formatStackMergeOrder)).toEqual(['merge #7, then #9 (stacked on #7)']);
  });
  test('pickStackParent does not stack an issue that already has a stacked_on_pr edge', () => {
    expect(pickStackParent(q, 9, { parentFiles: { '7': ['src/a/x.ts'] } })).toBeNull();
  });
});

describe('plan Touch-Paths replace the queue default globs', () => {
  const plan = [
    '# Plan for #1376',
    '',
    '## Touch-Paths',
    '',
    '- `scripts/lib/foo.test.ts`',
    '- `scripts/lib/foo.test.ts` (again)',
    '',
    '## Task Steps',
    '',
    '- edit `src/agents/planner.md`',
  ].join('\n');

  test('planTouchPaths reads only the Touch-Paths section', () => {
    expect(planTouchPaths(plan)).toEqual(['scripts/lib/foo.test.ts']);
  });
  test('a Not touched glob does not make an unrelated open PR the parent', () => {
    const excluding = '## Touch-Paths\n\n- `scripts/lib/foo.ts`\n- Not touched: `src/references/*.md`\n';
    expect(planTouchPaths(excluding)).toEqual(['scripts/lib/foo.ts']);
    const queue = {
      '10': { status: 'in-flight', pr: 100 },
      '11': { status: 'in-flight', pr: 110 },
      '12': { status: 'ready', pr: null },
    };
    const planned = withPlanTouchPaths(queue, (n) => (n === 12 ? excluding : null));
    const files = { '10': ['src/references/x.md'], '11': ['scripts/lib/foo.ts'] };
    expect(pickStackParent(planned, 12, { parentFiles: files })?.parent).toBe(11);
  });
  test('planTouchPaths is empty for a plan without the section', () => {
    expect(planTouchPaths('# Plan\n\n## Objective\n\n- `src/a.ts`\n')).toEqual([]);
  });

  // Defaults `src/**`, `scripts/**`, `fixtures/**` overlap the open PR; the plan's one file does not.
  const q = {
    '1381': { status: 'in-flight', pr: 1385, touch_paths: ['scripts/lib/bar.ts'] },
    '1376': { status: 'ready', pr: null, touch_paths: ['src/**', 'scripts/**', 'fixtures/**'] },
  };
  const parentFiles = { '1381': ['scripts/lib/bar.ts', 'src/references/x.md'] };

  test('without the plan the default globs name an unrelated open PR as parent', () => {
    expect(pickStackParent(q, 1376, { parentFiles })?.parent).toBe(1381);
  });
  test('with the plan applied, the unrelated open PR is not a parent', () => {
    const planned = withPlanTouchPaths(q, (n) => (n === 1376 ? plan : null));
    expect(planned['1376']!.touch_paths).toEqual(['scripts/lib/foo.test.ts']);
    expect(planned['1381']!.touch_paths).toEqual(['scripts/lib/bar.ts']);
    expect(pickStackParent(planned, 1376, { parentFiles })).toBeNull();
  });
  test('a plan with no Touch-Paths keeps the queue touch_paths', () => {
    const planned = withPlanTouchPaths(q, () => '# Plan\n');
    expect(planned['1376']!.touch_paths).toEqual(['src/**', 'scripts/**', 'fixtures/**']);
  });
});

describe('plan Scope Amendments and heading match', () => {
  const amended = [
    '## Touch-Paths',
    '',
    '- `scripts/lib/foo.test.ts`',
    '- `scripts/lib/old.ts`',
    '',
    '## Scope Amendments',
    '',
    '- 2026-11-23 — widen — `scripts/lib/bar.ts` — needed for the fix',
    '- 2026-11-23 — narrow — `scripts/lib/old.ts` — out of scope',
  ].join('\n');

  test('widen adds a path and narrow drops one', () => {
    expect(planTouchPaths(amended)).toEqual(['scripts/lib/foo.test.ts', 'scripts/lib/bar.ts']);
  });
  test('a widened path stacks on the open PR touching it', () => {
    const q = {
      '1381': { status: 'in-flight', pr: 1385 },
      '1376': { status: 'ready', pr: null, touch_paths: ['src/**', 'scripts/**', 'fixtures/**'] },
    };
    const planned = withPlanTouchPaths(q, (n) => (n === 1376 ? amended : null));
    expect(pickStackParent(planned, 1376, { parentFiles: { '1381': ['scripts/lib/bar.ts'] } })?.parent).toBe(1381);
  });
  test('a Touch-Paths Completeness Advisory heading is not the Touch-Paths section', () => {
    expect(planTouchPaths('## Touch-Paths Completeness Advisory\n\n- `scripts/lib/build/facts.ts`\n')).toEqual([]);
  });
});

describe('plan package_root prefixes sub-package Touch-Paths (#1462)', () => {
  const pkgPlan = [
    '---',
    'issue: #1462',
    'package_root: apps/invest',
    '---',
    '',
    '## Touch-Paths',
    '',
    '- `lib/foo.ts`',
    '- `apps/invest/lib/already.ts`',
    '- `app/**/page.tsx`',
    '',
    '## Scope Amendments',
    '',
    '- 2026-11-23 — widen — `lib/bar.ts` — needed for the fix',
  ].join('\n');

  test('each path is joined to package_root unless already under it', () => {
    expect(planTouchPaths(pkgPlan)).toEqual([
      'apps/invest/lib/foo.ts',
      'apps/invest/lib/already.ts',
      'apps/invest/app/**/page.tsx',
      'apps/invest/lib/bar.ts',
    ]);
  });
  test('a quoted root with a trailing slash, or ./, is normalized', () => {
    expect(planTouchPaths(pkgPlan.replace('package_root: apps/invest', 'package_root: "./apps/invest/"'))[0]).toBe(
      'apps/invest/lib/foo.ts',
    );
  });
  test('an absent, null, empty or "." package_root leaves paths repo-relative', () => {
    for (const v of ['null', '', '.', '~']) {
      expect(planTouchPaths(pkgPlan.replace('package_root: apps/invest', `package_root: ${v}`))[0]).toBe('lib/foo.ts');
    }
    expect(planTouchPaths(pkgPlan.replace('package_root: apps/invest\n', ''))[0]).toBe('lib/foo.ts');
  });
  test('a sub-package path stacks on the open PR changing the repo-relative file', () => {
    const q = {
      '1381': { status: 'in-flight', pr: 1385 },
      '1376': { status: 'ready', pr: null, touch_paths: ['src/**'] },
    };
    const planned = withPlanTouchPaths(q, (n) => (n === 1376 ? pkgPlan : null));
    expect(pickStackParent(planned, 1376, { parentFiles: { '1381': ['apps/invest/lib/foo.ts'] } })?.parent).toBe(1381);
    // The same relative path in another package is not an overlap.
    expect(pickStackParent(planned, 1376, { parentFiles: { '1381': ['lib/foo.ts'] } })).toBeNull();
  });
});

describe('underRoot resolves one plan path (#1462 review)', () => {
  test('joins a package-relative path and normalizes it', () => {
    expect(underRoot('apps/invest', 'lib/foo.ts')).toBe('apps/invest/lib/foo.ts');
    expect(underRoot('apps/invest', 'lib//x/../foo.ts')).toBe('apps/invest/lib/foo.ts');
  });
  test('ignores a leading ./', () => {
    expect(underRoot('apps/invest', './lib/foo.ts')).toBe('apps/invest/lib/foo.ts');
    expect(underRoot('', './lib/foo.ts')).toBe('lib/foo.ts');
  });
  test('a path equal to or under the root is kept', () => {
    expect(underRoot('apps/invest', 'apps/invest')).toBe('apps/invest');
    expect(underRoot('apps/invest', 'apps/invest/lib/foo.ts')).toBe('apps/invest/lib/foo.ts');
  });
  test('a leading / is an explicit repo-root path: slash dropped, root not joined', () => {
    expect(underRoot('apps/invest', '/.github/workflows/ci.yml')).toBe('.github/workflows/ci.yml');
    expect(underRoot('', '/docs/a.md')).toBe('docs/a.md');
  });
});

describe('planPackageRoot rejects a non-directory value (#1462 review)', () => {
  const withRoot = (v: string) => `---\npackage_root: ${v}\n---\n`;
  test('the literal template placeholder is no root', () => {
    expect(planPackageRoot(withRoot('<repo-relative dir> | null  # monorepo sub-package'))).toBe('');
  });
  test('absolute, .. and whitespace roots are no root', () => {
    for (const v of ['/apps/invest', '../outside', 'apps/../x', '"apps/my pkg"', 'a|b']) {
      expect(planPackageRoot(withRoot(v))).toBe('');
    }
  });
  test('a plain directory is kept', () => {
    expect(planPackageRoot(withRoot('apps/invest'))).toBe('apps/invest');
  });
});

describe('Scope Amendments apply after the package_root join (#1462 review)', () => {
  const plan = (amendments: string[]) =>
    [
      '---',
      'package_root: apps/invest',
      '---',
      '',
      '## Touch-Paths',
      '',
      '- `lib/foo.ts`',
      '- `lib/old.ts`',
      '- `lib/gone.ts`',
      '- `/.github/workflows/ci.yml`',
      '',
      '## Scope Amendments',
      '',
      ...amendments,
    ].join('\n');
  test('a narrow in package- or repo-relative form drops the joined path', () => {
    expect(
      planTouchPaths(
        plan([
          '- 2026-11-23 — narrow — `lib/old.ts` — package form',
          '- 2026-11-23 — narrow — `apps/invest/lib/gone.ts` — repo form',
        ]),
      ),
    ).toEqual(['apps/invest/lib/foo.ts', '.github/workflows/ci.yml']);
  });
  test('a widen marked repo-root lands outside the package', () => {
    expect(planTouchPaths(plan(['- 2026-11-23 — widen — `/docs/guide.md` — doc'])).at(-1)).toBe('docs/guide.md');
  });
  test('a widen already in repo form is not duplicated', () => {
    const paths = planTouchPaths(plan(['- 2026-11-23 — widen — `apps/invest/lib/foo.ts` — same file']));
    expect(paths.filter((p) => p === 'apps/invest/lib/foo.ts')).toHaveLength(1);
  });
});

describe('a plan path normalizing above the repo root is dropped (#1462 review)', () => {
  test('underRoot returns null and planTouchPaths omits it', () => {
    expect(underRoot('apps/invest', '../../../etc/x')).toBeNull();
    expect(underRoot('', '../x.ts')).toBeNull();
    expect(planTouchPaths('---\npackage_root: apps/invest\n---\n## Touch-Paths\n- `lib/a.ts`\n- `../../../etc/x.ts`\n')).toEqual([
      'apps/invest/lib/a.ts',
    ]);
  });
});

describe('lane-prefixed and PR headRefName stack parent resolution (#2096)', () => {
  test('pickStackParent prefers parentBranches[parent] over label lane and default', () => {
    const q = {
      '2065': { status: 'in-flight', pr: 2067, labels: ['in-progress:cursor'], touch_paths: ['scripts/a.ts'] },
      '2070': { status: 'ready', pr: null, touch_paths: ['scripts/a.ts'] },
    };
    expect(pickStackParent(q, 2070, { parentBranches: { '2065': 'antigravity/issue-2065' } })).toEqual({
      parent: 2065,
      parentBranch: 'antigravity/issue-2065',
      parentPr: 2067,
      issueLinkKeyword: 'Part of',
    });
    expect(pickStackParent(q, 2070, { parentBranches: { '2065': 'antigravity/issue-2065-slug' } })?.parentBranch).toBe(
      'antigravity/issue-2065-slug',
    );
  });

  test('pickStackParent falls back to unique laneOfLabel when parentBranches omits parent', () => {
    const q = {
      '2065': { status: 'in-flight', pr: 2067, labels: ['blackhole/backlog', 'in-progress:antigravity'], touch_paths: ['scripts/a.ts'] },
      '2066': { status: 'in-flight', pr: 2068, labels: ['agent:codex'], touch_paths: ['scripts/b.ts'] },
      '2070': { status: 'ready', pr: null, touch_paths: ['scripts/a.ts'] },
      '2071': { status: 'ready', pr: null, touch_paths: ['scripts/b.ts'] },
    };
    expect(pickStackParent(q, 2070)?.parentBranch).toBe('antigravity/issue-2065');
    expect(pickStackParent(q, 2071)?.parentBranch).toBe('codex/issue-2066');
  });

  test('pickStackParent falls back to blackhole/issue-N on empty parentBranches or ambiguous/absent lane labels', () => {
    const q = {
      '2065': { status: 'in-flight', pr: 2067, labels: ['in-progress:antigravity', 'in-progress:cursor'], touch_paths: ['scripts/a.ts'] },
      '2070': { status: 'ready', pr: null, touch_paths: ['scripts/a.ts'] },
    };
    expect(pickStackParent(q, 2070, { parentBranches: { '2065': '' } })?.parentBranch).toBe('blackhole/issue-2065');
  });

  test('snapshotParentBranches extracts open PR headRefName keyed by queue issue ID', () => {
    const issues = {
      '2065': { status: 'in-flight', pr: 2067 },
      '2066': { pr: 2068 },
      '2069': { status: 'merged', pr: 2069 },
      '2070': { status: 'ready', pr: null },
    };
    const snapshot = {
      status: 'ok' as const,
      filesSource: 'refs' as const,
      prs: [
        { number: 2067, headRefName: 'antigravity/issue-2065', headSha: 'a', baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: [] },
        { number: 2068, headRefName: 'cursor/issue-2066', headSha: 'b', baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: [] },
        { number: 2069, headRefName: 'blackhole/issue-2069', headSha: 'c', baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: [] },
      ],
    };
    expect(snapshotParentBranches(issues, snapshot)).toEqual({
      '2065': 'antigravity/issue-2065',
      '2066': 'cursor/issue-2066',
    });
    expect(snapshotParentBranches(issues, { status: 'unknown', reason: 'down' })).toEqual({});
  });

  test('isOwnedQueueBranch matches all campaign lanes for queued issues and rejects unknown branches', () => {
    const issues = { '2065': { status: 'in-flight', pr: 2067 } };
    expect(isOwnedQueueBranch('antigravity/issue-2065', issues)).toBe(true);
    expect(isOwnedQueueBranch('cursor/issue-2065', issues)).toBe(true);
    expect(isOwnedQueueBranch('codex/issue-2065', issues)).toBe(true);
    expect(isOwnedQueueBranch('claude/issue-2065', issues)).toBe(true);
    expect(isOwnedQueueBranch('blackhole/issue-2065', issues)).toBe(true);
    expect(isOwnedQueueBranch('antigravity/issue-2065-fix', issues)).toBe(true);
    expect(isOwnedQueueBranch('antigravity/issue-9999', issues)).toBe(false);
    expect(isOwnedQueueBranch('feature/custom', issues)).toBe(false);
    expect(isOwnedQueueBranch('main', issues)).toBe(false);
  });
});

describe('a bracket is a folder name in a plan and may be a character class in a config', () => {
  test.each([
    [['db/v1.sql'], ['db/v[0-9].sql'], true],
    [['db/va.sql'], ['db/v[0-9].sql'], false],
    [['db/v[0-9].sql'], ['db/v*.sql'], true],
    [['db/v1*.sql'], ['db/v[0-9]*.sql'], true],
    [['db/v1*.sql'], ['db/[a-z][0-9]_*.sql'], true],
    [['db/*1.sql'], ['db/*[0-9].sql'], true],
    [['app/[id]/page.tsx'], ['app/[id]/page.tsx'], true],
    [['app/[id]/page.tsx'], ['app/[slug]/page.tsx'], false],
    [['app/[id]/**'], ['app/[id]/page.tsx'], true],
  ])('%j and %j overlap: %p', (a, b, expected) => {
    expect(touchPathsOverlap(a, b)).toBe(expected);
    expect(touchPathsOverlap(b, a)).toBe(expected);
  });

  test('a configured class matches the files of a pull request', () => {
    expect(globsMatchFiles(['db/v[0-9].sql'], ['db/v1.sql'])).toBe(true);
    expect(globsMatchFiles(['db/v[0-9].sql'], ['db/va.sql'])).toBe(false);
  });
});

describe('withDispatchPlanTouchPaths (#3247)', () => {
  const planFor = (p: string): string => `# Plan\n\n## Touch-Paths\n\n- \`${p}\`\n`;

  test('reads plans only for the target issue and open-PR parents lacking parentFiles', () => {
    const queue = {
      '10': { status: 'merged', pr: 100, touch_paths: ['src/**'] },
      '11': { status: 'closed', pr: 101, touch_paths: ['src/**'] },
      '12': { status: 'ready', pr: null, touch_paths: ['src/**'] },
      '13': { status: 'in-flight', pr: 103, touch_paths: ['src/**'] },
      '14': { status: 'in-flight', pr: 104, touch_paths: ['src/**'] },
      '15': { status: 'ready', pr: null, touch_paths: ['src/**'] },
    };
    const readCalls: number[] = [];
    const readPlan = (n: number): string | null => {
      readCalls.push(n);
      if (n === 14) return planFor('scripts/lib/shared.ts');
      if (n === 15) return planFor('scripts/lib/shared.ts');
      return null;
    };

    const planned = withDispatchPlanTouchPaths(queue, 15, readPlan, { '13': ['scripts/lib/other.ts'] });
    expect(readCalls).toEqual([15, 14]);
    expect(planned['15']!.touch_paths).toEqual(['scripts/lib/shared.ts']);
    expect(planned['14']!.touch_paths).toEqual(['scripts/lib/shared.ts']);
    expect(pickStackParent(planned, 15, { parentFiles: { '13': ['scripts/lib/other.ts'] } })).toMatchObject({
      parent: 14,
      parentPr: 104,
    });
  });

  test('skips all plan reads when the target issue is missing or already stacked', () => {
    const queue = {
      '14': { status: 'in-flight', pr: 104, touch_paths: ['src/**'] },
      '15': { status: 'ready', pr: null, stacked_on: 14, touch_paths: ['src/**'] },
    };
    const readCalls: number[] = [];
    const readPlan = (n: number): string | null => {
      readCalls.push(n);
      return planFor('scripts/lib/x.ts');
    };
    expect(withDispatchPlanTouchPaths(queue, 15, readPlan)).toBe(queue);
    expect(withDispatchPlanTouchPaths(queue, 999, readPlan)).toBe(queue);
    expect(readCalls).toEqual([]);
  });
});

describe('cross-repo queue keys (#3544)', () => {
  test('pickStackParent ignores cross-repo open-PR entries instead of crashing with TypeError', () => {
    const onlyCrossRepo = {
      'org/other#42': { status: 'in-flight', pr: 99, touch_paths: ['src/a/x.ts'] },
      '11': { status: 'ready', pr: null, touch_paths: ['src/a/x.ts'] },
    };
    expect(pickStackParent(onlyCrossRepo, 11)).toBeNull();

    const withSameRepo = {
      'org/other#42': { status: 'in-flight', pr: 99, touch_paths: ['src/a/x.ts'] },
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/x.ts'] },
      '11': { status: 'ready', pr: null, touch_paths: ['src/a/x.ts'] },
    };
    expect(pickStackParent(withSameRepo, 11)).toEqual({
      parent: 10,
      parentBranch: 'blackhole/issue-10',
      parentPr: 100,
      issueLinkKeyword: 'Part of',
    });
  });

  test('queueGraph skips cross-repo keys without probing issues["NaN"] during chainTip walk', () => {
    const raw = {
      'org/other#42': { status: 'in-flight', pr: 99, stacked_on: 11, touch_paths: ['src/other/z.ts'] },
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/a/x.ts'] },
      '11': { status: 'in-flight', pr: 101, stacked_on: 10, touch_paths: ['src/a/y.ts'] },
      '12': { status: 'ready', pr: null, touch_paths: ['src/a/x.ts'] },
    };
    const probedKeys: string[] = [];
    const tracked = new Proxy(raw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string') probedKeys.push(prop);
        return Reflect.get(target, prop, receiver);
      },
    });

    expect(pickStackParent(tracked, 12)).toEqual({
      parent: 11,
      parentBranch: 'blackhole/issue-11',
      parentPr: 101,
      issueLinkKeyword: 'Part of',
    });
    expect(probedKeys).not.toContain('NaN');
  });

  test('stackMergeOrder ignores cross-repo entries instead of emitting #NaN', () => {
    const soloWithCrossRepoChild = {
      '10': { status: 'in-flight', pr: 100 },
      'org/other#42': { status: 'in-flight', pr: 99, stacked_on: 10 },
    };
    expect(stackMergeOrder(soloWithCrossRepoChild)).toEqual([]);

    const realChainWithCrossRepoChild = {
      '10': { status: 'in-flight', pr: 100 },
      '11': { status: 'in-flight', pr: 101, stacked_on: 10 },
      'org/other#42': { status: 'in-flight', pr: 99, stacked_on: 10 },
      'blackhole#1162': { status: 'in-flight', pr: 102, stacked_on: 11 },
    };
    expect(stackMergeOrder(realChainWithCrossRepoChild).map(formatStackMergeOrder)).toEqual([
      'merge #10, then #11 (stacked on #10)',
    ]);
  });

  test('snapshotParentBranches ignores cross-repo entries even when PR numbers collide', () => {
    const issues = {
      'org/other#42': { status: 'in-flight', pr: 2067 },
      '2065': { status: 'in-flight', pr: 2067 },
    };
    const snapshot = {
      status: 'ok' as const,
      filesSource: 'refs' as const,
      prs: [
        { number: 2067, headRefName: 'antigravity/issue-2065', headSha: 'a', baseRefName: 'main', isFork: false, draft: false, createdAt: null, files: [] },
      ],
    };
    expect(snapshotParentBranches(issues, snapshot)).toEqual({
      '2065': 'antigravity/issue-2065',
    });
  });
});
