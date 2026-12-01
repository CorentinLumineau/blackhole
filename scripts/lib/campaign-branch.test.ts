import { describe, expect, test } from 'bun:test';
import {
  isBlackholeBranchName,
  isCampaignWorkerBranch,
  parseCampaignWorkerBranch,
  workerBranchFor,
} from './campaign-branch.ts';

describe('isBlackholeBranchName', () => {
  test.each([
    ['blackhole/issue-12', true],
    ['blackhole/issue-1239-cd-tracking', true],
    ['blackhole/issue-12-v1.2_x', true],
    ['blackhole/issue-12-', false],
    ['blackhole/issue-12x', false],
    ['blackhole/issue-', false],
    ['blackhole/issue-abc', false],
    ['claude/issue-12-fix', false],
    ['xblackhole/issue-12', false],
    ['blackhole/issue-12/extra', false],
  ])('%s -> %s', (name, expected) => {
    expect(isBlackholeBranchName(name)).toBe(expected);
  });
});

describe('workerBranchFor', () => {
  test('defaults to blackhole/issue-N when no lane is set', () => {
    expect(workerBranchFor(1709)).toBe('blackhole/issue-1709');
    expect(workerBranchFor(1709, null)).toBe('blackhole/issue-1709');
  });

  test('uses the catchup lane as the prefix', () => {
    expect(workerBranchFor(1709, 'antigravity')).toBe('antigravity/issue-1709');
    expect(workerBranchFor(1709, 'claude')).toBe('claude/issue-1709');
  });
});

describe('parseCampaignWorkerBranch', () => {
  test.each([
    ['antigravity/issue-1709', { lane: 'antigravity', issue: 1709 }],
    ['refs/heads/antigravity/issue-1709-slug', { lane: 'antigravity', issue: 1709 }],
    ['origin/claude/issue-12-fix', { lane: 'claude', issue: 12 }],
    ['blackhole/issue-12', { lane: 'blackhole', issue: 12 }],
    ['cursor/foo', null],
    ['blackhole/issue-12x', null],
  ] as const)('%s', (name, expected) => {
    expect(parseCampaignWorkerBranch(name)).toEqual(expected);
  });
});

describe('isCampaignWorkerBranch', () => {
  test('legacy own lanes when no lane is configured', () => {
    expect(isCampaignWorkerBranch('blackhole/issue-1')).toBe(true);
    expect(isCampaignWorkerBranch('claude/issue-1-fix')).toBe(true);
    expect(isCampaignWorkerBranch('antigravity/issue-1')).toBe(false);
  });

  test('a configured lane owns only its prefix', () => {
    expect(isCampaignWorkerBranch('antigravity/issue-1', 'antigravity')).toBe(true);
    expect(isCampaignWorkerBranch('blackhole/issue-1', 'antigravity')).toBe(false);
    expect(isCampaignWorkerBranch('cursor/issue-1', 'antigravity')).toBe(false);
  });
});
