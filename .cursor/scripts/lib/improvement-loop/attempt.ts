import { createGate } from './bench.ts';
import { findGamedChanges } from './diff-guard.ts';
import type { KeptEntry, LedgerEntry } from './ledger.ts';
import { commandHash, type LoopManifest } from './manifest.ts';
import { manifestAt, type LoopIo } from './verify.ts';

// One iteration of a loop: measure the commit before the change and the change, apply the gate the
// CI check applies, and return the ledger line. The caller reports numbers it never typed.

export type AttemptMeta = { date: string; base: string; commit: string; pr: number | null };
export type Attempt = { entry: LedgerEntry; reasons: string[] };

/** Throws when nothing can be recorded: no valid manifest on base, or a metric that gives no number there. */
export function runAttempt(io: LoopIo, loop: string, meta: AttemptMeta): Attempt {
  const need = (id: string): LoopManifest => {
    const { manifest, errors } = manifestAt(io, 'base', id);
    if (!manifest) throw new Error(errors.join('; '));
    return manifest;
  };
  const m = need(loop);
  const guardLoops = m.guard_metrics.map(need);
  const gamed = findGamedChanges({ nameStatus: io.nameStatus(), diff: io.diff(), metricPaths: [m, ...guardLoops].flatMap((l) => l.metric_paths) });
  const { pair, before, failures } = createGate(io)(m, guardLoops);
  if (!before) throw new Error(`${loop}: ${failures[0]}`);
  // Two timings of the same files differ by noise, which is no gain.
  const unchanged = !io.nameStatus().trim() ? ['no change since base'] : [];
  const reasons = [...unchanged, ...gamed.map((g) => `${g.rule} in ${g.path}: ${g.detail}`), ...failures];
  const line = {
    date: meta.date,
    loop: m.id,
    commit: meta.commit,
    base: meta.base,
    before: before.value,
    command_hash: commandHash(m.metric_cmd),
    method_version: before.method_version,
    scope_version: m.scope_version,
    initiative: m.initiative.id,
    milestone: m.initiative.milestone,
    pr: meta.pr,
  };
  const after = pair && { after: pair.after, delta: pair.after - pair.before };
  if (after && !reasons.length) return { entry: { ...line, ...after, verdict: 'kept' }, reasons };
  return { entry: { ...line, ...(after ?? { after: null, delta: null }), verdict: 'discarded' }, reasons };
}

/** The row the pull request body repeats for a kept attempt. */
export const bodyRow = (e: KeptEntry): string => `| ${e.loop} | ${e.before} | ${e.after} | ${Number(e.delta.toPrecision(12))} | ${e.verdict} |`;
