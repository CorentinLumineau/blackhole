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

const collectAppendedKeptEntries = (io: LoopIo): { kept: KeptEntry[]; errors: string[] } => {
  const errors: string[] = [];
  const kept: KeptEntry[] = [];
  const ledgerIds = new Set([...loopIds(io, 'base', LEDGER_DIR, '.jsonl'), ...loopIds(io, 'head', LEDGER_DIR, '.jsonl')]);
  for (const id of ledgerIds) {
    const file = `${LEDGER_DIR}/${id}.jsonl`;
    const appended = appendedEntries(io.read('base', file), io.read('head', file), id);
    errors.push(...appended.errors);
    kept.push(...appended.entries.filter(isKept));
  }
  return { kept, errors };
};

const loadBaseManifest = (
  io: LoopIo,
  id: string,
  manifests: Map<string, LoopManifest>,
  errors: string[],
): LoopManifest | null => {
  const known = manifests.get(id);
  if (known) return known;
  const parsed = manifestAt(io, 'base', id);
  if (parsed.manifest) manifests.set(id, parsed.manifest);
  else errors.push(...parsed.errors);
  return parsed.manifest;
};

const resolveClaimedManifests = (
  io: LoopIo,
  claims: Map<string, KeptEntry[]>,
): { manifests: Map<string, LoopManifest>; errors: string[] } => {
  const manifests = new Map<string, LoopManifest>();
  const errors: string[] = [];
  for (const [id, entries] of claims) {
    const manifest = loadBaseManifest(io, id, manifests, errors);
    if (!manifest) continue;
    errors.push(...entries.flatMap((e) => entryErrors(e, manifest)));
    for (const guardId of manifest.guard_metrics) loadBaseManifest(io, guardId, manifests, errors);
  }
  return { manifests, errors };
};

const measureClaimedLoop = (
  gate: ReturnType<typeof createGate>,
  id: string,
  entries: KeptEntry[],
  manifest: LoopManifest,
  guards: LoopManifest[],
): { row: ResultRow | null; errors: string[] } => {
  const { pair, failures } = gate(manifest, guards);
  if (!pair) return { row: null, errors: failures.map((f) => `${id}: ${f}`) };
  const mismatch = entries.find((e) => e.method_version !== pair.method_version);
  if (mismatch) failures.push(`claimed with method_version ${mismatch.method_version}, re-measured with ${pair.method_version}`);
  const first = entries[0];
  const last = entries[entries.length - 1];
  const claimed = { before: first.before, after: last.after };
  if (reachesMinDelta(manifest, pair.before, pair.after) && !reproduces(manifest, claimed, pair)) {
    failures.push(`claimed ${claimed.before} -> ${claimed.after}, re-measured ${pair.before} -> ${pair.after}`);
  }
  const row: ResultRow = {
    loop: id,
    before: pair.before,
    after: pair.after,
    delta: pair.after - pair.before,
    verdict: failures.length ? 'fail' : 'pass',
  };
  return { row, errors: failures.map((f) => `${id}: ${f}`) };
};

const measureClaimedLoops = (
  io: LoopIo,
  claims: Map<string, KeptEntry[]>,
  manifests: Map<string, LoopManifest>,
): { rows: ResultRow[]; errors: string[] } => {
  const gate = createGate(io);
  const rows: ResultRow[] = [];
  const errors: string[] = [];
  for (const [id, entries] of claims) {
    const manifest = manifests.get(id);
    if (!manifest) {
      errors.push(`${id}: missing resolved manifest`);
      continue;
    }
    const guards = manifest.guard_metrics.flatMap((other) => {
      const guard = manifests.get(other);
      return guard ? [guard] : [];
    });
    const measured = measureClaimedLoop(gate, id, entries, manifest, guards);
    if (measured.row) rows.push(measured.row);
    errors.push(...measured.errors);
  }
  return { rows, errors };
};

export function verifyImprovementLoops(io: LoopIo, body: string | null): VerifyResult {
  const headErrors = loopIds(io, 'head', LOOPS_DIR, '.json').flatMap((id) => manifestAt(io, 'head', id).errors as string[]);
  const { kept, errors: ledgerErrors } = collectAppendedKeptEntries(io);
  const prBodyErrors = body !== null ? bodyErrors(body, kept) : [];
  const claims = Map.groupBy(kept, (e) => e.loop);
  const { manifests, errors: manifestErrors } = resolveClaimedManifests(io, claims);
  const errors = [...headErrors, ...ledgerErrors, ...prBodyErrors, ...manifestErrors];
  const gamed = claims.size
    ? findGamedChanges({
        nameStatus: io.nameStatus(),
        diff: io.diff(),
        metricPaths: [...manifests.values()].flatMap((m) => m.metric_paths),
      })
    : [];
  if (!claims.size || errors.length || gamed.length) {
    return { ok: !errors.length && !gamed.length, errors, gamed, rows: [] };
  }
  const measured = measureClaimedLoops(io, claims, manifests);
  return { ok: measured.errors.length === 0, errors: measured.errors, gamed, rows: measured.rows };
}
