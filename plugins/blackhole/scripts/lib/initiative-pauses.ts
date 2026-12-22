import * as path from 'path';
import type { QueueJson } from './campaign-status/types.ts';
import { readLoops, type Loop } from './improvement-loop/read-loops.ts';
import { pauseBroken } from './stop-rules.ts';

/**
 * The loops of the checkout that holds `campaignDir`; none when no initiative has a rule or is paused, so nothing depends on them.
 * One with an unreadable ledger counts for no rule and is named on stderr, but its issue still belongs to its initiative.
 */
export function campaignLoops(campaignDir: string, queue: QueueJson): Loop[] {
  if (!Object.values(queue.initiatives ?? {}).some((i) => i.stop_rules || i.status === 'paused')) return [];
  const { loops, invalid, unread } = readLoops(path.dirname(path.resolve(campaignDir)));
  for (const { id, reason } of invalid) console.error(`stop rules: loop ${id} is not counted, ${reason}`);
  return [...loops, ...unread];
}

/** The initiatives of the queue in `campaignDir` as they stand now: each active one that broke a stop rule paused. */
export function currentPauses(campaignDir: string, queue: QueueJson): ReturnType<typeof pauseBroken> & { loops: Loop[] } {
  const loops = campaignLoops(campaignDir, queue);
  return { ...pauseBroken(queue.initiatives ?? {}, loops), loops };
}
