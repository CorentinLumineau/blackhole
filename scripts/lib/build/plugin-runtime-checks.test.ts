import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { DEFAULT_PLUGIN_ROOT_SHELL_EXPR, finalizePluginRuntimeBundle } from './plugin-runtime.ts';
import {
  bundledTemplateErrors,
  forbiddenCitationErrors,
  missingScriptErrors,
  pluginRuntimeErrors,
  unrewrittenInvocationErrorsForDir,
} from './plugin-runtime-checks.ts';

describe('missingScriptErrors', () => {
  test('reports missing entrypoints, extra entrypoints, and missing import.meta-read assets', () => {
    withTempDir('pr-checks-scripts', (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dest = path.join(tmp, 'dest');
      for (const [rel, body] of [
        ['src/doc.md', 'Run `bun run scripts/a.ts` and `bun run scripts/b.ts`.\n'],
        ['scripts/a.ts', "export const DATA = path.join(import.meta.dirname, '..', 'data', 'x.json');\n"],
        ['scripts/b.ts', 'export const b = 1;\n'],
        ['scripts/extra.ts', 'export const e = 2;\n'],
        ['data/x.json', '{}'],
      ]) {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), body);
      }
      fs.mkdirSync(path.join(dest, 'scripts'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'scripts/a.ts'), path.join(dest, 'scripts/a.ts'));

      const errors = missingScriptErrors(dest, 'Test', repo, ['scripts/extra.ts']);
      expect(errors).toContain('Test: missing runtime script scripts/b.ts');
      expect(errors).toContain('Test: missing runtime script scripts/extra.ts');
      expect(errors.some((e) => e.includes('Test: scripts/a.ts reads data/x.json'))).toBe(true);

      fs.copyFileSync(path.join(repo, 'scripts/b.ts'), path.join(dest, 'scripts/b.ts'));
      fs.copyFileSync(path.join(repo, 'scripts/extra.ts'), path.join(dest, 'scripts/extra.ts'));
      fs.mkdirSync(path.join(dest, 'data'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'data/x.json'), path.join(dest, 'data/x.json'));
      expect(missingScriptErrors(dest, 'Test', repo, ['scripts/extra.ts'])).toEqual([]);
    });
  });

  test('reports missing transitive runtime script dependencies and clears once copied (#4103)', () => {
    withTempDir('pr-checks-transitive', (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dest = path.join(tmp, 'dest');
      for (const [rel, body] of [
        ['src/doc.md', 'Run `bun run scripts/a.ts`.\n'],
        ['scripts/a.ts', "import { helper } from './lib/helper.ts';\nexport const run = () => helper();\n"],
        ['scripts/lib/helper.ts', "import { leaf } from './nested/leaf.ts';\nexport const helper = () => leaf();\n"],
        ['scripts/lib/nested/leaf.ts', 'export const leaf = () => 1;\n'],
      ]) {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), body);
      }
      fs.mkdirSync(path.join(dest, 'scripts'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'scripts/a.ts'), path.join(dest, 'scripts/a.ts'));

      const missingBoth = missingScriptErrors(dest, 'Test', repo);
      expect(missingBoth).toEqual([
        'Test: missing runtime script scripts/lib/helper.ts',
        'Test: missing runtime script scripts/lib/nested/leaf.ts',
      ]);

      fs.mkdirSync(path.join(dest, 'scripts/lib'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'scripts/lib/helper.ts'), path.join(dest, 'scripts/lib/helper.ts'));
      expect(missingScriptErrors(dest, 'Test', repo)).toEqual([
        'Test: missing runtime script scripts/lib/nested/leaf.ts',
      ]);

      fs.mkdirSync(path.join(dest, 'scripts/lib/nested'), { recursive: true });
      fs.copyFileSync(path.join(repo, 'scripts/lib/nested/leaf.ts'), path.join(dest, 'scripts/lib/nested/leaf.ts'));
      expect(missingScriptErrors(dest, 'Test', repo)).toEqual([]);
    });
  });

  test('deduplicates missing entrypoints that also appear in runtimeScriptClosure (#4103)', () => {
    withTempDir('pr-checks-dedupe', (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dest = path.join(tmp, 'dest');
      for (const [rel, body] of [
        ['src/doc.md', 'Run `bun run scripts/a.ts` and `bun run scripts/ghost.ts`.\n'],
        ['scripts/a.ts', "import { helper } from './lib/helper.ts';\nexport const run = () => helper();\n"],
        ['scripts/lib/helper.ts', 'export const helper = () => 1;\n'],
      ]) {
        fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
        fs.writeFileSync(path.join(repo, rel), body);
      }
      fs.mkdirSync(dest, { recursive: true });

      const errors = missingScriptErrors(dest, 'Test', repo);
      expect(errors).toEqual([
        'Test: missing runtime script scripts/a.ts',
        'Test: missing runtime script scripts/ghost.ts',
        'Test: missing runtime script scripts/lib/helper.ts',
      ]);
      expect(errors.filter((e) => e === 'Test: missing runtime script scripts/a.ts')).toHaveLength(1);
    });
  });
});

describe('forbiddenCitationErrors', () => {
  test('flags repo-relative citations only in rewritable files and ignores missing directories', () => {
    withTempDir('pr-checks-citations', (dir) => {
      expect(forbiddenCitationErrors(path.join(dir, 'absent'), 'Test', dir, 'plugins/x/')).toEqual([]);

      fs.writeFileSync(path.join(dir, 'doc.md'), 'See plugins/x.y/agents/router.md\n');
      fs.writeFileSync(path.join(dir, 'note.txt'), 'See plugins/x.y/agents/router.md\n');
      fs.writeFileSync(path.join(dir, 'clean.mdc'), 'See plugins/x.y/other/file.md\n');

      const errors = forbiddenCitationErrors(dir, 'Test', dir, 'plugins/x.y/');
      expect(errors).toEqual(['Test: doc.md cites repo-relative plugins/x.y/']);
    });
  });
});

describe('unrewrittenInvocationErrorsForDir', () => {
  test('reports repo-relative bun and bash script invocations across .md, .mdc, and .yaml', () => {
    withTempDir('pr-checks-invocations', (dir) => {
      fs.writeFileSync(path.join(dir, 'a.md'), 'bun run scripts/usage.ts\n');
      fs.writeFileSync(path.join(dir, 'b.mdc'), 'bash scripts/detect-frontend.sh\n');
      fs.writeFileSync(path.join(dir, 'c.yaml'), 'cmd: bun scripts/doctor.ts\n');
      fs.writeFileSync(path.join(dir, 'ignore.ts'), 'bun run scripts/usage.ts\n');

      const errors = unrewrittenInvocationErrorsForDir(dir, 'Bundle');
      expect(errors).toHaveLength(3);
      expect(errors.some((e) => e.includes('a.md:1 runs repo-relative scripts/usage.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('b.mdc:1 runs repo-relative scripts/detect-frontend.sh'))).toBe(true);
      expect(errors.some((e) => e.includes('c.yaml:1 runs repo-relative scripts/doctor.ts'))).toBe(true);
    });
  });

  test('flags unrewritten bun run --cwd=<dir> invocations', () => {
    withTempDir('pr-checks-cwd-eq', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'doc.md'),
        [
          'bun run --cwd=/repo scripts/a.ts',
          'bun run --cwd="<dir>" scripts/b.ts',
          'bun run --cwd=<abs> scripts/c.ts',
          'bun run --cwd=`pwd` scripts/d.ts',
        ].join('\n'),
      );

      const errors = unrewrittenInvocationErrorsForDir(dir, 'Bundle');
      expect(errors).toEqual([
        'Bundle: doc.md:1 runs repo-relative scripts/a.ts',
        'Bundle: doc.md:2 runs repo-relative scripts/b.ts',
        'Bundle: doc.md:3 runs repo-relative scripts/c.ts',
        'Bundle: doc.md:4 runs repo-relative scripts/d.ts',
      ]);
    });
  });
});

describe('bundledTemplateErrors', () => {
  test('reports missing bundled templates and bare template paths in scanDirs', () => {
    withTempDir('pr-checks-templates', (tmp) => {
      const repo = path.join(tmp, 'repo');
      const dest = path.join(tmp, 'dest');
      const tplRel = 'templates/companion-files/README.md';
      fs.mkdirSync(path.dirname(path.join(repo, tplRel)), { recursive: true });
      fs.writeFileSync(path.join(repo, tplRel), '# Readme\n');
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(path.join(dest, 'guide.md'), `Read \`${tplRel}\`.\n`);

      const errors = bundledTemplateErrors(dest, [dest], 'Bundle', repo, dest);
      expect(errors).toContain(`Bundle: missing bundled template ${tplRel}`);
      expect(errors).toContain(`Bundle: guide.md:1 cites bare ${tplRel}`);

      fs.mkdirSync(path.dirname(path.join(dest, tplRel)), { recursive: true });
      fs.copyFileSync(path.join(repo, tplRel), path.join(dest, tplRel));
      fs.writeFileSync(path.join(dest, 'guide.md'), 'Read `${ROOT}/templates/companion-files/README.md`.\n');
      expect(bundledTemplateErrors(dest, [dest], 'Bundle', repo, dest)).toEqual([]);
    });
  });
});

describe('pluginRuntimeErrors', () => {
  test('composes all 5 parity legs and passes on a finalized bundle', () => {
    withTempDir('pr-checks-full', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'guide.md'),
        'Run `bun run scripts/usage.ts` and read `templates/companion-files/README.md`.\n',
      );
      const before = pluginRuntimeErrors({
        label: 'Full',
        destRoot: dir,
        checkBundledTemplates: true,
        forbiddenCitationPrefix: 'plugins/blackhole-claude/',
      });
      expect(before.some((e) => e.includes('missing hooks/patterns/file-patterns.json'))).toBe(true);
      expect(before.some((e) => e.includes('missing runtime script scripts/usage.ts'))).toBe(true);
      expect(before.some((e) => e.includes('guide.md:1 runs repo-relative scripts/usage.ts'))).toBe(true);
      expect(before.some((e) => e.includes('guide.md:1 cites bare templates/companion-files/README.md'))).toBe(true);

      finalizePluginRuntimeBundle({
        destRoot: dir,
        shellExpr: DEFAULT_PLUGIN_ROOT_SHELL_EXPR,
        templateRootPrefix: '${BLACKHOLE_PLUGIN_ROOT:-.}',
        copyPatterns: true,
      });
      expect(
        pluginRuntimeErrors({
          label: 'Full',
          destRoot: dir,
          checkBundledTemplates: true,
          forbiddenCitationPrefix: 'plugins/blackhole-claude/',
        }),
      ).toEqual([]);
    });
  });
});
