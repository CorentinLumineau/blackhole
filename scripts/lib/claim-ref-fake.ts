import type { ClaimHolder, ClaimRecord, ClaimStore, ClaimTip } from './claim-ref.ts';

/** A remote in memory with the server's one rule: a write lands only on the tip its writer read. `beforeWrite` runs another party first. */
export const memoryStore = (opts: { refuses?: boolean } = {}) => {
  const refs = new Map<number, ClaimTip>();
  let next = 0;
  const hooks: { beforeWrite: Array<() => void> } = { beforeWrite: [] };
  const store: ClaimStore = {
    read: (issues) => new Map([...refs].filter(([n]) => !issues || issues.includes(n))),
    write: (writes, { atomic }) => {
      hooks.beforeWrite.shift()?.();
      if (opts.refuses) return { landed: [], reason: 'namespace not allowed' };
      const fits = writes.filter((w) => (refs.get(w.issue)?.oid ?? null) === w.parent);
      const landed = atomic && fits.length !== writes.length ? [] : fits;
      for (const w of landed) refs.set(w.issue, { oid: `o${++next}`, record: w.record });
      return { landed: landed.map((w) => w.issue), ...(landed.length === writes.length ? {} : { reason: 'stale' }) };
    },
  };
  return { store, refs, hooks };
};

export const claimRecord = (who: ClaimHolder, at: number, state: ClaimRecord['state'] = 'held'): ClaimRecord => ({ v: 1, state, ...who, at: new Date(at).toISOString() });
