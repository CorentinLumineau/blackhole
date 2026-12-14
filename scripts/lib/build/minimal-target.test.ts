import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { compileMinimalBundleInto } from './harness-targets.ts';
import { MINIMAL_ALLOWED_TOP_LEVEL, COMMITTED_TARGET_TREES, GENERATED_BUILD_PATHS } from './paths.ts';
import { PLATFORM_TARGETS } from './facts.ts';
import { INVOCATION_RE } from './plugin-runtime.ts';
import { minimalTreeErrors } from '../../tree-shape.ts';
import { walkFilesAbs } from '../fs.ts';
import { withTempDir } from '../test-fixtures.ts';

describe('compileMinimalBundleInto', () => {
  test('emits only the allowed top-level entries, no hooks at any depth, no manifests', () => {
    withTempDir('minimal-target-', (dest) => {
      compileMinimalBundleInto(dest);
      const top = fs.readdirSync(dest).sort();
      expect(top).toEqual([...MINIMAL_ALLOWED_TOP_LEVEL].sort());
      const rels = walkFilesAbs(dest).map((f) => path.relative(dest, f).split(path.sep).join('/'));
      expect(rels.filter((r) => r.split('/').includes('hooks'))).toEqual([]);
      expect(rels.filter((r) => /(^|\/)(plugin|marketplace|mcp)\.json$/.test(r))).toEqual([]);
      expect(minimalTreeErrors(dest)).toEqual([]);
    });
  });

  test('rewrites every script invocation and leaks no platform marker', () => {
    withTempDir('minimal-target-', (dest) => {
      compileMinimalBundleInto(dest);
      for (const file of walkFilesAbs(dest)) {
        if (!file.endsWith('.md')) continue;
        const text = fs.readFileSync(file, 'utf-8');
        expect([...text.matchAll(INVOCATION_RE)]).toEqual([]);
        for (const platform of PLATFORM_TARGETS) expect(text).not.toContain(`{{#${platform}}}`);
      }
      const skill = fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf-8');
      expect(skill).toContain('"${BLACKHOLE_PLUGIN_ROOT:-.}"/scripts/');
    });
  });

  test('is registered as a committed target tree and a generated path', () => {
    expect(COMMITTED_TARGET_TREES.find((t) => t.id === 'minimal')?.paths).toEqual(['plugins/blackhole-minimal/']);
    expect(GENERATED_BUILD_PATHS).toContain('plugins/blackhole-minimal/');
  });
});
