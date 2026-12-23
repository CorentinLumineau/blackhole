import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { cleanDir, determineBuildTargets, isTargetTracked } from './clean.ts';
import { DEPRECATED_BUILD_FLAGS, GEMINI_TARGET_DIRS, root } from './paths.ts';

describe('build cleaning', () => {
  test('a path outside a repository counts as untracked', () => {
    withTempDir('build-clean', (dir) => {
      expect(isTargetTracked(dir, ['anything'])).toBe(false);
    });
  });

  test('cleanDir removes the tree and ignores an absent one', () => {
    withTempDir('build-clean', (dir) => {
      const target = path.join(dir, 'out');
      fs.mkdirSync(path.join(target, 'deep'), { recursive: true });
      cleanDir(target);
      cleanDir(target);
      expect(fs.existsSync(target)).toBe(false);
    });
  });

  test('a deprecated flag warns and does not change the gemini decision', () => {
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const flag = [...DEPRECATED_BUILD_FLAGS][0];
      expect(determineBuildTargets(new Set([flag]))).toEqual({ gemini: isTargetTracked(root, GEMINI_TARGET_DIRS) });
      expect(String(log.mock.calls[0][0])).toStartWith(`[build] ${flag} is deprecated`);
    } finally {
      log.mockRestore();
    }
  });
});
