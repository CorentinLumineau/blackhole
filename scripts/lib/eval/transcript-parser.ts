import type { Finding, ReviewerInput } from './types.ts';
import { FixtureError } from './types.ts';

export interface ToolCallEvent {
  name: string;
  id: string | null;
  input: Record<string, unknown>;
}

export interface TraceBlock {
  type: 'tool_use' | 'text';
  name?: string;
  id?: string | null;
  chars?: number;
  markdown?: boolean | null;
  text?: string;
}

/** A call, or the return of an earlier one, in the order the run produced them. */
export type TraceEvent = { call: ToolCallEvent } | { returned: string; failed: boolean };

export interface ToolTrace {
  toolCalls: ToolCallEvent[];
  blocks: TraceBlock[];
  events: TraceEvent[];
}

export interface StreamResultRecord {
  type: 'result';
  subtype?: string;
  stop_reason?: string;
  num_turns?: number;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  duration_ms?: number;
  usage?: Record<string, unknown>;
  modelUsage?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

export function textLength(block: { text?: unknown; chars?: unknown }): number {
  const length = typeof block.text === 'string' ? block.text.length : block.chars;
  return typeof length === 'number' && Number.isSafeInteger(length) && length > 0 ? length : 0;
}

export function markdownStructure(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    /^ {0,3}#{1,6}\s+\S|^\s*(?:[-*+]|\d+[.)])\s+\S|^\s*\|.*\|\s*$/m.test(text)
  );
}

export function textMarkdown(block: { text?: unknown; markdown?: unknown }): boolean | null {
  if (typeof block.text === 'string') return markdownStructure(block.text);
  return typeof block.markdown === 'boolean' ? block.markdown : null;
}

function extractContentBlocks(obj: unknown): Array<Record<string, unknown>> {
  if (!obj || typeof obj !== 'object') return [];
  const rec = obj as { type?: unknown; message?: { content?: unknown } };
  if ((rec.type !== 'assistant' && rec.type !== 'user') || !Array.isArray(rec.message?.content)) return [];
  const blocks = rec.message.content.filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'));
  // A user record is the return of a call, or a prompt, which is no output of the run.
  return rec.type === 'user' ? blocks.filter((b) => b.type === 'tool_result') : blocks;
}

export function parseTranscriptString(jsonl: string): ToolTrace {
  const toolCalls: ToolCallEvent[] = [];
  const blocks: TraceBlock[] = [];
  const events: TraceEvent[] = [];
  const lines = jsonl.split('\n').filter((l) => l.trim());

  for (const line of lines) {
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    for (const block of extractContentBlocks(obj)) {
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        const input =
          block.input && typeof block.input === 'object' && !Array.isArray(block.input)
            ? (block.input as Record<string, unknown>)
            : {};
        const id = typeof block.id === 'string' ? block.id : null;
        const call = { name: block.name, id, input };
        toolCalls.push(call);
        events.push({ call });
        blocks.push({ type: 'tool_use', name: block.name, id });
      } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        events.push({ returned: block.tool_use_id, failed: block.is_error === true });
      } else if (block.type === 'text') {
        blocks.push({
          type: 'text',
          chars: textLength(block),
          markdown: textMarkdown(block),
          ...(typeof block.text === 'string' ? { text: block.text } : {}),
        });
      }
    }
  }

  return { toolCalls, blocks, events };
}

/** The text of each tool result that is marked as failed. */
export function failedReturns(jsonl: string): string[] {
  const texts: string[] = [];
  for (const line of jsonl.split('\n')) {
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    for (const { type, is_error, content } of extractContentBlocks(obj)) {
      if (type !== 'tool_result' || is_error !== true) continue;
      const parts: unknown[] = Array.isArray(content) ? content.map((part) => (part as { text?: unknown } | null)?.text) : [content];
      texts.push(parts.filter((part) => typeof part === 'string').join('\n'));
    }
  }
  return texts;
}

export function lastResult(jsonl: string): StreamResultRecord | null {
  let last: StreamResultRecord | null = null;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as { type?: unknown };
      if (obj && obj.type === 'result') last = obj as StreamResultRecord;
    } catch {
      continue;
    }
  }
  return last;
}

/** Extracts a JSON payload from raw text (either plain JSON or a fenced ```json block). */
export function extractJsonFromText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fenced block extraction
  }
  const fenced = [...trimmed.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)];
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(fenced[i][1].trim());
    } catch {
      continue;
    }
  }
  return null;
}

function isValidFinding(value: unknown): value is Finding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const f = value as Record<string, unknown>;
  return (
    typeof f.vcode === 'string' &&
    f.vcode.trim() !== '' &&
    typeof f.severity === 'string' &&
    f.severity.trim() !== '' &&
    typeof f.file === 'string' &&
    typeof f.line === 'number' &&
    Number.isFinite(f.line) &&
    typeof f.summary === 'string' &&
    f.summary.trim() !== ''
  );
}

/** Extracts and structurally validates a `ReviewerInput` object from a sanitized reviewer transcript. */
export function parseReviewerInputFromTranscript(fixtureId: string, jsonl: string): ReviewerInput {
  const res = lastResult(jsonl);
  if (!res) {
    throw new FixtureError(`reviewer fixture ${fixtureId}: transcript has no result record`);
  }
  if (typeof res.result !== 'string' || !res.result.trim()) {
    throw new FixtureError(`reviewer fixture ${fixtureId}: result record has no result text`);
  }
  const parsed = extractJsonFromText(res.result);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new FixtureError(`reviewer fixture ${fixtureId}: result text does not contain a JSON ReviewerInput object`);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.status !== 'complete' && obj.status !== 'error') {
    throw new FixtureError(`reviewer fixture ${fixtureId}: ReviewerInput.status must be "complete" or "error"`);
  }
  if (!Array.isArray(obj.findings)) {
    throw new FixtureError(`reviewer fixture ${fixtureId}: ReviewerInput.findings must be an array`);
  }
  for (let i = 0; i < obj.findings.length; i += 1) {
    if (!isValidFinding(obj.findings[i])) {
      throw new FixtureError(
        `reviewer fixture ${fixtureId}: ReviewerInput.findings[${i}] is missing required Finding fields (vcode, severity, file, line, summary)`,
      );
    }
  }
  return obj as unknown as ReviewerInput;
}
