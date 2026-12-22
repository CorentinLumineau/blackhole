import { isObject } from './predicates.ts';

export function parseJsonObject(raw: string, label: string): unknown {
  try {
    const parsed = JSON.parse(raw);
    if (!isObject(parsed)) {
      throw new Error(`${label}: expected JSON object`);
    }
    return parsed;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label}: ${message}`);
  }
}

/**
 * The last `json` fence that is not an empty object: a fence before it may be a quoted example. When
 * that last one does not parse and another precedes it, this throws: the caller's scan for bare objects
 * would find the example. A first fence that does not parse gives null. With only empty objects, one is returned.
 */
function extractFencedJson(text: string): unknown | null {
  let empty: unknown | null = null;
  const fences = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/gi)];
  for (const [i, [, body]] of [...fences.entries()].reverse()) {
    let parsed: unknown;
    try {
      parsed = parseJsonObject(body!.trim(), 'fenced json block');
    } catch (error) {
      if (i > 0) throw error;
      return null;
    }
    if (isObject(parsed) && Object.keys(parsed).length > 0) return parsed;
    empty = parsed;
  }
  return empty;
}

interface ObjectSpan {
  start: number;
  end: number;
  body: string;
}

function findBalancedObjectStrings(text: string): ObjectSpan[] {
  const objects: ObjectSpan[] = [];

  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{') {
      continue;
    }

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < text.length; i++) {
      const ch = text[i];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
        continue;
      }

      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          objects.push({ start, end: i + 1, body: text.slice(start, i + 1) });
          break;
        }
      }
    }
  }

  return objects.sort((a, b) => b.end - a.end || a.start - b.start);
}

/**
 * Tries balanced `{...}` spans latest-ending first, and among spans ending at the same
 * place the outermost first, so a top-level return wins over the objects nested inside
 * it and over an unparsable brace in trailing prose. An empty `{}` is never a return, so
 * a trailing one in prose is skipped; any non-empty object wins even without `status`,
 * so a malformed final return still fails validation instead of yielding an earlier
 * example. With only empty objects, the first is returned.
 */
function extractBareObject(text: string): unknown | null {
  let firstEmpty: unknown | null = null;
  for (const candidate of findBalancedObjectStrings(text)) {
    let parsed: unknown;
    try {
      parsed = parseJsonObject(candidate.body, 'bare object');
    } catch {
      continue;
    }
    if (isObject(parsed) && Object.keys(parsed).length > 0) {
      return parsed;
    }
    firstEmpty ??= parsed;
  }
  return firstEmpty;
}

export function extractWorkerJson(text: string): unknown {
  const fenced = extractFencedJson(text);
  if (fenced !== null) {
    return fenced;
  }

  const bare = extractBareObject(text);
  if (bare !== null) {
    return bare;
  }

  throw new Error('no worker JSON found in text');
}
