import * as path from 'path';
import type { QueueJson } from './campaign-status/types.ts';
import { readLoops, type Loop } from './improvement-loop/read-loops.ts';
import { pauseBroken } from './stop-rules.ts';

export type CurrentPauses = ReturnType<typeof pauseBroken> & { loops: Loop[] };

/**
 * The initiatives of the queue in `campaignDir` as they stand now: each active one that broke a stop rule paused, and
 * the loops of the checkout that holds the directory. A loop that cannot be read counts for no rule, so it is named on stderr.
 */
export function currentPauses(campaignDir: string, queue: QueueJson): CurrentPauses {
  const initiatives = queue.initiatives ?? {};
  if (!Object.values(initiatives).some((i) => i.stop_rules || i.status === 'paused')) return { initiatives, paused: [], loops: [] };
  const { loops, invalid } = readLoops(path.dirname(path.resolve(campaignDir)));
  for (const { id, reason } of invalid) console.error(`stop rules: loop ${id} is not counted, ${reason}`);
  return { ...pauseBroken(initiatives, loops), loops };
}
