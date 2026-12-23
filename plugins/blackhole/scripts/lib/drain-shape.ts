// The shape of a drain milestone's exit condition, apart from `pr-drain.ts` which evaluates it: the state write guard
// checks the shape on every write, and must not load the scheduling and forge modules the evaluation needs.

const FIELDS = ['prs', 'stale_hours'];

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isNumberList = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.every((n) => Number.isInteger(n) && n > 0) && new Set(v).size === v.length;

/** Why `raw` is not an exit condition, or null. */
export function drainError(raw: unknown): string | null {
  if (!isObject(raw)) return 'drain is not an object';
  const keys = Object.keys(raw);
  if (!keys.length) return `drain is empty; it holds ${FIELDS.join(', ')}`;
  const unknown = keys.find((k) => !FIELDS.includes(k));
  if (unknown) return `drain has unknown field ${JSON.stringify(unknown)}; valid fields: ${FIELDS.join(', ')}`;
  if (raw.prs !== undefined && !isNumberList(raw.prs)) return 'drain prs is not a non-empty list of distinct pull request numbers';
  const hours = raw.stale_hours;
  if (hours !== undefined && !(typeof hours === 'number' && Number.isFinite(hours) && hours > 0)) return 'drain stale_hours is not a positive number';
  return null;
}
