import * as fs from 'fs';
import { isIsoDate } from './record.ts';
import { MAX_OPTIONS, MIN_OPTIONS, type PendingDecision, type PendingOption } from './pending-decisions.ts';

// JSON input for `campaign-record.ts park` and `resolve` (`--json-in <file|->`). This layer maps
// the JSON fields onto the same inputs the flag form builds and rejects unknown keys; the option
// rules (count, unique labels) stay owned by `pendingDecisionError`, which `addPendingDecision` runs.

export type ParkInput = Pick<PendingDecision, 'question' | 'options' | 'recommended' | 'blocks'> &
  Partial<Pick<PendingDecision, 'evidence' | 'gate'>>;
export type ResolveInput = { id: string; answer: string; date?: string };

const PARK_KEYS = ['question', 'options', 'recommended', 'evidence', 'refs', 'gate'];
const RESOLVE_KEYS = ['id', 'answer', 'date'];

/** Reads the JSON text from a file path, or from stdin when `src` is `-`. */
export const readSource = (src: string): string => fs.readFileSync(src === '-' ? 0 : src, 'utf8');

/** Parses the `--json-in` source into a plain object; empty, unparseable or non-object input throws naming the source. */
export function readJsonIn(src: string, read: (src: string) => string = readSource): Record<string, unknown> {
  let text: string;
  try {
    text = read(src);
  } catch (error) {
    throw new Error(`--json-in ${src === '-' ? 'stdin' : src} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const name = src === '-' ? 'stdin' : src;
  if (!text.trim()) throw new Error(`--json-in ${name} is empty.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`--json-in ${name} is not valid JSON.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`--json-in ${name} must be a JSON object.`);
  return parsed as Record<string, unknown>;
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: string[]): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new Error(`Unknown field${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => `"${k}"`).join(', ')}; allowed: ${allowed.join(', ')}.`);
}

function oneLine(value: unknown, field: string, required = true): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`"${field}" must be a non-empty string.`);
  if (value.includes('\n')) throw new Error(`"${field}" is one line.`);
  return value.trim();
}

/** Park fields from JSON; `recommended` names an option label, as `--recommended` does. */
export function parseParkJson(obj: Record<string, unknown>): ParkInput {
  rejectUnknownKeys(obj, PARK_KEYS);
  const question = oneLine(obj.question, 'question') as string;
  if (!Array.isArray(obj.options)) throw new Error(`"options" must be an array of ${MIN_OPTIONS} to ${MAX_OPTIONS} {label, consequence?} objects.`);
  const options: PendingOption[] = obj.options.map((o, i) => {
    if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error(`"options"[${i}] must be an object.`);
    rejectUnknownKeys(o as Record<string, unknown>, ['label', 'consequence']);
    const label = oneLine((o as Record<string, unknown>).label, `options[${i}].label`) as string;
    const consequence = oneLine((o as Record<string, unknown>).consequence, `options[${i}].consequence`, false);
    return consequence ? { label, consequence } : { label };
  });
  const labels = options.map((o) => o.label);
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) throw new Error(`"options" needs ${MIN_OPTIONS} to ${MAX_OPTIONS} entries, got ${options.length}.`);
  if (new Set(labels).size !== labels.length) throw new Error('"options" has duplicate labels.');
  const recommendedLabel = oneLine(obj.recommended, 'recommended') as string;
  const recommended = labels.indexOf(recommendedLabel);
  if (recommended < 0) throw new Error(`"recommended" must name one of the options (${labels.join(', ')}).`);
  let blocks: number[] = [];
  if (obj.refs !== undefined) {
    if (!Array.isArray(obj.refs) || obj.refs.some((r) => !Number.isInteger(r) || (r as number) <= 0)) {
      throw new Error('"refs" must be an array of positive issue or PR numbers.');
    }
    blocks = [...new Set(obj.refs as number[])];
  }
  const evidence = oneLine(obj.evidence, 'evidence', false);
  const gate = oneLine(obj.gate, 'gate', false);
  return { question, options, recommended, blocks, ...(evidence ? { evidence } : {}), ...(gate ? { gate } : {}) };
}

/** Resolve fields from JSON. */
export function parseResolveJson(obj: Record<string, unknown>): ResolveInput {
  rejectUnknownKeys(obj, RESOLVE_KEYS);
  const id = oneLine(obj.id, 'id') as string;
  if (!/^PD-\d+$/.test(id)) throw new Error(`"id" must be "PD-<n>", got "${id}".`);
  const answer = oneLine(obj.answer, 'answer') as string;
  const date = oneLine(obj.date, 'date', false);
  if (date !== undefined && !isIsoDate(date)) throw new Error(`"date" must be YYYY-MM-DD, got "${date}".`);
  return { id, answer, ...(date ? { date } : {}) };
}
