import { improvementOf, minDeltaOf, reachesMinDelta, regresses } from './gate.ts';
import type { LoopManifest } from './manifest.ts';

// The measured half of the keep/discard gate, shared by the attempt that records a verdict and the
// CI check that verifies it, so the two cannot disagree on what "kept" means.

export type Side = 'base' | 'head';
export type Measurement = { value: number; method_version: string };
export type Pair = { before: number; after: number; method_version: string };

export type BenchIo = {
  /** The median of `runs` measurements in a clean worktree of that side; throws when it cannot measure. */
  measure: (side: Side, manifest: LoopManifest) => Measurement;
  /** Exit code of a guard command in the head worktree; throws when the worktree cannot be prepared. */
  guard: (manifest: LoopManifest, command: string) => number;
};

/** `before` is the base value even when the head gave none, and null when the base gave none either. */
export type GateResult = { pair: Pair | null; before: Measurement | null; failures: string[] };
type Measured = { pair: Pair | null; before: Measurement | null; failure: string | null };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The gate over one base and head. Each metric and guard command runs once however many loops share it. */
export function createGate(io: BenchIo): (m: LoopManifest, guardLoops: LoopManifest[]) => GateResult {
  const pairs = new Map<string, Measured>();
  const guards = new Map<string, string | null>();

  const measureBoth = (m: LoopManifest): Measured => {
    let before: Measurement | null = null;
    try {
      before = io.measure('base', m);
      const head = io.measure('head', m);
      if (before.method_version !== head.method_version) return { pair: null, before, failure: `method_version ${before.method_version} on base, ${head.method_version} on head` };
      return { pair: { before: before.value, after: head.value, method_version: head.method_version }, before, failure: null };
    } catch (error) {
      return { pair: null, before, failure: messageOf(error) };
    }
  };
  const measure = (m: LoopManifest): Measured => {
    const result = pairs.get(m.id) ?? measureBoth(m);
    pairs.set(m.id, result);
    return result;
  };
  const guardFailure = (m: LoopManifest, command: string): string | null => {
    const cached = guards.get(command);
    if (cached !== undefined) return cached;
    let failure: string | null;
    try {
      const code = io.guard(m, command);
      failure = code === 0 ? null : `guard \`${command}\` exited ${code}`;
    } catch (error) {
      failure = `guard \`${command}\` did not run: ${messageOf(error)}`;
    }
    guards.set(command, failure);
    return failure;
  };

  return (m, guardLoops) => {
    const failures: string[] = [];
    const { pair, before, failure } = measure(m);
    if (failure) failures.push(failure);
    if (pair && !reachesMinDelta(m, pair.before, pair.after)) {
      failures.push(`re-measured gain ${improvementOf(m, pair.before, pair.after)} is below min_delta ${minDeltaOf(m, pair.before)}`);
    }
    for (const g of guardLoops) {
      const other = measure(g);
      if (other.failure) failures.push(`guard metric ${g.id}: ${other.failure}`);
      else if (other.pair && regresses(g, other.pair.before, other.pair.after)) failures.push(`guard metric ${g.id} regressed ${other.pair.before} -> ${other.pair.after}`);
    }
    failures.push(...m.guard_cmds.flatMap((command) => guardFailure(m, command) ?? []));
    return { pair, before, failures };
  };
}
