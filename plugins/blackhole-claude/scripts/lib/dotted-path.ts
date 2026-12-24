import { isObject } from './worker-json/predicates.ts';

// Reads and writes one `a.b.c` key of a parsed JSON object in place.

/** The value at `dotted`, undefined when any segment is absent. */
export const getPath = (obj: Record<string, unknown>, dotted: string): unknown => {
  let cur: unknown = obj;
  for (const seg of dotted.split('.')) {
    if (!isObject(cur) || !Object.hasOwn(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
};

/** Sets `dotted` to `value`, creating missing parents; false (nothing written) when a parent holds a non-object. */
export const setPath = (obj: Record<string, unknown>, dotted: string, value: unknown): boolean => {
  const segs = dotted.split('.');
  let cur = obj;
  for (const seg of segs.slice(0, -1)) {
    if (!Object.hasOwn(cur, seg)) {
      cur[seg] = {};
    } else if (!isObject(cur[seg])) {
      return false;
    }
    cur = cur[seg] as Record<string, unknown>;
  }
  cur[segs[segs.length - 1]] = value;
  return true;
};

/** Deletes `dotted`, then every parent object the delete left empty. */
export const deletePath = (obj: Record<string, unknown>, dotted: string): void => {
  const segs = dotted.split('.');
  const chain: Record<string, unknown>[] = [obj];
  for (const seg of segs.slice(0, -1)) {
    const next = chain[chain.length - 1][seg];
    if (!isObject(next)) return;
    chain.push(next);
  }
  delete chain[chain.length - 1][segs[segs.length - 1]];
  for (let i = chain.length - 1; i > 0 && Object.keys(chain[i]).length === 0; i--) delete chain[i - 1][segs[i - 1]];
};
