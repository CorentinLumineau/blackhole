import { withForge, detectForCampaign, realDeps, MAX_FORGE_ISSUES, type RegistryDeps } from '../../peer-campaigns.ts';
import type { ForgeAdapter } from '../forge-adapter/types.ts';
import type { GitRunner } from '../../claim.ts';
import type { DetectResult } from '../peer-campaigns.ts';
import { orderReady } from '../pareto-order.ts';
import { ownerGateHoldLabelOf } from './blocked-classes.ts';
import { DONE_STATUSES, isSameRepoKey } from './queue.ts';
import { ROADMAP_TOP } from './roadmap-row.ts';
import type { QueueJson } from './types.ts';

// The launch gate's and the dashboard's Peers row read the forge leg of `peer-campaigns.ts detect`
// for the issues this run takes next (the Roadmap row's first `ROADMAP_TOP`) and the ones already
// in flight, so another lane working a queued issue never reads as `solo`.

/**
 * The issues whose forge state the Peers row reads: live dispatch stamps first, then the Roadmap's
 * top ready entries, de-duplicated and capped at `MAX_FORGE_ISSUES`.
 */
export function launchPeerIssues(queue: QueueJson | undefined, config?: unknown): number[] {
  const issues = Object.fromEntries(
    Object.entries(queue?.issues ?? {}).filter(([n]) => isSameRepoKey(n)),
  );
  const inFlight = Object.entries(issues)
    .filter(([, i]) => i.dispatch && !DONE_STATUSES.includes(i.status ?? ''))
    .map(([n]) => Number(n))
    .sort((a, b) => a - b);
  const next = orderReady(issues, queue?.user_queue_order ?? [], ownerGateHoldLabelOf(config)).slice(0, ROADMAP_TOP);
  return [...new Set([...inFlight, ...next])].slice(0, MAX_FORGE_ISSUES);
}

/**
 * The clone-level detection widened by the forge leg for `launchPeerIssues`. `skipForge` (`--no-gh`)
 * and an empty list leave the clone-only reach. Null outside a git clone, like `detectForCampaign`.
 * A forge failure comes back as verdict `unknown` with `forge_failed` and one stderr note per issue.
 */
export async function readLaunchPeers(
  campaignDir: string,
  queue: QueueJson | undefined,
  config: unknown,
  opts: { skipForge?: boolean; deps?: RegistryDeps; adapter?: ForgeAdapter; git?: GitRunner } = {},
): Promise<{ result: DetectResult; notes: string[] } | null> {
  const clone = detectForCampaign(campaignDir, opts.deps ?? realDeps);
  if (!clone) return null;
  const issues = launchPeerIssues(queue, config);
  if (opts.skipForge || !issues.length) return { result: clone, notes: [] };
  return withForge(clone, campaignDir, issues, { adapter: opts.adapter, git: opts.git });
}
