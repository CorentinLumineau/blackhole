import { createGate, type BenchIo, type Side } from './bench.ts';
import { findGamedChanges, type GuardFinding } from './diff-guard.ts';
import { improvementOf, reachesMinDelta, reproduces } from './gate.ts';
import { appendedEntries, isKept, type KeptEntry } from './ledger.ts';
import { commandHash, LEDGER_DIR, LOOPS_DIR, parseLoopManifest, type LoopManifest } from './manifest.ts';

// Checks what a pull request claims about its improvement loops against a fresh measurement of its
// base and head. Loops are judged by the manifest on the base commit, so no change can set the
// terms it is judged by. Cheap checks run first: a gamed diff or a broken ledger is never measured.

export type LoopIo = BenchIo & {
  /** Files directly under `dir` at that side. */
  list: (side: Side, dir: string) => string[];
  /** File text at that side; '' when absent. */
  read: (side: Side, file: string) => string;
  nameStatus: () => string;
  diff: () => string;
};

export type ResultRow = { loop: string; before: number; after: number; delta: number; verdict: 'pass' | 'fail' };
export type VerifyResult = { ok: boolean; errors: string[]; gamed: GuardFinding[]; rows: ResultRow[] };

/** Float residue (`0.3 - 0.2`) must not make a claim differ from the number a person writes for it. */
const rounded = (n: number): number => Number(n.toPrecision(12));
const keyOf = (loop: string, ...values: number[]): string => [loop, ...values.map(rounded)].join('|');

const HEADER = /^\|\s*metric\s*\|\s*before\s*\|\s*after\s*\|\s*delta\s*\|\s*verdict\s*\|\s*$/i;

/** `loop|before|after|delta` for each `kept` row of the body's `metric | before | after | delta | verdict` tables. */
export function claimsInBody(body: string): string[] {
  const out: string[] = [];
  let inTable = false;
  for (const line of body.split(/\r?\n/).map((l) => l.trim())) {
    if (HEADER.test(line)) inTable = true;
    else if (!line.startsWith('|')) inTable = false;
    else if (inTable) {
      const [metric, before, after, delta, verdict] = line.slice(1).split('|').map((c) => c.trim().replace(/`/g, ''));
      if (verdict?.toLowerCase() === 'kept') out.push(keyOf(metric, Number(before), Number(after), Number(delta)));
    }
  }
  return out;
}

const claimKey = (e: KeptEntry): string => keyOf(e.loop, e.before, e.after, e.delta);

const bodyErrors = (body: string, kept: KeptEntry[]): string[] => {
  const unmatched = claimsInBody(body);
  const missing = kept.map(claimKey).filter((key) => {
    const at = unmatched.indexOf(key);
    if (at !== -1) unmatched.splice(at, 1);
    return at === -1;
  });
  return [
    ...missing.map((k) => `kept ledger line ${k} has no matching row in the PR body table`),
    ...unmatched.map((k) => `PR body row ${k} has no matching kept ledger line`),
  ];
};

/** What is wrong with a kept line before anything is measured. */
const entryErrors = (e: KeptEntry, m: LoopManifest): string[] => [
  ...(e.command_hash === commandHash(m.metric_cmd) ? [] : [`${e.loop}: command_hash is not that of metric_cmd`]),
  ...(e.scope_version === m.scope_version ? [] : [`${e.loop}: scope_version ${e.scope_version}, manifest has ${m.scope_version}`]),
  ...(e.initiative === m.initiative.id ? [] : [`${e.loop}: initiative ${e.initiative}, manifest has ${m.initiative.id}`]),
  ...(reachesMinDelta(m, e.before, e.after) ? [] : [`${e.loop}: kept with a gain of ${improvementOf(m, e.before, e.after)}, below min_delta ${m.min_delta}`]),
];

const loopIds = (io: LoopIo, side: Side, dir: string, ext: string): string[] =>
  io.list(side, dir).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length));

/** The manifest of loop `id` at `side`, or why there is none. */
export function manifestAt(io: LoopIo, side: Side, id: string): ReturnType<typeof parseLoopManifest> {
  const text = io.read(side, `${LOOPS_DIR}/${id}.json`);
  if (!text) return { manifest: null, errors: [`${id}: no manifest on ${side}`] };
  try {
    return parseLoopManifest(JSON.parse(text), id);
  } catch {
    return { manifest: null, errors: [`${id}: manifest is not JSON`] };
  }
}

export function verifyImprovementLoops(io: LoopIo, body: string | null): VerifyResult {
  const errors = loopIds(io, 'head', LOOPS_DIR, '.json').flatMap((id) => manifestAt(io, 'head', id).errors as string[]);
  const kept: KeptEntry[] = [];
  for (const id of new Set([...loopIds(io, 'base', LEDGER_DIR, '.jsonl'), ...loopIds(io, 'head', LEDGER_DIR, '.jsonl')])) {
    const file = `${LEDGER_DIR}/${id}.jsonl`;
    const appended = appendedEntries(io.read('base', file), io.read('head', file), id);
    errors.push(...appended.errors);
    kept.push(...appended.entries.filter(isKept));
  }
  if (body !== null) errors.push(...bodyErrors(body, kept));

  const claims = Map.groupBy(kept, (e) => e.loop);
  const manifests = new Map<string, LoopManifest>();
  const need = (id: string): LoopManifest | null => {
    const known = manifests.get(id);
    if (known) return known;
    const parsed = manifestAt(io, 'base', id);
    if (parsed.manifest) manifests.set(id, parsed.manifest);
    else errors.push(...parsed.errors);
    return parsed.manifest;
  };
  for (const [id, entries] of claims) {
    const m = need(id);
    if (!m) continue;
    errors.push(...entries.flatMap((e) => entryErrors(e, m)));
    for (const other of m.guard_metrics) need(other);
  }
  const gamed = claims.size
    ? findGamedChanges({ nameStatus: io.nameStatus(), diff: io.diff(), metricPaths: [...manifests.values()].flatMap((m) => m.metric_paths) })
    : [];
  if (!claims.size || errors.length || gamed.length) return { ok: !errors.length && !gamed.length, errors, gamed, rows: [] };

  const gate = createGate(io);
  const rows: ResultRow[] = [];
  for (const [id, entries] of claims) {
    const m = manifests.get(id)!;
    const { pair, failures } = gate(m, m.guard_metrics.map((other) => manifests.get(other)!));
    if (pair) {
      const other = entries.find((e) => e.method_version !== pair.method_version);
      if (other) failures.push(`claimed with method_version ${other.method_version}, re-measured with ${pair.method_version}`);
      const claimed = { before: entries[0].before, after: entries.at(-1)!.after };
      if (reachesMinDelta(m, pair.before, pair.after) && !reproduces(m, claimed, pair)) failures.push(`claimed ${claimed.before} -> ${claimed.after}, re-measured ${pair.before} -> ${pair.after}`);
      rows.push({ loop: id, before: pair.before, after: pair.after, delta: pair.after - pair.before, verdict: failures.length ? 'fail' : 'pass' });
    }
    errors.push(...failures.map((f) => `${id}: ${f}`));
  }
  return { ok: errors.length === 0, errors, gamed, rows };
}
