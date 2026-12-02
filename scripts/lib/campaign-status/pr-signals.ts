import type { ForgeAdapter, ForgeCheck } from '../forge-adapter/types.ts';
import { withoutSupersededCancelled } from '../merge-gate/ci-verdict.ts';
import type { PrSignal } from './types.ts';

// Review verdict, CI and mergeability of the open PRs the board shows, read through the forge
// adapter of the configured forge (GitHub, Gitea or GitLab), the same channel as the forge counts.
// Two adapter reads per PR (`prView` for labels and mergeability, `prChecks` for CI), at most
// PR_SIGNAL_CAP PRs per render, so a refresh stays a few seconds. The reads are independent: one
// that fails leaves its own fact unknown and keeps the other. A PR whose reads both fail, or that is
// past the cap, has no signal and the page says "not checked" for it.

export const PR_SIGNAL_CAP = 15;
export const PR_SIGNAL_CONCURRENCY = 5;

const REVIEW_LABEL = 'ai-review:';
const FAILED = new Set<ForgeCheck['conclusion']>(['FAILURE', 'CANCELLED', 'ACTION_REQUIRED']);

/**
 * The CI verdict of a set of checks. No check at all is `none`, never `green`. A CANCELLED run a
 * newer run provably replaced is dropped first, by the merge gate's own selection rule, so the
 * board and the gate read the same head the same way.
 */
export function ciOf(allChecks: ForgeCheck[]): Pick<PrSignal, 'ci' | 'failing'> {
  const checks = withoutSupersededCancelled(allChecks);
  const failing = [...new Set(checks.filter((c) => c.status === 'COMPLETED' && FAILED.has(c.conclusion)).map((c) => c.name))].sort();
  if (failing.length) return { ci: 'failing', failing };
  if (checks.length === 0) return { ci: 'none', failing: [] };
  return { ci: checks.some((c) => c.status !== 'COMPLETED') ? 'running' : 'green', failing: [] };
}

/** The `ai-review:*` verdict a PR carries, without the prefix; null when it carries none. */
export function reviewOf(labels: Array<{ name: string } | string> | undefined): string | null {
  const names = (labels ?? []).map((l) => (typeof l === 'string' ? l : l.name));
  const label = names.find((n) => n.startsWith(REVIEW_LABEL));
  return label ? label.slice(REVIEW_LABEL.length) || null : null;
}

const attempt = async <T>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch {
    return null;
  }
};

/** Reads the signal of each PR concurrently (lowest number first, capped). A failed read leaves its fact unknown; a PR whose reads both fail is left out. */
export async function fetchPrSignals(
  adapter: ForgeAdapter,
  prs: number[],
  cap: number = PR_SIGNAL_CAP,
  concurrency: number = PR_SIGNAL_CONCURRENCY,
): Promise<Record<number, PrSignal>> {
  const targets = [...new Set(prs)].sort((a, b) => a - b).slice(0, cap);
  if (targets.length === 0) return {};

  const results = new Array<PrSignal | null>(targets.length).fill(null);
  let next = 0;
  const workerCount = Math.max(1, Math.min(concurrency, targets.length));

  const worker = async (): Promise<void> => {
    while (next < targets.length) {
      const idx = next++;
      const n = targets[idx]!;
      const [pr, checks] = await Promise.all([attempt(() => adapter.prView(n)), attempt(() => adapter.prChecks(n))]);
      if (!pr && !checks) continue;
      results[idx] = {
        review: pr ? reviewOf(pr.labels) : null,
        review_read: pr !== null,
        mergeable: pr?.mergeable ?? null,
        ...(checks ? ciOf(checks) : { ci: 'unknown' as const, failing: [] }),
      };
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const out: Record<number, PrSignal> = {};
  for (let i = 0; i < targets.length; i++) {
    const signal = results[i];
    if (signal) out[targets[i]!] = signal;
  }
  return out;
}
