import { describe, expect, test } from 'bun:test';
import {
  isOpenPr,
  planPackageRoot,
  planTouchPaths,
  underRoot,
  withDispatchPlanTouchPaths,
  withPlanTouchPaths,
} from './plan-touch-paths.ts';
import * as stackParent from './stack-parent.ts';

describe('isOpenPr', () => {
  test('returns true only for entries with a non-null PR and non-closed status', () => {
    expect(isOpenPr(undefined)).toBe(false);
    expect(isOpenPr({ status: 'ready', pr: null })).toBe(false);
    expect(isOpenPr({ status: 'merged', pr: 10 })).toBe(false);
    expect(isOpenPr({ status: 'closed', pr: 10 })).toBe(false);
    expect(isOpenPr({ status: 'in-flight', pr: 10 })).toBe(true);
    expect(isOpenPr({ pr: 10 })).toBe(true);
  });
});

describe('planPackageRoot', () => {
  const fm = (val: string) => `---\npackage_root: ${val}\n---\n`;

  test('normalizes plain, quoted, ./-prefixed, and trailing-slash roots', () => {
    expect(planPackageRoot(fm('apps/web'))).toBe('apps/web');
    expect(planPackageRoot(fm('"./apps/web/"'))).toBe('apps/web');
    expect(planPackageRoot(fm("'packages/core/'  # inline comment"))).toBe('packages/core');
  });

  test('returns empty string for absent, null, dot, placeholder, or invalid roots', () => {
    expect(planPackageRoot('# No frontmatter\n')).toBe('');
    for (const v of ['null', '~', '.', './', '', '/abs/path', '../up', 'a/../b', '<dir> | null', 'apps/my app']) {
      expect(planPackageRoot(fm(v))).toBe('');
    }
  });
});

describe('underRoot', () => {
  test('joins relative paths, keeps paths already under root, and strips explicit repo-root slash', () => {
    expect(underRoot('apps/web', 'src/a.ts')).toBe('apps/web/src/a.ts');
    expect(underRoot('apps/web', './src/a.ts')).toBe('apps/web/src/a.ts');
    expect(underRoot('apps/web', 'apps/web/src/a.ts')).toBe('apps/web/src/a.ts');
    expect(underRoot('apps/web', 'apps/web')).toBe('apps/web');
    expect(underRoot('apps/web', '/.github/ci.yml')).toBe('.github/ci.yml');
    expect(underRoot('', './scripts/a.ts')).toBe('scripts/a.ts');
  });

  test('returns null when normalization escapes above repo root', () => {
    expect(underRoot('apps/web', '../../../etc/passwd')).toBeNull();
    expect(underRoot('', '../outside.ts')).toBeNull();
  });
});

describe('planTouchPaths', () => {
  test('parses Touch-Paths, applies package_root, deduplicates, and applies Scope Amendments in order', () => {
    const plan = [
      '---',
      'package_root: apps/api',
      '---',
      '',
      '## Touch-Paths',
      '',
      '- `src/a.ts`',
      '- `src/a.ts` (duplicate)',
      '- `src/remove-me.ts`',
      '- `/.github/workflows/ci.yml`',
      '- `../../../escape.ts`',
      '- Not touched: `src/ignored.ts`',
      '',
      '## Scope Amendments',
      '',
      '- 2026-12-01 — widen — `src/added.ts` — needed',
      '- 2026-12-01 — narrow — `apps/api/src/remove-me.ts` — dropped via repo-relative path',
      '- 2026-12-01 — widen — `/docs/readme.md` — repo-root doc',
    ].join('\n');

    expect(planTouchPaths(plan)).toEqual([
      'apps/api/src/a.ts',
      '.github/workflows/ci.yml',
      'apps/api/src/added.ts',
      'docs/readme.md',
    ]);
  });

  test('ignores headings that merely start with Touch-Paths', () => {
    expect(planTouchPaths('## Touch-Paths Completeness Advisory\n\n- `src/x.ts`\n')).toEqual([]);
  });
});

describe('withPlanTouchPaths and withDispatchPlanTouchPaths', () => {
  const planFor = (p: string) => `# Plan\n\n## Touch-Paths\n\n- \`${p}\`\n`;

  test('withPlanTouchPaths replaces touch_paths only when plan declares non-empty paths', () => {
    const queue = {
      '1': { status: 'ready', touch_paths: ['src/**'] },
      '2': { status: 'ready', touch_paths: ['scripts/**'] },
      '3': { status: 'ready', touch_paths: ['docs/**'] },
    };
    const out = withPlanTouchPaths(queue, (n) => {
      if (n === 1) return planFor('src/a.ts');
      if (n === 2) return '# Empty plan\n';
      return null;
    });
    expect(out['1']!.touch_paths).toEqual(['src/a.ts']);
    expect(out['2']!.touch_paths).toEqual(['scripts/**']);
    expect(out['3']!.touch_paths).toEqual(['docs/**']);
  });

  test('withDispatchPlanTouchPaths returns the original object when nothing changes or issue is stacked_on_pr', () => {
    const queue = {
      '10': { status: 'in-flight', pr: 100, touch_paths: ['src/**'] },
      '11': { status: 'ready', pr: null, stacked_on_pr: 100, touch_paths: ['src/**'] },
      '12': { status: 'ready', pr: null, touch_paths: ['src/**'] },
    };
    expect(withDispatchPlanTouchPaths(queue, 11, () => planFor('src/x.ts'))).toBe(queue);
    expect(withDispatchPlanTouchPaths(queue, 12, () => null)).toBe(queue);
  });

  test('withDispatchPlanTouchPaths skips non-integer keys, closed entries, and file-backed open PRs', () => {
    const queue = {
      'meta': { status: 'in-flight', pr: 99, touch_paths: ['src/**'] },
      '10': { status: 'merged', pr: 100, touch_paths: ['src/**'] },
      '11': { status: 'in-flight', pr: 101, touch_paths: ['src/**'] },
      '12': { status: 'in-flight', pr: 102, touch_paths: ['src/**'] },
      '13': { status: 'ready', pr: null, touch_paths: ['src/**'] },
    };
    const calls: number[] = [];
    const out = withDispatchPlanTouchPaths(
      queue,
      13,
      (n) => {
        calls.push(n);
        return planFor(`src/${n}.ts`);
      },
      { '11': ['src/already-known.ts'] },
    );
    expect(calls).toEqual([13, 12]);
    expect(out['13']!.touch_paths).toEqual(['src/13.ts']);
    expect(out['12']!.touch_paths).toEqual(['src/12.ts']);
    expect(out['11']!.touch_paths).toEqual(['src/**']);
  });
});

describe('stack-parent barrel re-export parity (plan-touch-paths)', () => {
  test('re-exports exact function references from stack-parent.ts', () => {
    expect(stackParent.isOpenPr).toBe(isOpenPr);
    expect(stackParent.planPackageRoot).toBe(planPackageRoot);
    expect(stackParent.underRoot).toBe(underRoot);
    expect(stackParent.planTouchPaths).toBe(planTouchPaths);
    expect(stackParent.withPlanTouchPaths).toBe(withPlanTouchPaths);
    expect(stackParent.withDispatchPlanTouchPaths).toBe(withDispatchPlanTouchPaths);
  });
});
