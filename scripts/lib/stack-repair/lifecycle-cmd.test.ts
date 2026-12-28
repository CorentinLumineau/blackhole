import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as ghCli from '../forge-adapter/cli.ts';
import { withTempDir } from '../test-fixtures.ts';
import { mergeMethod, parentLanded } from './lifecycle-cmd.ts';

describe('mergeMethod', () => {
  test('returns exit 3 hold when settings are unreadable and open stacked children exist', () => {
    withTempDir('lifecycle-merge-hold-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 10 }, '2': { status: 'ready', pr: 20, stacked_on: 1 } } }),
      );
      const logs: string[] = [];
      const spy = spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m));
      try {
        expect(mergeMethod({ queue: queuePath, issue: '1', 'repo-slug': 'o/r', forge: 'gitlab' })).toBe(3);
        expect(JSON.parse(logs[0]!)).toMatchObject({ hold: true, openChildren: [2] });
      } finally {
        spy.mockRestore();
      }
    });
  });

  test('chooses merge commit when open children exist and allow_merge_commit is true', () => {
    withTempDir('lifecycle-merge-ok-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({ issues: { '1': { status: 'in-flight', pr: 10 }, '2': { status: 'ready', pr: 20, stacked_on: 1 } } }),
      );
      const logs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
        spyOn(ghCli, 'runGhApi').mockReturnValue({
          status: 0,
          stdout: JSON.stringify({ allow_squash_merge: true, allow_merge_commit: true }),
          stderr: '',
          error: null,
        }),
      ];
      try {
        expect(mergeMethod({ queue: queuePath, issue: '1', 'repo-slug': 'o/r', forge: 'github' })).toBe(0);
        expect(JSON.parse(logs[0]!)).toMatchObject({ method: 'merge', openChildren: [2] });
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });
});

describe('parentLanded', () => {
  test('resolves parent PR from queue stacked_on_pr or stacked_on and returns 3 when absent', () => {
    withTempDir('lifecycle-landed-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      fs.writeFileSync(
        queuePath,
        JSON.stringify({
          issues: {
            '1': { pr: 11 },
            '2': { pr: 22, stacked_on: 1 },
            '3': { pr: 33, stacked_on_pr: 99 },
            '4': { pr: 44 },
          },
        }),
      );
      const logs: string[] = [];
      const spies = [
        spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
        spyOn(console, 'error').mockImplementation(() => {}),
      ];
      try {
        expect(parentLanded({ queue: queuePath, 'child-issue': '2', 'repo-slug': 'o/r', 'parent-state': 'merged' })).toBe(0);
        expect(JSON.parse(logs[0]!).parentPr).toBe(11);

        logs.length = 0;
        expect(parentLanded({ queue: queuePath, 'child-issue': '3', 'repo-slug': 'o/r', 'parent-state': 'open' })).toBe(1);
        expect(JSON.parse(logs[0]!).parentPr).toBe(99);

        expect(parentLanded({ queue: queuePath, 'child-issue': '4', 'repo-slug': 'o/r', 'parent-state': 'merged' })).toBe(3);
        expect(parentLanded({ queue: queuePath, 'child-issue': '999', 'repo-slug': 'o/r', 'parent-state': 'merged' })).toBe(3);
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  });

  test('returns exit 5 for folded-into parent and exit 3 when forge row is unreadable', () => {
    const logs: string[] = [];
    const spies = [
      spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m)),
      spyOn(console, 'error').mockImplementation(() => {}),
    ];
    try {
      const folded = parentLanded({ 'parent-pr': '50', 'repo-slug': 'o/r' }, (_f, _r, pr) =>
        pr === 50
          ? { state: 'closed', merged: false, body: 'Closed as delivered.\n\nFolded-Into: #51' }
          : { state: 'open' },
      );
      expect(folded).toBe(5);
      expect(JSON.parse(logs[0]!)).toMatchObject({ state: 'folded-into', foldedIntoPr: 51 });
      expect(parentLanded({ 'parent-pr': '50', 'repo-slug': 'o/r' }, () => null)).toBe(3);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
