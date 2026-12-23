const TTL_MS = 15 * 60 * 1000;
const entries = new Map<string, { value: number; until: number }>();

export function cached(key: string, now: number): number | undefined {
  const entry = entries.get(key);
  if (!entry || entry.until < now) return undefined;
  return entry.value;
}

export function remember(key: string, value: number, now: number): void {
  entries.set(key, { value, until: now + TTL_MS });
}
