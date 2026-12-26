import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import type { ForgeAdapter } from '../forge-adapter/types.ts';
import { realDeps, type RegistryDeps } from '../../peer-campaigns.ts';
import { launchPeerIssues, readLaunchPeers } from './launch-peers.ts';
import type { QueueJson } from './types.ts';

const queue: QueueJson = {
  issues: {
    '3': { status: 'in-progress', phase: 'implement', dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-12-14T00:00:00Z' } },
    '7': { status: 'ready', pareto: { gain: 8, effort: 2, priority: 72 } },
    '8': { status: 'ready', pareto: { gain: 5, effort: 5, priority: 30 } },
    '9': { status: 'done' },
  },
};

describe('launchPeerIssues', () => {
  test('lists in-flight issues first, then the next ready ones, without done issues', () => {
    expect(launchPeerIssues(queue)).toEqual([3, 7, 8]);
  });

  test('no queue, no issues', () => {
    expect(launchPeerIssues(undefined)).toEqual([]);
  });

  test('skips cross-repo keys for both dispatched and ready entries so NaN is never emitted', () => {
    const crossDispatched: QueueJson = {
      issues: {
        'other-repo#1168': { status: 'in-flight', dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' } },
      },
    };
    const crossReady: QueueJson = {
      issues: {
        'other-repo#1169': { status: 'ready', pareto: { gain: 8, effort: 2, priority: 72 } },
      },
    };
    const mixed: QueueJson = {
      issues: {
        'other-repo#1168': { status: 'in-flight', dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' } },
        'other-repo#1169': { status: 'ready', pareto: { gain: 9, effort: 1, priority: 90 } },
        'org/other#1170': { status: 'in-flight', pr: 42 },
        '3': { status: 'in-flight', phase: 'implement', dispatch: { receipt_id: 'r2', role: 'implementer', step: 'implement', at: 't' } },
        '7': { status: 'ready', pareto: { gain: 8, effort: 2, priority: 72 } },
      },
    };

    expect(launchPeerIssues(crossDispatched)).toEqual([]);
    expect(launchPeerIssues(crossReady)).toEqual([]);
    expect(launchPeerIssues(mixed)).toEqual([3, 7]);
  });
});

describe('readLaunchPeers (the call site behind the launch gate and dashboard Peers row)', () => {
  let repo: string;
  let dir: string;
  const deps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
  const noRefs = () => null;
  const stub = (answer: (issue: number) => unknown) => {
    const calls: number[] = [];
    const adapter = {
      claim: async (issue: number) => {
        calls.push(issue);
        const a = answer(issue);
        if (a instanceof Error) throw a;
        return a;
      },
    } as unknown as ForgeAdapter;
    return { adapter, calls };
  };

  beforeAll(() => {
    repo = makeTempDir('launch-peers-');
    spawnSync('git', ['-C', repo, 'init', '-q']);
    dir = path.join(repo, '.blackhole');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  test('a foreign hold on a queued issue reads clone+forge, names it, and is not solo', async () => {
    const f = stub((n) => (n === 7 ? { verdict: 'HELD', held_by: 'pacer-b' } : { verdict: 'CLEAR' }));
    const peers = await readLaunchPeers(dir, queue, {}, { deps, adapter: f.adapter, git: noRefs });
    expect(f.calls).toEqual([3, 7, 8]);
    expect(peers?.result).toMatchObject({ verdict: 'peers', reach: 'clone+forge', forge_peers: [{ issue: 7, held_by: 'pacer-b' }] });
  });

  test('a forge failure is unknown, never solo, with a note per issue', async () => {
    const f = stub(() => new Error('rate limited'));
    const peers = await readLaunchPeers(dir, queue, {}, { deps, adapter: f.adapter, git: noRefs });
    expect(peers?.result).toMatchObject({ verdict: 'unknown', reach: 'clone+forge', forge_failed: [3, 7, 8] });
    expect(peers?.notes).toHaveLength(3);
  });

  test('every probed issue clear says so and reads clone+forge', async () => {
    const peers = await readLaunchPeers(dir, queue, {}, { deps, adapter: stub(() => ({ verdict: 'CLEAR' })).adapter, git: noRefs });
    expect(peers?.result).toMatchObject({ verdict: 'solo', reach: 'clone+forge', forge_checked: [3, 7, 8], forge_failed: [] });
  });

  test('--no-gh and an empty queue never read the forge: reach stays clone', async () => {
    const f = stub(() => ({ verdict: 'HELD', held_by: 'open-pr' }));
    expect((await readLaunchPeers(dir, queue, {}, { deps, skipForge: true, adapter: f.adapter, git: noRefs }))?.result).toMatchObject({ verdict: 'solo', reach: 'clone' });
    expect((await readLaunchPeers(dir, undefined, {}, { deps, adapter: f.adapter, git: noRefs }))?.result.reach).toBe('clone');
    expect(f.calls).toEqual([]);
  });

  test('cross-repo entries never pass NaN to the forge adapter', async () => {
    const crossOnly: QueueJson = {
      issues: {
        'other-repo#1168': { status: 'in-flight', dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: 't' } },
        'other-repo#1169': { status: 'ready' },
      },
    };
    const f1 = stub(() => new Error('should not be called'));
    const onlyCross = await readLaunchPeers(dir, crossOnly, {}, { deps, adapter: f1.adapter, git: noRefs });
    expect(f1.calls).toEqual([]);
    expect(onlyCross?.result).toMatchObject({ verdict: 'solo', reach: 'clone' });

    const mixed: QueueJson = {
      issues: {
        ...crossOnly.issues,
        '3': { status: 'in-flight', dispatch: { receipt_id: 'r2', role: 'implementer', step: 'implement', at: 't' } },
      },
    };
    const f2 = stub(() => ({ verdict: 'CLEAR' }));
    const withLocal = await readLaunchPeers(dir, mixed, {}, { deps, adapter: f2.adapter, git: noRefs });
    expect(f2.calls).toEqual([3]);
    expect(withLocal?.result).toMatchObject({ verdict: 'solo', reach: 'clone+forge', forge_checked: [3], forge_failed: [] });
  });
});
