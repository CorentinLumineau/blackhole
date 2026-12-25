// merge-risk.md § After the decision — whether the owner's recorded answer lets one held pull request merge.

import { isAffirmativeAnswer, isTwinAsk, questionOf, shareItem } from '../concept-approval.ts';
import type { OwnerDecision } from '../campaign-status/types.ts';
import { RISK_CATEGORIES, type MergeRiskVerdict } from './merge-risk.ts';

/** What the hold is about; `automerge` and `comment` only repeat it. */
export type HeldVerdict = Pick<MergeRiskVerdict, 'own_pr' | 'reasons'>;

export const isFullSha = (value: string): boolean => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The verdict `merge-risk.ts` printed. Throws when its fields contradict each other, so a trimmed copy is no verdict. */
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

/**
 * The words the question must hold: the head and everything the verdict holds the pull request for. On one line, because
 * a parked question is one, and in brackets, so that a longer path or an extra category never passes for a shorter one.
 */
export const holdSummary = (head: string, { own_pr, reasons }: HeldVerdict): string =>
  `[${[`head ${head}`, ...(own_pr ? [] : ['own_pr: false']), ...reasons.map((r) => `${r.category}: ${r.paths.join(', ')}`)].join('; ')}]`.replace(/\s+/g, ' ');

/** Why the answers recorded for `id` do not let the pull request merge, or null when they do. */
export const mergeRefusal = (rows: OwnerDecision[], id: string, summary: string): string | null => {
  const own = rows.filter((row) => row.id === id);
  if (own.length === 0) return `no recorded answer has the id ${id}`;
  const approves = (row: OwnerDecision): boolean => typeof row.answer === 'string' && isAffirmativeAnswer(row.answer);
  const refusal = own.find((row) => !approves(row));
  if (refusal) return `${id} was answered ${JSON.stringify(refusal.answer ?? null)}, which is no bare approval`;
  if (!own.every((row) => questionOf(row)?.includes(summary))) return `the question of ${id} does not name this head and this verdict`;
  const asked = (row: OwnerDecision) => ({ ...row, question: questionOf(row) });
  const twin = rows.find((row) => !approves(row) && own.some((o) => shareItem(o.refs, row.refs) && isTwinAsk(asked(o), asked(row))));
  return twin ? `${twin.id}, the same question, was answered ${JSON.stringify(twin.answer ?? null)}` : null;
};
