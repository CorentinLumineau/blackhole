import { describe, expect, test } from 'bun:test';
import { stackRepairForgeOps } from './forge-ops.ts';

const child = { issue: 42, branch: 'antigravity/issue-42' };

describe('stackRepairForgeOps', () => {
  test('formats GitHub retarget commands, identity slugs, and null CI notice', () => {
    const ops = stackRepairForgeOps('github');
    expect(ops.retargetCommands('o/r', 12, 'main')).toEqual([
      'gh api -X PATCH repos/o/r/pulls/12 -f base=main',
      'gh api repos/o/r/pulls/12 --jq .base.ref',
    ]);
    expect(ops.printedSlug('o/r', '/work')).toBe('o/r');
    expect(ops.campaignInstanceSlug('o/r', { checkout: '/work' })).toBe('o/r');
    expect(ops.ciRetriggerNotice(child, 'main', 'replay', 'abc')).toBeNull();
  });

  test('formats Gitea retarget commands (with and without host), CI notices, and null native stacks', () => {
    const ops = stackRepairForgeOps('gitea');
    expect(ops.retargetCommands('o/r', 12, 'main')).toEqual([
      'gt api -X PATCH repos/o/r/pulls/12 --input - (stdin {"base":"main"})',
      'gt api repos/o/r/pulls/12 (compare .base.ref)',
    ]);
    expect(ops.retargetCommands('git.example/o/r', 12, 'p')).toEqual([
      'gt api --host git.example -X PATCH repos/o/r/pulls/12 --input - (stdin {"base":"p"})',
      'gt api --host git.example repos/o/r/pulls/12 (compare .base.ref)',
    ]);
    expect(ops.listNativeStacks('o/r')).toBeNull();
    expect(ops.ciRetriggerNotice(child, 'main', 'retarget-only', null)).toContain('with no push');
    expect(ops.ciRetriggerNotice(child, 'main', 'replay', 'deadbeef')).toContain('pushed deadbeef');
  });

  test('refuses GitLab retarget on both dry-run and apply without printing GitHub commands', () => {
    const ops = stackRepairForgeOps('gitlab');
    expect(ops.retargetCommands('o/r', 12, 'main')).toBeNull();
    expect(ops.changeBase('o/r', 12, 'main', '/work')).toEqual({
      ok: false,
      base: null,
      detail: 'no retarget channel for forge "gitlab"',
    });
    expect(ops.printedSlug('o/r', '/work')).toBe('o/r');
    expect(ops.campaignInstanceSlug('o/r', { checkout: '/work' })).toBe('o/r');
    expect(ops.listNativeStacks('o/r')).toBeNull();
    expect(ops.ciRetriggerNotice(child, 'main', 'replay', null)).toBeNull();
  });

  test('handles unknown runtime forge values safely without prototype lookup', () => {
    const ops = stackRepairForgeOps('constructor' as never);
    expect(ops.retargetCommands('o/r', 12, 'main')).toBeNull();
    expect(ops.changeBase('o/r', 12, 'main', '/work')).toEqual({
      ok: false,
      base: null,
      detail: 'no retarget channel for forge "constructor"',
    });
    expect(ops.listNativeStacks('o/r')).toBeNull();
    expect(ops.ciRetriggerNotice(child, 'main', 'replay', null)).toBeNull();
  });
});
