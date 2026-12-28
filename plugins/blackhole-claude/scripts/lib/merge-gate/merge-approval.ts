// merge-risk.md § After the decision — whether the owner's recorded answer lets one held pull request merge.

import { isAffirmativeAnswer, isTwinAsk, questionOf, shareItem } from '../concept-approval.ts';
import type { OwnerDecision } from '../campaign-status/types.ts';
import { isHold, saysHold, stands } from '../hold-rulings.ts';
import { RISK_CATEGORIES, type MergeRiskVerdict } from './merge-risk.ts';

/** What the hold is about; `automerge` and `comment` only repeat it. */
export type HeldVerdict = Pick<MergeRiskVerdict, 'own_pr' | 'reasons'>;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The verdict `merge-risk.ts` printed. Throws when its flags do not follow from its reasons. */
export const parseHeldVerdict = (raw: unknown): HeldVerdict => {
  if (!isObject(raw)) throw new Error('the verdict must be a JSON object');
  const { low_risk, own_pr, automerge, reasons } = raw;
  if (typeof low_risk !== 'boolean' || typeof own_pr !== 'boolean' || typeof automerge !== 'boolean') {
    throw new Error('the verdict needs boolean low_risk, own_pr and automerge');
  }
  if (!Array.isArray(reasons)) throw new Error('the verdict needs a reasons array');
  const parsed = reasons.map((reason: unknown, i) => {
    const category = RISK_CATEGORIES.find((known) => isObject(reason) && reason.category === known);
    const paths = isObject(reason) ? reason.paths : undefined;
    if (!category) throw new Error(`reasons[${i}] has an unknown category`);
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p): p is string => typeof p === 'string' && p !== '')) {
      throw new Error(`reasons[${i}] needs its paths`);
    }
    return { category, paths };
  });
  if (low_risk !== (parsed.length === 0) || automerge !== (low_risk && own_pr)) throw new Error('the verdict contradicts itself');
  return { own_pr, reasons: parsed };
};

const NOT_OWN = "not the campaign's own pull request";

/**
 * The question that asks for the merge, naming the head and everything the verdict holds the pull request for. The answer
 * counts only for this exact text, so no other wording can turn a yes to something else into a merge. A parked question is one line.
 */
export const mergeQuestion = (pr: number, head: string, { own_pr, reasons }: HeldVerdict): string => {
  const held = [...(own_pr ? [] : [NOT_OWN]), ...reasons.map((r) => `${r.category} (${[...r.paths].sort().join(', ')})`)];
  return `Merge PR #${pr} at head ${head}? Held for: ${held.join('; ') || 'nothing'}`.replace(/\s+/g, ' ');
};

/** Also a free-text decision that begins with the word: asking again is cheaper than a merge the owner did not want. */
const speaksOfHold = (row: OwnerDecision): boolean => saysHold(row) || (row.answer === undefined && isHold({ answer: row.text }));

/** Why the answers recorded for `id` do not let pull request `pr` merge, or null when they do. */
export const mergeRefusal = (rows: OwnerDecision[], id: string, pr: number, question: string): string | null => {
  const own = rows.filter((row) => row.id === id);
  if (own.length === 0) return `no recorded answer has the id ${id}`;
  const approves = (row: OwnerDecision): boolean => typeof row.answer === 'string' && isAffirmativeAnswer(row.answer);
  const refusal = own.find((row) => !approves(row));
  if (refusal) return `${id} was answered ${JSON.stringify(refusal.answer ?? null)}, which is no bare approval`;
  if (!own.every((row) => questionOf(row) === question)) return `${id} asked something else than this pull request, head and verdict`;
  const asked = (row: OwnerDecision) => ({ ...row, question: questionOf(row) });
  const twin = rows.find((row) => !approves(row) && own.some((o) => shareItem(o.refs, row.refs) && isTwinAsk(asked(o), asked(row))));
  if (twin) return `${twin.id}, the same question, was answered ${JSON.stringify(twin.answer ?? null)}`;
  const refs = [pr, ...own.flatMap((row) => row.refs ?? [])];
  const yesAt = rows.findLastIndex((row) => row.id === id);
  const yes = rows[yesAt]!;
  const later = rows.filter((row, at) => (row.date === yes.date ? at > yesAt : row.date > yes.date));
  const isAgainst = (row: OwnerDecision): boolean =>
    (speaksOfHold(row) && (row.refs ?? []).some((ref) => refs.includes(ref))) || (questionOf(row) === question && !approves(row));
  // A later ruling may release a hold for other work, but it does not renew this yes: only what was ruled up to the yes can release one here.
  const upToYes = rows.filter((row) => !later.includes(row));
  const against = later.find(isAgainst) ?? upToYes.find((row) => stands(upToYes, row, refs));
  return against ? `${against.id ?? 'an owner decision'} of ${against.date} speaks against this merge, and ${id} does not answer it` : null;
};
