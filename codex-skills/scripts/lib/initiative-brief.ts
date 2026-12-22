import type { InitiativeBrief } from './campaign-status/types.ts';

// The scope an initiative gives every worker of its milestones: what it is for, and what it must leave alone.

/** Rendered length allowed: the text enters every planner, implementer and reviewer prompt of the initiative. */
export const BRIEF_MAX_CHARS = 1500;

const TEXT_FIELDS = ['problem', 'success_kpi'] as const;
const LIST_FIELDS = ['goals', 'not_goals'] as const;
const FIELDS: readonly string[] = [...TEXT_FIELDS, ...LIST_FIELDS];

const isLine = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && !/[\r\n]/.test(v);

/** Why `raw` is not a brief, or null. Every field is optional, but one must be there. */
export function briefError(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'brief is not an object';
  const brief = raw as Record<string, unknown>;
  const keys = Object.keys(brief);
  if (!keys.length) return `brief is empty; it holds ${FIELDS.join(', ')}`;
  const unknown = keys.find((k) => !FIELDS.includes(k));
  if (unknown) return `brief has unknown field ${JSON.stringify(unknown)}; valid fields: ${FIELDS.join(', ')}`;
  for (const f of TEXT_FIELDS) if (brief[f] !== undefined && !isLine(brief[f])) return `brief ${f} is not one line of text`;
  for (const f of LIST_FIELDS) {
    const list = brief[f];
    if (list !== undefined && !(Array.isArray(list) && list.length > 0 && list.every(isLine))) return `brief ${f} is not a non-empty list of one-line strings`;
  }
  const { length } = renderBrief(brief as InitiativeBrief);
  return length > BRIEF_MAX_CHARS ? `brief renders to ${length} characters; the limit is ${BRIEF_MAX_CHARS}` : null;
}

/** The section a worker of the initiative gets in its prompt, verbatim. */
export function renderBrief(brief: InitiativeBrief): string {
  const list = (title: string, items?: string[]): string[] => (items ? [title, ...items.map((i) => `- ${i}`)] : []);
  return [
    '## Goals & Not-Goals',
    ...(brief.problem ? [`Problem: ${brief.problem}`] : []),
    ...list('Goals:', brief.goals),
    ...list('Not-goals (do none of these; in a review, a change that does one is V-YAGNI-01):', brief.not_goals),
    ...(brief.success_kpi ? [`Success KPI: ${brief.success_kpi}`] : []),
  ].join('\n');
}
