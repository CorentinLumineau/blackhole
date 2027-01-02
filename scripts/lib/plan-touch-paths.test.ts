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
    expect(planPackageRoot(fm('apps/web # trailing comment'))).toBe('apps/web');
    expect(planPackageRoot(fm('apps/foo#1'))).toBe('apps/foo#1');
    expect(planPackageRoot(fm('apps/foo#1 # trailing comment'))).toBe('apps/foo#1');
    expect(planPackageRoot(fm('"apps/foo#1"'))).toBe('apps/foo#1');
    expect(planPackageRoot(fm('"apps/foo#1"  # trailing comment'))).toBe('apps/foo#1');
    expect(planPackageRoot(fm('"#1"'))).toBe('#1');
  });

  test('returns empty string for absent, null, dot, lone-comment, placeholder, or invalid roots', () => {
    expect(planPackageRoot('# No frontmatter\n')).toBe('');
    for (const v of [
      'null',
      '~',
      '.',
      './',
      '',
      '#',
      '#TODO',
      '# pending',
      '/abs/path',
      '../up',
      'a/../b',
      '<dir> | null',
      'apps/my app',
    ]) {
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

  test('withPlanTouchPaths skips cross-repo and non-same-repo keys without calling readPlan(NaN)', () => {
    const crossRepo = { status: 'ready', touch_paths: ['src/**'] };
    const queue = {
      'org/other#42': crossRepo,
      'meta': { status: 'ready', touch_paths: ['src/**'] },
      '': { status: 'ready', touch_paths: ['src/**'] },
      ' ': { status: 'ready', touch_paths: ['src/**'] },
      '-1': { status: 'ready', touch_paths: ['src/**'] },
      '1.5': { status: 'ready', touch_paths: ['src/**'] },
      '0x10': { status: 'ready', touch_paths: ['src/**'] },
      '7': { status: 'ready', touch_paths: ['src/**'] },
    };
    const calls: number[] = [];
    const out = withPlanTouchPaths(queue, (n) => {
      calls.push(n);
      return planFor(`src/${n}.ts`);
    });
    expect(calls).toEqual([7]);
    expect(calls.some(Number.isNaN)).toBe(false);
    expect(out['7']!.touch_paths).toEqual(['src/7.ts']);
    expect(out['org/other#42']).toBe(crossRepo);
    expect(out['meta']!.touch_paths).toEqual(['src/**']);
    expect(out['']!.touch_paths).toEqual(['src/**']);
    expect(out[' ']!.touch_paths).toEqual(['src/**']);
    expect(out['-1']!.touch_paths).toEqual(['src/**']);
    expect(out['1.5']!.touch_paths).toEqual(['src/**']);
    expect(out['0x10']!.touch_paths).toEqual(['src/**']);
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

  test('withDispatchPlanTouchPaths skips non-same-repo keys, closed entries, and file-backed open PRs', () => {
    const queue = {
      'org/other#42': { status: 'in-flight', pr: 98, touch_paths: ['src/**'] },
      'meta': { status: 'in-flight', pr: 99, touch_paths: ['src/**'] },
      '': { status: 'in-flight', pr: 94, touch_paths: ['src/**'] },
      ' ': { status: 'in-flight', pr: 95, touch_paths: ['src/**'] },
      '-1': { status: 'in-flight', pr: 96, touch_paths: ['src/**'] },
      '1.5': { status: 'in-flight', pr: 97, touch_paths: ['src/**'] },
      '0x10': { status: 'in-flight', pr: 93, touch_paths: ['src/**'] },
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
    expect(out['org/other#42']!.touch_paths).toEqual(['src/**']);
    expect(out['']!.touch_paths).toEqual(['src/**']);
    expect(out['-1']!.touch_paths).toEqual(['src/**']);
    expect(out['0x10']!.touch_paths).toEqual(['src/**']);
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
