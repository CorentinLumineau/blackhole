import { describe, expect, test } from 'bun:test';
import { DEFAULT_GH_CONCURRENCY } from './forge-adapter/cli.ts';
import type { ForgeAdapter } from './forge-adapter/types.ts';
import {
  applyAndVerifySubIssueOps,
  parentsToRead,
  planSubIssues,
  syncSubIssues,
  SUB_ISSUE_PARENT_READ_BUDGET,
  SUB_ISSUE_WRITE_BUDGET,
  type SubIssueEntry,
} from './sub-issues.ts';

const q = (epic_parent: number | null, extra: Partial<SubIssueEntry> = {}): SubIssueEntry => ({ status: 'ready', epic_parent, ...extra });
const synced = (n: number | null): SubIssueEntry['forge_parent'] => ({ synced: n });
const row = (issues: Record<string, SubIssueEntry>, children: Record<string, number[]>, child: number) =>
  planSubIssues(issues, children).find((r) => r.child === child);

describe('planSubIssues', () => {
  test('a queue epic_parent the forge lacks plans one add', () => {
    expect(row({ '5': q(1) }, { '1': [] }, 5)).toMatchObject({
      action: 'push',
      ops: [{ op: 'add', parent: 1, child: 5 }],
      epicParent: 1,
      synced: 1,
    });
  });

  test('a child the forge added under a known parent becomes epic_parent and never touches depends_on (forge-side add)', () => {
    const r = row({ '5': q(null, { forge_parent: synced(null) }), '6': q(1) }, { '1': [5] }, 5);
    expect(r).toMatchObject({ action: 'adopt', ops: [], epicParent: 1, synced: 1 });
    expect(Object.keys(r!)).not.toContain('dependsOn');
  });

  test('a parent removed on the forge since the last sync clears the queue value', () => {
    expect(row({ '5': q(1, { forge_parent: synced(1) }) }, { '1': [] }, 5)).toMatchObject({ action: 'adopt', epicParent: null, synced: null });
  });

  test('a queue change since the last sync wins: the old link is removed, the new one added', () => {
    const r = row({ '5': q(2, { forge_parent: synced(1) }) }, { '1': [5], '2': [] }, 5);
    expect(r).toMatchObject({ action: 'push', epicParent: 2, synced: 2 });
    expect(r!.ops).toEqual([{ op: 'remove', parent: 1, child: 5 }, { op: 'add', parent: 2, child: 5 }]);
  });

  test('a queue epic_parent cleared since the last sync removes the link we set', () => {
    expect(row({ '5': q(null, { forge_parent: synced(1) }) }, { '1': [5] }, 5)).toMatchObject({
      action: 'push',
      ops: [{ op: 'remove', parent: 1, child: 5 }],
      epicParent: null,
    });
  });

  test('a child under a different forge parent the queue never set is a failed row: no replace, no ops', () => {
    const r = row({ '5': q(2) }, { '1': [5], '2': [] }, 5);
    expect(r).toMatchObject({ action: 'failed', ops: [], forge: 1, queue: 2 });
  });

  test('already in sync and recorded: no row', () => {
    expect(row({ '5': q(1, { forge_parent: synced(1) }) }, { '1': [5] }, 5)).toBeUndefined();
  });

  test('a merged child is left alone', () => {
    expect(planSubIssues({ '5': { status: 'merged', epic_parent: 1 } }, { '1': [] })).toEqual([]);
  });

  test('a child whose parent was not read is deferred, not guessed', () => {
    expect(row({ '5': q(9) }, {}, 5)).toMatchObject({ action: 'deferred', ops: [] });
  });

  test('reparent defers when destination queue parent is unread even if forge holds the old parent', () => {
    const r = planSubIssues(
      { '5': q(2, { forge_parent: synced(1) }) },
      { '1': [5] },
      { '2': '404 Not Found' },
    ).find((entry) => entry.child === 5);
    expect(r).toMatchObject({
      action: 'deferred',
      ops: [],
      forge: 1,
      queue: 2,
      epicParent: 2,
      synced: 1,
      reason: '#2 not read: 404 Not Found',
    });
  });

  test('reparent defers when destination queue parent was deferred by the read budget even if forge holds the old parent', () => {
    const r = planSubIssues(
      { '5': q(2, { forge_parent: synced(1) }) },
      { '1': [5] },
    ).find((entry) => entry.child === 5);
    expect(r).toMatchObject({
      action: 'deferred',
      ops: [],
      forge: 1,
      queue: 2,
      epicParent: 2,
      synced: 1,
      reason: 'parent read deferred by the per-sync read budget',
    });
  });

  test('moving away from an unread old parent still links the child to its read destination parent', () => {
    const r = planSubIssues(
      { '5': q(2, { forge_parent: synced(1) }) },
      { '2': [] },
      { '1': '404 Not Found' },
    ).find((entry) => entry.child === 5);
    expect(r).toMatchObject({
      action: 'push',
      ops: [{ op: 'add', parent: 2, child: 5 }],
      forge: null,
      queue: 2,
      epicParent: 2,
      synced: 2,
    });
  });

  test('writes stop at the write budget, the rest are deferred rows', () => {
    const issues: Record<string, SubIssueEntry> = {};
    for (let i = 0; i < SUB_ISSUE_WRITE_BUDGET + 5; i++) issues[String(100 + i)] = q(1);
    const rows = planSubIssues(issues, { '1': [] });
    expect(rows.filter((r) => r.action === 'push')).toHaveLength(SUB_ISSUE_WRITE_BUDGET);
    expect(rows.filter((r) => r.action === 'deferred')).toHaveLength(5);
  });

  test('skips cross-repo queue keys instead of planning NaN child rows', () => {
    const rows = planSubIssues(
      {
        'blackhole#1162': q(1),
        'other/repo#9': q(null, { forge_parent: synced(1) }),
        '5': q(1),
      },
      { '1': [] },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      child: 5,
      action: 'push',
      ops: [{ op: 'add', parent: 1, child: 5 }],
      epicParent: 1,
      synced: 1,
    });
  });
});

describe('parentsToRead', () => {
  test('25 parents: 20 are read and 5 are deferred, oldest read first', () => {
    const issues: Record<string, SubIssueEntry> = {};
    for (let p = 1; p <= 25; p++) issues[String(100 + p)] = q(p, { forge_parent: { synced: p, read_at: p <= 5 ? '2026-12-02' : '2026-12-01' } });
    const { read, deferred } = parentsToRead(issues);
    expect(read).toHaveLength(SUB_ISSUE_PARENT_READ_BUDGET);
    expect(deferred).toEqual([1, 2, 3, 4, 5]);
  });

  test('ignores cross-repo queue keys when collecting parents to read', () => {
    const { read, deferred } = parentsToRead({
      'blackhole#1162': q(99, { forge_parent: { synced: 98, read_at: '2026-01-01' } }),
      '5': q(1),
    });
    expect(read).toEqual([1]);
    expect(deferred).toEqual([]);
  });
});

describe('applyAndVerifySubIssueOps', () => {
  test('applies mutations in order and reads back each touched parent once', async () => {
    const children: Record<number, number[]> = { 1: [5], 2: [] };
    const log: string[] = [];
    const adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'> = {
      getSubIssues: async (parent) => {
        log.push(`read ${parent}`);
        return { supported: true, children: children[parent] ?? [] };
      },
      addSubIssue: async (parent, child) => {
        log.push(`add ${parent} ${child}`);
        children[parent] = [...(children[parent] ?? []), child];
      },
      removeSubIssue: async (parent, child) => {
        log.push(`remove ${parent} ${child}`);
        children[parent] = (children[parent] ?? []).filter((x) => x !== child);
      },
    };

    await applyAndVerifySubIssueOps(adapter, [
      { op: 'remove', parent: 1, child: 5 },
      { op: 'add', parent: 2, child: 5 },
      { op: 'add', parent: 2, child: 6 },
    ]);

    expect(log).toEqual(['remove 1 5', 'add 2 5', 'add 2 6', 'read 1', 'read 2']);
  });

  test('does nothing when ops is empty', async () => {
    const log: string[] = [];
    const adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'> = {
      getSubIssues: async (parent) => {
        log.push(`read ${parent}`);
        return { supported: true, children: [] };
      },
      addSubIssue: async (parent, child) => void log.push(`add ${parent} ${child}`),
      removeSubIssue: async (parent, child) => void log.push(`remove ${parent} ${child}`),
    };

    await applyAndVerifySubIssueOps(adapter, []);
    expect(log).toEqual([]);
  });

  test('throws when an added child does not read back under its parent', async () => {
    const adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'> = {
      getSubIssues: async () => ({ supported: true, children: [] }),
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    };

    await expect(
      applyAndVerifySubIssueOps(adapter, [{ op: 'add', parent: 1, child: 5 }]),
    ).rejects.toThrow('#5 did not read back as a sub-issue of #1');
  });

  test('throws when a removed child still reads back under its parent', async () => {
    const adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'> = {
      getSubIssues: async () => ({ supported: true, children: [5] }),
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    };

    await expect(
      applyAndVerifySubIssueOps(adapter, [{ op: 'remove', parent: 1, child: 5 }]),
    ).rejects.toThrow('#5 did not read back as removed of #1');
  });

  test('throws when read-back after a remove op returns unread', async () => {
    const adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'> = {
      getSubIssues: async () => ({
        supported: true,
        children: [],
        unread: 'deleted, moved, or not readable with this access',
      }),
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    };

    await expect(
      applyAndVerifySubIssueOps(adapter, [{ op: 'remove', parent: 1, child: 5 }]),
    ).rejects.toThrow('#1 read-back failed: deleted, moved, or not readable with this access');
  });

  test('throws when read-back returns supported: false', async () => {
    const adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'> = {
      getSubIssues: async () => ({ supported: false, children: [] }),
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    };

    await expect(
      applyAndVerifySubIssueOps(adapter, [{ op: 'remove', parent: 1, child: 5 }]),
    ).rejects.toThrow('#1 read-back failed: native sub-issues are not supported');
  });
});

describe('syncSubIssues', () => {
  function adapter(supported = true) {
    const children: Record<number, number[]> = { 1: [] };
    const log: string[] = [];
    const a = {
      forge: 'github',
      getSubIssues: async (p: number) => (supported ? { supported, children: children[p] ?? [] } : { supported, children: [] }),
      addSubIssue: async (p: number, c: number) => void (log.push(`add ${p} ${c}`), (children[p] = [...(children[p] ?? []), c])),
      removeSubIssue: async (p: number, c: number) => void (log.push(`remove ${p} ${c}`), (children[p] = (children[p] ?? []).filter((x) => x !== c))),
    };
    return { a: a as unknown as ForgeAdapter, log };
  }

  test('ignores cross-repo queue keys without writing next["NaN"] or updating their read_at', async () => {
    const readParents: number[] = [];
    const children: Record<number, number[]> = { 1: [] };
    const log: string[] = [];
    const a = {
      forge: 'github',
      getSubIssues: async (p: number) => {
        readParents.push(p);
        return { supported: true, children: children[p] ?? [] };
      },
      addSubIssue: async (p: number, c: number) => void (log.push(`add ${p} ${c}`), (children[p] = [...(children[p] ?? []), c])),
      removeSubIssue: async (p: number, c: number) => void (log.push(`remove ${p} ${c}`), (children[p] = (children[p] ?? []).filter((x) => x !== c))),
    } as unknown as ForgeAdapter;

    const issues: Record<string, SubIssueEntry> = {
      'blackhole#1162': q(1, { forge_parent: { synced: 1, read_at: 'old' } }),
      'blackhole#1163': q(2),
      '5': q(1),
    };
    const next: Record<string, SubIssueEntry> = { ...issues };
    const r = await syncSubIssues(a, issues, next, 't');

    expect(readParents).toEqual([1, 1]);
    expect(log).toEqual(['add 1 5']);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ child: 5, action: 'push', applied: true });
    expect('NaN' in next).toBe(false);
    expect(next['blackhole#1162']).toEqual(q(1, { forge_parent: { synced: 1, read_at: 'old' } }));
    expect(next['blackhole#1163']).toEqual(q(2));
    expect(next['5']).toMatchObject({ epic_parent: 1, forge_parent: { synced: 1, read_at: 't' } });
  });

  test('a dry run writes nothing', async () => {
    const f = adapter();
    const r = await syncSubIssues(f.a, { '5': q(1) }, null, 't');
    expect(f.log).toEqual([]);
    expect(r.rows[0]).toMatchObject({ action: 'push' });
  });

  test('apply writes the link, reads it back and records epic_parent and forge_parent', async () => {
    const f = adapter();
    const next: Record<string, SubIssueEntry> = { '5': q(1) };
    const r = await syncSubIssues(f.a, { '5': q(1) }, next, 't');
    expect(f.log).toEqual(['add 1 5']);
    expect(r.errors).toEqual([]);
    expect(next['5']).toMatchObject({ epic_parent: 1, forge_parent: { synced: 1, read_at: 't' } });
  });

  test('read-back failure marks row unapplied, records the error, and leaves next unsynced', async () => {
    const a = {
      forge: 'github',
      getSubIssues: async () => ({ supported: true, children: [] }),
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    } as unknown as ForgeAdapter;
    const next: Record<string, SubIssueEntry> = { '5': q(1) };
    const r = await syncSubIssues(a, { '5': q(1) }, next, 't');
    expect(r.rows[0]).toMatchObject({ child: 5, action: 'push', applied: false });
    expect(r.errors).toEqual(['#5: writing sub-issues failed: #5 did not read back as a sub-issue of #1']);
    expect(next['5']).toEqual(q(1));
  });

  test('unread read-back after a remove op marks row unapplied and does not clear forge_parent.synced', async () => {
    let reads = 0;
    const a = {
      forge: 'github',
      getSubIssues: async () => {
        reads++;
        return reads === 1
          ? { supported: true, children: [5] }
          : { supported: true, children: [], unread: 'deleted, moved, or not readable with this access' };
      },
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    } as unknown as ForgeAdapter;
    const issues: Record<string, SubIssueEntry> = { '5': q(null, { forge_parent: synced(1) }) };
    const next: Record<string, SubIssueEntry> = { '5': q(null, { forge_parent: synced(1) }) };
    const r = await syncSubIssues(a, issues, next, 't');
    expect(r.rows[0]).toMatchObject({ child: 5, action: 'push', applied: false });
    expect(r.errors).toEqual([
      '#5: writing sub-issues failed: #1 read-back failed: deleted, moved, or not readable with this access',
    ]);
    expect(next['5']?.forge_parent?.synced).toBe(1);
  });

  test('children in sync take their turn: two syncs read all of 25 parents, a dry run records no read', async () => {
    const reads: number[] = [];
    const a = { forge: 'github', getSubIssues: async (p: number) => (reads.push(p), { supported: true, children: [100 + p] }) } as unknown as ForgeAdapter;
    const issues: Record<string, SubIssueEntry> = {};
    for (let p = 1; p <= 25; p++) issues[String(100 + p)] = q(p, { forge_parent: { synced: p, read_at: '2026-12-01' } });

    await syncSubIssues(a, issues, null, '2026-12-02');
    const next = { ...issues };
    await syncSubIssues(a, issues, next, '2026-12-02');
    expect(next['101']).toEqual(q(1, { forge_parent: { synced: 1, read_at: '2026-12-02' } }));
    expect(next['125']).toEqual(issues['125']);
    reads.length = 0;
    const second = await syncSubIssues(a, next, { ...next }, '2026-12-03');
    expect(reads.slice(0, 5).sort((x, y) => x - y)).toEqual([21, 22, 23, 24, 25]);
    expect(second.rows.filter((r) => r.action !== 'deferred')).toEqual([]);
  });

  test('a link the queue does not agree with keeps its recorded parent and still counts as read', async () => {
    const a = { forge: 'github', getSubIssues: async (p: number) => ({ supported: true, children: p === 1 ? [5] : [] }) } as unknown as ForgeAdapter;
    const issues = { '5': q(2, { forge_parent: { synced: null, read_at: 'old' } }), '6': q(1, { forge_parent: { synced: 1, read_at: 'old' } }) };
    const next: Record<string, SubIssueEntry> = { ...issues };
    const r = await syncSubIssues(a, issues, next, 'new');
    expect(r.errors).toHaveLength(1);
    expect(next['5']).toEqual(q(2, { forge_parent: { synced: null, read_at: 'new' } }));
  });

  test('a forge without sub-issues is a skipped notice naming the backend and writes nothing', async () => {
    const f = adapter(false);
    const next: Record<string, SubIssueEntry> = { '5': q(1) };
    const r = await syncSubIssues({ ...f.a, forge: 'gitea' } as ForgeAdapter, { '5': q(1) }, next, 't');
    expect(r.skipped).toBe('unsupported: gitea has no native sub-issues');
    expect(f.log).toEqual([]);
    expect(next['5']).toEqual(q(1));
  });

  test('an unsupported forge exits after probing only the first parent', async () => {
    const readParents: number[] = [];
    const a = {
      forge: 'gitea',
      getSubIssues: async (parent: number) => {
        readParents.push(parent);
        return { supported: false, children: [] };
      },
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    } as unknown as ForgeAdapter;
    const issues: Record<string, SubIssueEntry> = {};
    for (let p = 1; p <= 10; p++) issues[String(100 + p)] = q(p);

    const r = await syncSubIssues(a, issues, null, 't');
    expect(r.skipped).toBe('unsupported: gitea has no native sub-issues');
    expect(r.deferredReads).toEqual([]);
    expect(readParents).toEqual([1]);
  });

  test('probes the first parent, fans out remaining parents concurrently up to DEFAULT_GH_CONCURRENCY, and aborts on error', async () => {
    const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const issues: Record<string, SubIssueEntry> = {};
    for (let p = 1; p <= 12; p++) issues[String(100 + p)] = q(p);

    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const a = {
      forge: 'github',
      getSubIssues: async (parent: number) => {
        order.push(parent);
        active++;
        peak = Math.max(peak, active);
        await delay(parent === 1 ? 15 : (13 - parent) * 3);
        active--;
        return { supported: true, children: [] };
      },
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    } as unknown as ForgeAdapter;

    const r = await syncSubIssues(a, issues, null, 't');
    expect(order[0]).toBe(1);
    expect(peak).toBe(DEFAULT_GH_CONCURRENCY);
    expect(r.rows.map((row) => row.child)).toEqual(Array.from({ length: 12 }, (_, i) => 101 + i));

    // Error during fan-out aborts without dispatching all remaining parents.
    const failDispatched: number[] = [];
    const failing = {
      forge: 'github',
      getSubIssues: async (parent: number) => {
        failDispatched.push(parent);
        await delay(15);
        if (parent === 3) throw new Error('gh: API rate limit exceeded (HTTP 403)');
        return { supported: true, children: [] };
      },
      addSubIssue: async () => {},
      removeSubIssue: async () => {},
    } as unknown as ForgeAdapter;
    const manyIssues: Record<string, SubIssueEntry> = {};
    for (let p = 1; p <= 20; p++) manyIssues[String(100 + p)] = q(p);
    await expect(syncSubIssues(failing, manyIssues, null, 't')).rejects.toThrow('HTTP 403');
    expect(failDispatched.length).toBeLessThan(20);
  });
});
