import * as path from 'path';
import type { QueueJson } from './campaign-status/types.ts';
import { readDecisionEvents } from './decision-events.ts';
import { appendJsonl, readJsonFile, readJsonl } from './fs.ts';
import type { GateName, GateResult, LandAnswer } from './land/evaluate.ts';

// The shadow of `land` (ADR-147, implementation step 2): one row per answer of the dry run beside what the merge protocol did, and
// the exit condition computed from those rows and the landings of `decisions.jsonl`. Nothing here steers a merge.

export const LOG_FILE = 'land-shadow.jsonl';
export const REQUIRED_STREAK = 30;

/** Where the protocol stopped, and the gates of ADR-147 § 3 that check the same thing; none for a step that § 7 removes. */
const STEP_GATES: Readonly<Record<string, readonly GateName[]>> = {
  '0': ['hold'],
  '0.4': ['stack'],
  '0.5': ['mergeable'],
  '0.6': ['external-review'],
  '0.7': ['children'],
  '0.8': ['base'],
  '1': [],
  '2': ['ci'],
  '2.5': ['review'],
  '2.5-promotion': [],
  '2.6': ['staged'],
  '2.7': ['ci'],
  '3': [],
  '4': ['claim', 'risk'],
  tip: ['target'],
};
/** `merge` is the row written right before the merge call; every other value is a stop at that step. */
export const AT_VALUES: readonly string[] = ['merge', ...Object.keys(STEP_GATES).sort()];

export type ShadowRow = {
  ts: string;
  id: string;
  pr: number;
  head: string | null;
  at: string;
  answer: LandAnswer['answer'];
  gate: GateResult['gate'] | null;
  gates: { gate: GateResult['gate']; answer: GateResult['answer']; code?: string }[];
  forge: string;
  mode: string;
};
type Explanation = { ts: string; explains: string; reason: string };

export type RowClass = 'agree' | 'stricter' | 'unsafe' | 'dropped' | 'masked' | 'blind';

const isRow = (v: unknown): v is ShadowRow => {
  const r = v as Partial<ShadowRow> | null;
  return typeof r === 'object' && r !== null && typeof r.id === 'string' && typeof r.pr === 'number' && typeof r.ts === 'string' && typeof r.at === 'string' && Array.isArray(r.gates);
};
const isExplanation = (v: unknown): v is Explanation => {
  const e = v as Partial<Explanation> | null;
  return typeof e === 'object' && e !== null && typeof e.explains === 'string' && typeof e.reason === 'string';
};

export const readShadowLog = (campaignDir: string): { rows: ShadowRow[]; explained: Set<string> } => {
  const file = path.join(campaignDir, LOG_FILE);
  return { rows: readJsonl(file, isRow), explained: new Set(readJsonl(file, isExplanation).map((e) => e.explains)) };
};

const comparison = ({ head, at, answer, gates }: ShadowRow): string =>
  JSON.stringify([head, at, answer, gates.map((g) => [g.gate, g.answer, g.code])]);

/** Appends `row` unless the last row of its pull request says the same; answers whether it did. */
export const appendRow = (campaignDir: string, row: ShadowRow): boolean => {
  const last = readShadowLog(campaignDir).rows.findLast((r) => r.pr === row.pr);
  if (last && comparison(last) === comparison(row)) return false;
  appendJsonl(path.join(campaignDir, LOG_FILE), [row]);
  return true;
};

export const appendExplanation = (campaignDir: string, explains: string, reason: string, ts: string): void =>
  appendJsonl(path.join(campaignDir, LOG_FILE), [{ ts, explains, reason } satisfies Explanation]);

export const classifyRow = (row: ShadowRow): RowClass => {
  if (row.gates.some((g) => g.code === 'unreadable')) return 'blind';
  if (row.at === 'merge') return row.answer === 'merge' ? 'agree' : 'stricter';
  const names = STEP_GATES[row.at] ?? [];
  if (row.answer === 'merge') return names.length === 0 ? 'dropped' : 'unsafe';
  const ran = row.gates.filter((g) => (names as readonly string[]).includes(g.gate));
  return ran.length > 0 && ran.every((g) => g.answer === 'pass') ? 'masked' : 'agree';
};

type Open = { row: string; pr: number; class: RowClass; at: string; answer: string; gate: string | null };

/** `stops` are the readable stops since the oldest counted landing; `blind` the landings that are no evidence either way. */
export type ShadowReport = {
  met: boolean;
  streak: number;
  required: number;
  stops: number;
  blind: number;
  last_unsafe: string | null;
  open: Open[];
};

/** The first `merge` event of each pull request the campaign itself merged. */
const landings = (campaignDir: string): { pr: number; ts: number }[] => {
  const events = readDecisionEvents(campaignDir).filter((e) => e.action === 'merge' && e.refs.pr !== undefined);
  if (events.length === 0) return [];
  const queue = readJsonFile(path.join(campaignDir, 'queue.json'), 'queue.json') as QueueJson;
  const first = new Map<number, number>();
  for (const event of events) {
    if (!event.refs.issues.some((n) => (queue.issues?.[String(n)] as { merged_by?: string } | undefined)?.merged_by === 'blackhole')) continue;
    const ts = Date.parse(event.ts);
    first.set(event.refs.pr!, Math.min(ts, first.get(event.refs.pr!) ?? ts));
  }
  return [...first].map(([pr, ts]) => ({ pr, ts }));
};

/** Whether the exit condition of ADR-147 step 2 is met: an `unsafe` row restarts the count, and no difference since stays unexplained. */
export const report = (campaignDir: string): ShadowReport => {
  const { rows, explained } = readShadowLog(campaignDir);
  const time = (row: ShadowRow): number => Date.parse(row.ts);
  const lastUnsafe = rows.findLast((r) => classifyRow(r) === 'unsafe');
  const since = lastUnsafe ? time(lastUnsafe) : -Infinity;
  const open: Open[] = [];
  const note = (r: ShadowRow, kind: RowClass): void => {
    if (!explained.has(r.id)) open.push({ row: r.id, pr: r.pr, class: kind, at: r.at, answer: r.answer, gate: r.gate });
  };

  const started = rows.length > 0 ? time(rows[0]!) : Infinity;
  const counted: number[] = [];
  let blind = 0;
  for (const landing of landings(campaignDir)) {
    if (landing.ts < started || landing.ts <= since) continue;
    const row = rows.findLast((r) => r.pr === landing.pr && time(r) <= landing.ts);
    const kind = row?.at === 'merge' ? classifyRow(row) : 'blind';
    if (kind === 'blind') blind += 1;
    else if (kind === 'agree' || explained.has(row!.id)) counted.push(landing.ts);
    else note(row!, kind);
  }

  const oldest = Math.min(...counted);
  let stops = 0;
  for (const row of rows) {
    if (row.at === 'merge' || time(row) <= since) continue;
    const kind = classifyRow(row);
    if (kind === 'blind') continue;
    if (time(row) >= oldest) stops += 1;
    if (kind === 'dropped' || kind === 'masked') note(row, kind);
  }

  const streak = counted.length;
  const met = streak >= REQUIRED_STREAK && stops > 0 && open.length === 0;
  return { met, streak, required: REQUIRED_STREAK, stops, blind, last_unsafe: lastUnsafe?.id ?? null, open };
};
