import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { compilePiBundleInto } from './harness-targets.ts';
import { buildPiManifest, VERSIONED_MANIFESTS } from './manifests.ts';
import { COMMITTED_TARGET_TREES, PI_TARGET_DIRS } from './paths.ts';
import { piTreeErrors } from '../../tree-shape.ts';
import { withTempDir } from '../test-fixtures.ts';

describe('buildPiManifest', () => {
  test('carries the pi-package keyword, the version and pi.skills', () => {
    const manifest = buildPiManifest('1.2.3');
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.keywords).toContain('pi-package');
    expect(manifest.pi).toEqual({ skills: ['./skills'] });
  });

  test('is a versioned manifest so a release bump keeps it in step', () => {
    expect(VERSIONED_MANIFESTS.map((m) => m.path)).toContain('plugins/blackhole-pi/package.json');
  });
});

describe('compilePiBundleInto', () => {
  test('emits package.json and the blackhole skill tree with no agents/ or rules/', () => {
    withTempDir('pi-build-', (dest) => {
      compilePiBundleInto(dest, '9.9.9');
      expect(fs.existsSync(path.join(dest, 'skills', 'blackhole', 'SKILL.md'))).toBe(true);
      expect(fs.readdirSync(path.join(dest, 'skills', 'blackhole', 'references')).length).toBeGreaterThan(0);
      expect(JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf-8')).version).toBe('9.9.9');
      expect(fs.existsSync(path.join(dest, 'agents'))).toBe(false);
      expect(fs.existsSync(path.join(dest, 'rules'))).toBe(false);
      expect(piTreeErrors(dest)).toEqual([]);
    });
  });

  test('is registered as a committed target tree', () => {
    expect(COMMITTED_TARGET_TREES.find((t) => t.id === 'pi')?.paths).toEqual(PI_TARGET_DIRS.map((d) => `${d}/`));
    expect(PI_TARGET_DIRS).toEqual(['plugins/blackhole-pi']);
  });
});
