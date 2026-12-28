/**
 * Parses a single JSONL line into a plain JSON object (`Record<string, unknown>`).
 * Returns `null` for blank lines, non-object JSON values (`null`, arrays, primitives),
 * and malformed JSON.
 */
export function parseJsonlObject(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Yields each plain JSON object line in a JSONL string, skipping blank, malformed, and non-object lines. */
export function* iterJsonlObjects(text: string): Generator<Record<string, unknown>> {
  for (const line of text.split('\n')) {
    const obj = parseJsonlObject(line);
    if (obj) yield obj;
  }
}
