import { createHash, randomBytes } from 'node:crypto';
import type { OwnerDecision } from './campaign-status/types.ts';

const HOLD_ANSWER = /^hold\b/i;

export const isHold = (d: { answer?: unknown }): boolean => typeof d.answer === 'string' && HOLD_ANSWER.test(d.answer.trim());

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
};

/** The name a release row gives a hold it saw. The `PD-<n>` id stays out of it: the state merge may renumber it. */
const holdKey = ({ id: _id, renumbered_from: _from, ...hold }: OwnerDecision & { renumbered_from?: unknown }): string =>
  createHash('sha256').update(canonical(hold)).digest('hex').slice(0, 16);

const covers = (d: OwnerDecision, refs: number[]): boolean => d.refs?.some((ref) => refs.includes(ref)) ?? false;

/**
 * The hold still in force for one of `refs`, the last in the file when several are. A non-hold ruling on them releases a
 * hold when it is dated later, or on the same day when its `releases` names the hold. A same-day row without `releases`
 * (hand-written, or recorded before the stamp), and an undated one, releases the holds listed before it.
 */
export function holdInForce(decisions: OwnerDecision[], refs: number[]): OwnerDecision | undefined {
  const rows = decisions.map((d, at) => ({ d, at })).filter(({ d }) => covers(d, refs));
  const releases = rows.filter(({ d }) => !isHold(d));
  return rows.findLast(
    (hold) =>
      isHold(hold.d) &&
      !releases.some((r) => {
        const [held, ruled] = [hold.d.date, r.d.date];
        if (held && ruled && held !== ruled) return ruled > held;
        const seen: unknown = r.d.releases;
        return held && ruled && Array.isArray(seen) ? seen.includes(holdKey(hold.d)) : r.at > hold.at;
      }),
  )?.d;
}

/** Whether `hold` itself is in force for `ref`, whatever other holds are. */
export const isInForce = (decisions: OwnerDecision[], hold: OwnerDecision, ref: number): boolean =>
  holdInForce(decisions.filter((d) => !isHold(d) || d === hold), [ref]) === hold;

/**
 * `next` as it is recorded after `decisions`. A hold gets a nonce, so that two holds of the same words stay two rows. A
 * release names every hold in force on this copy, not only those on its own `refs`: a hold may name the PR and its
 * release the issue, and the reader applies the stamp only where the two meet. One recorded elsewhere stays held.
 */
export function stampRuling(decisions: OwnerDecision[], next: OwnerDecision): OwnerDecision {
  if (isHold(next)) return { ...next, nonce: randomBytes(6).toString('hex') };
  if (!next.refs?.length) return next;
  const seen = decisions.filter((d) => isHold(d) && d.refs?.some((ref) => isInForce(decisions, d, ref)));
  return { ...next, releases: [...new Set(seen.map(holdKey))].sort() };
}
