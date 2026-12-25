import type { ForgeAdapter, ForgeIssue } from './types.ts';
import { paretoPriority, reconcileParetoLabels, upsertParetoLine, upsertRationaleLine } from '../pareto.ts';

// One wrapper over the ForgeAdapter issue/label verbs, so every forge re-scores with the same `Pareto:`
// body line and `pareto:P1..P4` label (V-PARETO-02) without a per-adapter edit. Adapter errors
// propagate: a filing that cannot be labelled is never silently left unlabelled.

type Scoring = { gain: number; effort: number; rationale?: string };

/** Returns true when it wrote to the forge, false when the issue already carried the line and label. */
export async function rescoreIssue(adapter: ForgeAdapter, issue: Pick<ForgeIssue, 'number' | 'body' | 'labels'>, scoring: Scoring): Promise<boolean> {
  const annotated = scoring.rationale === undefined ? issue.body : upsertRationaleLine(issue.body, scoring.rationale);
  const body = upsertParetoLine(annotated, scoring);
  if (body !== issue.body) await adapter.issueEdit(issue.number, { body });
  return (await labelScore(adapter, issue, scoring)) || body !== issue.body;
}

/** The label half of `rescoreIssue`, alone on an issue whose body is not the campaign's to edit. Returns true when it wrote. */
export async function labelScore(adapter: ForgeAdapter, issue: Pick<ForgeIssue, 'number' | 'labels'>, { gain, effort }: Scoring): Promise<boolean> {
  const { add, remove } = reconcileParetoLabels(issue.labels.map((l) => l.name), paretoPriority(gain, effort));
  const entity = { type: 'issue' as const, number: issue.number };
  if (remove.length) await adapter.labelRemove(entity, remove);
  if (add.length) await adapter.labelAdd(entity, add);
  return remove.length > 0 || add.length > 0;
}
