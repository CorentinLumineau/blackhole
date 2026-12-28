import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { stagePlan } from './stage-document.ts';
import { withTempDir } from './test-fixtures.ts';

const NOW = '2026-01-02T03:04:05.000Z';
const TITLE = 'Subpkg feature';

function planWithRoot(packageRoot: string, issue = 7): string {
  return [
    '---',
    `issue: #${issue}`,
    'plan_base_commit: abc123',
    'track: quick',
    `package_root: ${packageRoot}`,
    '---',
    '',
    `# Plan - Issue #${issue}`,
    '',
    '## Touch-Paths',
    '- `src/a.ts`',
    '',
  ].join('\n');
}

function withFixture(
  files: Record<string, string>,
  run: (ctx: { campaignDir: string; repoRoot: string; issue: number; now: string }) => void,
  issue = 7,
): void {
  withTempDir('stage-document-lib-', (repoRoot) => {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repoRoot, rel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, rel), content);
    }
    run({ campaignDir: path.join(repoRoot, '.blackhole'), repoRoot, issue, now: NOW });
  });
}

describe('stagePlan package_root parsing', () => {
  test('strips inline YAML comments on package_root and routes to sub-package documentation', () => {
    withFixture(
      {
        '.blackhole/plans/issue-7.md': planWithRoot('apps/web # monorepo sub-package'),
        'apps/web/documentation/INDEX.md': '# Web docs\n',
      },
      (ctx) => {
        expect(stagePlan(ctx, TITLE).target_path).toBe('apps/web/documentation/plans/plan-subpkg-feature.md');
      },
    );
  });

  test('routes quoted and slash-decorated package_root values to sub-package documentation', () => {
    for (const rootVal of ['"apps/web"', "'apps/web/' # inline comment", '"./apps/web/"']) {
      withFixture(
        {
          '.blackhole/plans/issue-7.md': planWithRoot(rootVal),
          'apps/web/documentation/INDEX.md': '# Web docs\n',
        },
        (ctx) => {
          expect(stagePlan(ctx, TITLE).target_path).toBe('apps/web/documentation/plans/plan-subpkg-feature.md');
        },
      );
    }
  });

  test('normalizes package_root: . and ./ to repo root without emitting ./documentation/ and preserves deduplication', () => {
    for (const rootVal of ['.', './']) {
      withFixture(
        {
          '.blackhole/plans/issue-7.md': planWithRoot('null', 7),
          '.blackhole/plans/issue-8.md': planWithRoot(rootVal, 8),
          'documentation/INDEX.md': '# Root docs\n',
        },
        (ctx) => {
          expect(stagePlan({ ...ctx, issue: 7 }, TITLE).target_path).toBe('documentation/plans/plan-subpkg-feature.md');
          expect(stagePlan({ ...ctx, issue: 8 }, TITLE).target_path).toBe('documentation/plans/plan-subpkg-feature-8.md');
        },
      );
    }

    withFixture(
      {
        '.blackhole/plans/issue-7.md': planWithRoot('.'),
        'documentation/INDEX.md': '# Root docs\n',
      },
      (ctx) => {
        expect(stagePlan(ctx, TITLE).target_path).toBe('documentation/plans/plan-subpkg-feature.md');
      },
    );
  });

  test('treats YAML null forms ("~", ~, null) as repo root even if a literal ~/documentation exists', () => {
    for (const rootVal of ['"~"', '~', 'null', '"null"']) {
      withFixture(
        {
          '.blackhole/plans/issue-7.md': planWithRoot(rootVal),
          '~/documentation/INDEX.md': '# Not a real package\n',
          'documentation/INDEX.md': '# Root docs\n',
        },
        (ctx) => {
          expect(stagePlan(ctx, TITLE).target_path).toBe('documentation/plans/plan-subpkg-feature.md');
        },
      );
    }
  });

  test('ignores path-traversal package_root values and falls back to repo root', () => {
    for (const rootVal of ['../outside', 'apps/../outside']) {
      withFixture(
        {
          '.blackhole/plans/issue-7.md': planWithRoot(rootVal),
          'documentation/INDEX.md': '# Root docs\n',
        },
        (ctx) => {
          expect(stagePlan(ctx, TITLE).target_path).toBe('documentation/plans/plan-subpkg-feature.md');
        },
      );
    }
  });

  test('refuses forbidden directory roots like .git when documentation/ exists inside them', () => {
    withFixture(
      {
        '.blackhole/plans/issue-7.md': planWithRoot('.git'),
        '.git/documentation/INDEX.md': '# Trap\n',
      },
      (ctx) => {
        expect(() => stagePlan(ctx, TITLE)).toThrow(/is not a directory a document can land in/);
      },
    );
  });
});
