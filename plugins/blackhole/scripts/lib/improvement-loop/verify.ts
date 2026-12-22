import { findGamedChanges, type GuardFinding } from './diff-guard.ts';
import { improvementOf, minDeltaOf, reachesMinDelta, regresses, reproduces } from './gate.ts';
import { appendedEntries, type LedgerEntry } from './ledger.ts';
import { commandHash, LEDGER_DIR, LOOPS_DIR, parseLoopManifest, type LoopManifest } from './manifest.ts';

// Checks what a pull request claims about its improvement loops against a fresh measurement of its
// base and head. Loops are judged by the manifest on the base commit, so no change can set the
// terms it is judged by. Cheap checks run first: a gamed diff or a broken ledger is never measured.

export type Side = 'base' | 'head';
export type Measurement = { value: number; method_version: string };

export type VerifyIo = {
  /** Files directly under `dir` at that side. */
  list: (side: Side, dir: string) => string[];
  /** File text at that side; '' when absent. */
  read: (side: Side, file: string) => string;
  nameStatus: () => string;
  diff: () => string;
  /** The median of `runs` measurements in a clean worktree of that side; throws when it cannot measure. */
  measure: (side: Side, manifest: LoopManifest) => Measurement;
  /** Exit code of a guard command in the head worktree. */
  guard: (manifest: LoopManifest, command: string) => number;
};

export type ResultRow = { loop: string; before: number; after: number; delta: number; verdict: 'pass' | 'fail' };
export type VerifyResult = { ok: boolean; errors: string[]; gamed: GuardFinding[]; rows: ResultRow[] };

/** Float residue (`0.3 - 0.2`) must not make a claim differ from the number a person writes for it. */
const rounded = (n: number): number => Number(n.toPrecision(12));
const keyOf = (loop: string, ...values: number[]): string => [loop, ...values.map(rounded)].join('|');

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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

const claimKey = (e: LedgerEntry): string => keyOf(e.loop, e.before, e.after, e.delta);

const bodyErrors = (body: string, kept: LedgerEntry[]): string[] => {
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
const entryErrors = (e: LedgerEntry, m: LoopManifest): string[] => [
  ...(e.command_hash === commandHash(m.metric_cmd) ? [] : [`${e.loop}: command_hash is not that of metric_cmd`]),
  ...(e.scope_version === m.scope_version ? [] : [`${e.loop}: scope_version ${e.scope_version}, manifest has ${m.scope_version}`]),
  ...(e.initiative === m.initiative.id ? [] : [`${e.loop}: initiative ${e.initiative}, manifest has ${m.initiative.id}`]),
  ...(reachesMinDelta(m, e.before, e.after) ? [] : [`${e.loop}: kept with a gain of ${improvementOf(m, e.before, e.after)}, below min_delta ${m.min_delta}`]),
];

const loopIds = (io: VerifyIo, side: Side, dir: string, ext: string): string[] =>
  io.list(side, dir).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length));

export function verifyImprovementLoops(io: VerifyIo, body: string | null): VerifyResult {
  const manifestAt = (side: Side, id: string) => {
    const text = io.read(side, `${LOOPS_DIR}/${id}.json`);
    try {
      return parseLoopManifest(JSON.parse(text), id);
    } catch {
      return { manifest: null, errors: [`${id}: ${text ? 'manifest is not JSON' : `no manifest on ${side}`}`] };
    }
  };

  const errors = loopIds(io, 'head', LOOPS_DIR, '.json').flatMap((id) => manifestAt('head', id).errors as string[]);
  const kept: LedgerEntry[] = [];
  for (const id of new Set([...loopIds(io, 'base', LEDGER_DIR, '.jsonl'), ...loopIds(io, 'head', LEDGER_DIR, '.jsonl')])) {
    const file = `${LEDGER_DIR}/${id}.jsonl`;
    const appended = appendedEntries(io.read('base', file), io.read('head', file), id);
    errors.push(...appended.errors);
    kept.push(...appended.entries.filter((e) => e.verdict === 'kept'));
  }
  if (body !== null) errors.push(...bodyErrors(body, kept));

  const claims = Map.groupBy(kept, (e) => e.loop);
  const manifests = new Map<string, LoopManifest>();
  const need = (id: string): LoopManifest | null => {
    const known = manifests.get(id);
    if (known) return known;
    const parsed = manifestAt('base', id);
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

  type Pair = { before: number; after: number; method_version: string };
  const measured = new Map<string, Pair | null>();
  const measure = (m: LoopManifest): Pair | null => {
    const cached = measured.get(m.id);
    if (cached !== undefined) return cached;
    let pair: Pair | null = null;
    try {
      const [base, head] = [io.measure('base', m), io.measure('head', m)];
      if (base.method_version === head.method_version) pair = { before: base.value, after: head.value, method_version: head.method_version };
      else errors.push(`${m.id}: method_version ${base.method_version} on base, ${head.method_version} on head`);
    } catch (error) {
      errors.push(`${m.id}: ${messageOf(error)}`);
    }
    measured.set(m.id, pair);
    return pair;
  };

  const rows: ResultRow[] = [];
  const guards = new Set<string>();
  for (const [id, entries] of claims) {
    const m = manifests.get(id)!;
    const failuresBefore = errors.length;
    const now = measure(m);
    if (now) {
      const other = entries.find((e) => e.method_version !== now.method_version);
      if (other) errors.push(`${id}: claimed with method_version ${other.method_version}, re-measured with ${now.method_version}`);
      const claimed = { before: entries[0].before, after: entries.at(-1)!.after };
      if (!reachesMinDelta(m, now.before, now.after)) {
        errors.push(`${id}: re-measured gain ${improvementOf(m, now.before, now.after)} is below min_delta ${minDeltaOf(m, now.before)}`);
      } else if (!reproduces(m, claimed, now)) {
        errors.push(`${id}: claimed ${claimed.before} -> ${claimed.after}, re-measured ${now.before} -> ${now.after}`);
      }
    }
    for (const other of m.guard_metrics) {
      const guard = manifests.get(other)!;
      const pair = measure(guard);
      if (pair && regresses(guard, pair.before, pair.after)) errors.push(`${id}: guard metric ${other} regressed ${pair.before} -> ${pair.after}`);
    }
    for (const command of m.guard_cmds) {
      if (guards.has(command)) continue;
      guards.add(command);
      try {
        const code = io.guard(m, command);
        if (code !== 0) errors.push(`${id}: guard \`${command}\` exited ${code}`);
      } catch (error) {
        errors.push(`${id}: guard \`${command}\` did not run: ${messageOf(error)}`);
      }
    }
    if (now) rows.push({ loop: id, before: now.before, after: now.after, delta: now.after - now.before, verdict: errors.length === failuresBefore ? 'pass' : 'fail' });
  }
  return { ok: errors.length === 0, errors, gamed, rows };
}
