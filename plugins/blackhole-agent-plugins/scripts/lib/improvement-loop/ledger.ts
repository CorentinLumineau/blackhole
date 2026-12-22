// `.blackhole/metrics/<id>.jsonl`: one line per attempt, kept or discarded, never edited afterwards.

export type LedgerEntry = {
  date: string;
  loop: string;
  commit: string;
  base: string;
  before: number;
  after: number;
  delta: number;
  verdict: 'kept' | 'discarded';
  command_hash: string;
  method_version: string;
  scope_version: number;
  initiative: string;
  milestone: string;
  pr: number | null;
};

const text = (v: unknown): boolean => typeof v === 'string' && v !== '';
const finite = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
const FIELDS: Record<keyof LedgerEntry, (v: unknown) => boolean> = {
  date: (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)),
  loop: text,
  commit: text,
  base: text,
  before: finite,
  after: finite,
  delta: finite,
  verdict: (v) => v === 'kept' || v === 'discarded',
  command_hash: text,
  method_version: text,
  scope_version: Number.isInteger,
  initiative: text,
  milestone: text,
  pr: (v) => v === null || Number.isInteger(v),
};

const parseLine = (line: string, where: string, loop: string): { entry: LedgerEntry } | { error: string } => {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line);
  } catch {
    return { error: `${where}: not JSON` };
  }
  const bad = Object.entries(FIELDS).filter(([key, ok]) => !ok(raw?.[key])).map(([key]) => key);
  if (bad.length) return { error: `${where}: missing or invalid ${bad.join(', ')}` };
  const entry = raw as LedgerEntry;
  if (entry.loop !== loop) return { error: `${where}: loop ${entry.loop} belongs in its own ledger` };
  if (Math.abs(entry.after - entry.before - entry.delta) > 1e-6) return { error: `${where}: delta is not after - before` };
  return { entry };
};

/**
 * The lines a change adds to one loop's ledger. An error when the head file does not start with the
 * whole base file (a rewritten, removed or reordered line), or when an added line is malformed.
 */
export function appendedEntries(base: string, head: string, loop: string): { entries: LedgerEntry[]; errors: string[] } {
  const history = base === '' || base.endsWith('\n') ? base : `${base}\n`;
  if (!(head === base || head.startsWith(history))) return { entries: [], errors: [`${loop}: ledger history was rewritten; only append lines`] };
  const offset = history.split('\n').length;
  const parsed = head.slice(history.length).split('\n').flatMap((line, i) => (line.trim() ? [parseLine(line, `${loop}:${offset + i}`, loop)] : []));
  return {
    entries: parsed.flatMap((p) => ('entry' in p ? [p.entry] : [])),
    errors: parsed.flatMap((p) => ('error' in p ? [p.error] : [])),
  };
}
