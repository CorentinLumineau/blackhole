import { createHash, randomBytes } from 'node:crypto';
import type { OwnerDecision } from './campaign-status/types.ts';

const HOLD_ANSWER = /^hold\b/i;

export const isHold = (d: { answer?: unknown }): boolean => typeof d.answer === 'string' && HOLD_ANSWER.test(d.answer.trim());

const CARD_HOLD = / → hold\b[^→]*$/i;

/**
 * Also a `Hold` on a PR or BR card, which is recorded in the text only. The card promises that it changes nothing and the
 * next round asks again, so it is never in force for a reader (`holdInForce`), but it releases nothing either.
 */
export const saysHold = (d: OwnerDecision): boolean => isHold(d) || (d.answer === undefined && CARD_HOLD.test(d.text));

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
};

/** The name a release row gives a hold it saw. The `PD-<n>` id stays out of it: the state merge may renumber it. */
const holdKey = ({ id: _id, renumbered_from: _from, ...hold }: OwnerDecision): string =>
  createHash('sha256').update(canonical(hold)).digest('hex').slice(0, 16);

const covers = (d: OwnerDecision, refs: number[]): boolean => d.refs?.some((ref) => refs.includes(ref)) ?? false;

/** The last row `holds` accepts that no ruling on `refs` released. */
function unreleased(decisions: OwnerDecision[], refs: number[], holds: (d: OwnerDecision) => boolean): OwnerDecision | undefined {
  const rows = decisions.map((d, at) => ({ d, at })).filter(({ d }) => covers(d, refs));
  const releases = rows.filter(({ d }) => !saysHold(d));
  return rows.findLast(
    (hold) =>
      holds(hold.d) &&
      !releases.some((r) => {
        const [held, ruled] = [hold.d.date, r.d.date];
        if (held && ruled && held !== ruled) return ruled > held;
        const seen: unknown = r.d.releases;
        return held && ruled && Array.isArray(seen) ? seen.includes(holdKey(hold.d)) : r.at > hold.at;
      }),
  )?.d;
}

/**
 * The hold still in force for one of `refs`, the last in the file when several are. A ruling on them that is no hold
 * (`saysHold`) releases a hold when it is dated later, or on the same day when its `releases` names the hold. A same-day row
 * without `releases` (hand-written, or recorded before the stamp), and an undated one, releases the holds listed before it.
 */
export const holdInForce = (decisions: OwnerDecision[], refs: number[]): OwnerDecision | undefined => unreleased(decisions, refs, isHold);

/** Whether `hold` itself, a card's too, still stands for one of `refs`, whatever other holds do. */
export const stands = (decisions: OwnerDecision[], hold: OwnerDecision, refs: number[]): boolean =>
  saysHold(hold) && unreleased(decisions.filter((d) => !saysHold(d) || d === hold), refs, saysHold) === hold;

/**
 * The owner's instruction in force on one of `refs`: the last ruling on them, unless it answers a question. PR and BR card
 * answers and `resolve: recommended` rows carry the arrow; a gate answer recorded in plain form cannot be told apart, and
 * what the words ask for is not judged. A hold releases nothing, so it is passed over.
 */
export const instructionOn = (decisions: OwnerDecision[], refs: number[]): OwnerDecision | undefined => {
  const last = decisions.findLast((d) => covers(d, refs) && !saysHold(d));
  return last && last.answer === undefined && !last.text.includes(' → ') ? last : undefined;
};

/**
 * `next` as it is recorded after `decisions`. A hold gets a nonce, so that two holds of the same words stay two rows. A
 * release names every hold that stands on this copy, not only those on its own `refs`: a hold may name the PR and its
 * release the issue, and the reader applies the stamp only where the two meet. One recorded elsewhere stays held.
 */
export function stampRuling(decisions: OwnerDecision[], next: OwnerDecision): OwnerDecision {
  if (saysHold(next)) return { ...next, nonce: randomBytes(6).toString('hex') };
  if (!next.refs?.length) return next;
  const seen = decisions.filter((d) => d.refs?.some((ref) => stands(decisions, d, [ref])));
  return { ...next, releases: [...new Set(seen.map(holdKey))].sort() };
}
