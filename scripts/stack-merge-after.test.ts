import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { withTempDir } from './lib/test-fixtures.ts';

const script = path.join(import.meta.dir, 'stack-merge-after.ts');

describe('stack-merge-after CLI', () => {
  test('prints union merge_after for a stacked child', () => {
    withTempDir('stack-merge-after-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({ issues: { '11': { stacked_on: 10, merge_after: [9], status: 'in-flight', pr: 111 } } }),
      );
      const r = spawnSync('bun', ['run', script, '--queue', queuePath, '--child-issue', '11', '--native-result', 'manual'], {
        encoding: 'utf-8',
      });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ issue: 11, merge_after: [9, 10], native_applied: false });
    });
  });

  test('drops intermediate issues marked folded_into this top PR from merge_after', () => {
    withTempDir('stack-merge-after-fold-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '10': { status: 'in-flight', pr: 110, folded_into: 112 },
            '11': { status: 'in-flight', pr: 111, stacked_on: 10, folded_into: 112 },
            '12': { status: 'in-flight', pr: 112, stacked_on: 11, merge_after: [9, 10, 11] },
          },
        }),
      );
      const r = spawnSync('bun', ['run', script, '--queue', queuePath, '--child-issue', '12'], {
        encoding: 'utf-8',
      });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ issue: 12, merge_after: [9], native_applied: null });
    });
  });
});