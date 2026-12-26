import { mapWithConcurrency } from './bounded-concurrency.ts';
import { isSameRepoKey } from './campaign-status/queue.ts';
import { DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit } from './forge-adapter/cli.ts';
import type { ForgeAdapter, SubIssueList } from './forge-adapter/types.ts';

// Mirrors a queue issue's `epic_parent` to a native GitHub sub-issue link and reads a forge-added
// parent back (forge-sync.md § 6.8). The queue stays the source of truth: a forge sub-issue edge
// only ever becomes `epic_parent`, never a `depends_on` edge, so a tree the queue does not
// schedule by cannot block a merge. Same three-way rule as the dependency sync, against the parent
// recorded at the last sync (`forge_parent.synced`).

/** Parents read per sync; the rest wait for the next run, oldest read first. */
export const SUB_ISSUE_PARENT_READ_BUDGET = 20;
/** Sub-issue adds and removes per sync; the rest wait for the next run. */
export const SUB_ISSUE_WRITE_BUDGET = 30;

/** The parent the last sync saw on the forge (null: none) and when that parent was last read. */
export type ForgeParentState = { synced: number | null; read_at?: string };

export type SubIssueEntry = { status?: string; epic_parent?: number | null; forge_parent?: ForgeParentState };

export type SubIssueOp = { op: 'add' | 'remove'; parent: number; child: number };

export type SubIssueRow = {
  child: number;
  /** The queue's `epic_parent` before the sync. */
  queue: number | null;
  /** The parent the forge lists the child under. */
  forge: number | null;
  action: 'none' | 'adopt' | 'push' | 'failed' | 'deferred';
  ops: SubIssueOp[];
  /** The child's new `epic_parent`. */
  epicParent: number | null;
  /** The child's new `forge_parent.synced`. */
  synced: number | null;
  reason?: string;
  /** False on a dry run or when a write did not read back; set by `syncSubIssues`. */
  applied?: boolean;
};

const SATISFIED = new Set(['merged', 'closed']);
const live = (e: SubIssueEntry) => !SATISFIED.has(e.status ?? '');

/** Every parent a live child names in the queue or recorded at the last sync, oldest read first, split at the read budget. */
export function parentsToRead(issues: Record<string, SubIssueEntry>): { read: number[]; deferred: number[] } {
  const readAt = new Map<number, string>();
  for (const [key, e] of Object.entries(issues)) {
    if (!isSameRepoKey(key) || !live(e)) continue;
    for (const p of [e.epic_parent, e.forge_parent?.synced]) {
      if (p == null) continue;
      const at = e.forge_parent?.read_at ?? '';
      const seen = readAt.get(p);
      readAt.set(p, seen === undefined || at < seen ? at : seen);
    }
  }
  const ordered = [...readAt].sort(([a, ta], [b, tb]) => (ta < tb ? -1 : ta > tb ? 1 : a - b)).map(([p]) => p);
  return { read: ordered.slice(0, SUB_ISSUE_PARENT_READ_BUDGET), deferred: ordered.slice(SUB_ISSUE_PARENT_READ_BUDGET) };
}

/**
 * `children` is the forge's child list of each parent that was read, keyed by parent number; `unread` the reason of each one
 * the forge could not answer for. A child whose queue or recorded parent was not read is deferred, never guessed. The
 * exception is a child the queue moved away from an unread parent: it is linked to its new one, which the forge refuses while the old link stands.
 */
export function planSubIssues(issues: Record<string, SubIssueEntry>, children: Record<string, number[]>, unread: Record<string, string> = {}): SubIssueRow[] {
  const rows: SubIssueRow[] = [];
  let writes = 0;
  for (const [key, e] of Object.entries(issues).filter(([k]) => isSameRepoKey(k)).sort(([a], [b]) => Number(a) - Number(b))) {
    if (!live(e)) continue;
    const child = Number(key);
    const queue = e.epic_parent ?? null;
    const hasLast = e.forge_parent !== undefined;
    const last = e.forge_parent?.synced ?? null;
    const holder = Object.entries(children).find(([, list]) => list.includes(child));
    const forge = holder ? Number(holder[0]) : null;
    const row = (action: SubIssueRow['action'], ops: SubIssueOp[], epicParent: number | null, synced: number | null, reason?: string): SubIssueRow => ({
      child, queue, forge, action, ops, epicParent, synced, ...(reason ? { reason } : {}),
    });

    const missing = [queue, last].find((p) => p !== null && children[String(p)] === undefined);
    const movedOn = queue !== null && missing !== queue && unread[String(missing)] !== undefined;
    if (missing != null && !movedOn && (forge === null || missing === queue)) {
      const why = unread[String(missing)];
      rows.push(row('deferred', [], queue, last, why ? `#${missing} not read: ${why}` : 'parent read deferred by the per-sync read budget'));
      continue;
    }

    let planned: SubIssueRow;
    if (queue === forge) {
      if (queue === null && !hasLast) continue;
      if (hasLast && last === forge) continue;
      planned = row('none', [], queue, forge);
    } else if (queue === null) {
      // Cleared in the queue since the last sync: take the child off the parent we set. Otherwise the forge added it.
      planned = hasLast && last === forge
        ? row('push', [{ op: 'remove', parent: forge as number, child }], null, null)
        : row('adopt', [], forge, forge);
    } else if (hasLast && last === queue) {
      planned = row('adopt', [], forge, forge);
    } else if (forge === null) {
      planned = row('push', [{ op: 'add', parent: queue, child }], queue, queue);
    } else if (hasLast && last === forge) {
      planned = row('push', [{ op: 'remove', parent: forge, child }, { op: 'add', parent: queue, child }], queue, queue);
    } else {
      planned = row('failed', [], queue, last, `#${child} is a sub-issue of #${forge} on the forge, which the queue never set; not replaced`);
    }

    if (writes + planned.ops.length > SUB_ISSUE_WRITE_BUDGET) {
      rows.push(row('deferred', [], queue, last, 'sub-issue write budget reached'));
      continue;
    }
    writes += planned.ops.length;
    rows.push(planned);
  }
  return rows;
}

export type SubIssueSync = {
  rows: SubIssueRow[];
  /** Parents whose read waits for the next sync. */
  deferredReads: number[];
  /** Set when the forge has no native sub-issues: the stage did nothing. */
  skipped: string | null;
  /** Parents the forge could not answer for, with the reason: no link of theirs was changed. */
  unread: Record<string, string>;
  errors: string[];
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Applies `ops` in order against `adapter`, then reads back each touched parent and throws if any
 * operation did not take effect on the forge.
 */
export async function applyAndVerifySubIssueOps(
  adapter: Pick<ForgeAdapter, 'getSubIssues' | 'addSubIssue' | 'removeSubIssue'>,
  ops: readonly SubIssueOp[],
): Promise<void> {
  for (const op of ops) {
    await (op.op === 'add' ? adapter.addSubIssue(op.parent, op.child) : adapter.removeSubIssue(op.parent, op.child));
  }
  for (const parent of new Set(ops.map((o) => o.parent))) {
    const res = await adapter.getSubIssues(parent);
    if (!res.supported) {
      throw new Error(`#${parent} read-back failed: native sub-issues are not supported`);
    }
    if (res.unread !== undefined) {
      throw new Error(`#${parent} read-back failed: ${res.unread}`);
    }
    const back = res.children;
    const mismatch = ops.find((op) => op.parent === parent && back.includes(op.child) !== (op.op === 'add'));
    if (mismatch) {
      throw new Error(`#${mismatch.child} did not read back as ${mismatch.op === 'add' ? 'a sub-issue' : 'removed'} of #${parent}`);
    }
  }
}

/**
 * Reads the parents (a read failure, a 403 included, aborts the run), plans, and with `next` set
 * writes the forge and records `epic_parent` and `forge_parent` into `next` only for a child whose
 * link reads back as planned. Every other child whose parents were read, or could not be, gets the new read time only.
 */
export async function syncSubIssues(
  adapter: ForgeAdapter,
  issues: Record<string, SubIssueEntry>,
  next: Record<string, SubIssueEntry> | null,
  now: string,
): Promise<SubIssueSync> {
  const { read, deferred } = parentsToRead(issues);
  const result: SubIssueSync = { rows: [], deferredReads: deferred, skipped: null, unread: {}, errors: [] };
  const children: Record<string, number[]> = {};
  const take = (parent: number, list: SubIssueList): void => {
    if (list.unread === undefined) children[String(parent)] = list.children;
    else result.unread[String(parent)] = list.unread;
  };
  if (read.length > 0) {
    const firstParent = read[0]!;
    const first = await adapter.getSubIssues(firstParent);
    if (!first.supported) {
      result.skipped = `unsupported: ${adapter.forge} has no native sub-issues`;
      result.deferredReads = [];
      return result;
    }
    take(firstParent, first);

    if (read.length > 1) {
      const readConcurrency = Math.min(DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit());
      const rest = await mapWithConcurrency(read.slice(1), readConcurrency, async (parent) => ({
        parent,
        list: await adapter.getSubIssues(parent),
      }));
      for (const { parent, list } of rest) {
        if (!list.supported) {
          result.skipped = `unsupported: ${adapter.forge} has no native sub-issues`;
          result.deferredReads = [];
          return result;
        }
        take(parent, list);
      }
    }
  }

  result.rows = planSubIssues(issues, children, result.unread);
  if (!next) return result;
  for (const row of result.rows) {
    if (row.action === 'deferred') continue;
    if (row.action === 'failed') {
      result.errors.push(row.reason!);
      continue;
    }
    try {
      await applyAndVerifySubIssueOps(adapter, row.ops);
      row.applied = true;
      next[String(row.child)] = { ...next[String(row.child)], epic_parent: row.epicParent, forge_parent: { synced: row.synced, read_at: now } };
    } catch (error) {
      row.applied = false;
      result.errors.push(`#${row.child}: writing sub-issues failed: ${message(error)}`);
    }
  }
  // A child that needed no write was read too: without its new `read_at` the same oldest parents fill the read budget on every sync.
  for (const [key, entry] of Object.entries(next)) {
    if (!isSameRepoKey(key)) continue;
    const named = [entry.epic_parent, entry.forge_parent?.synced].filter((p) => p != null);
    if (!live(entry) || !entry.forge_parent || named.length === 0 || named.some((p) => children[String(p)] === undefined && result.unread[String(p)] === undefined)) continue;
    next[key] = { ...entry, forge_parent: { ...entry.forge_parent, read_at: now } };
  }
  return result;
}
