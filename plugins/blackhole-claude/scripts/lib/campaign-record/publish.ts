import * as path from 'path';
import { publishDecideState, publishLine, type PublishResult } from '../campaign-status/decide-round.ts';
import { detectStateKind } from '../repo-state-kind.ts';
import { reconcileHold, resolvePersistentDisk, resolveStateStore, type HoldDeps } from '../campaign-status/keep-awake.ts';
import { readOptionalJson, USAGE, type Flags } from './flags.ts';

/** Publishes the decide-round state files after a write (`decision-parking.md` § Decide round); tests pass a fake. */
export type Publisher = (campaignDir: string, message: string) => PublishResult;

/** Never throws, like `publishDecideState`: a campaign file that does not say where to publish is a `failed` publish with no target. */
export const systemPublisher: Publisher = (campaignDir, message) => {
  const repoRoot = path.dirname(campaignDir);
  try {
    const config = readOptionalJson(path.join(campaignDir, 'config.json')) as { target_branch?: unknown; decide_publish?: unknown } | null;
    const configured = config?.target_branch;
    return publishDecideState({
      campaignDir,
      store: resolveStateStore(campaignDir, process.env),
      kind: detectStateKind(repoRoot),
      targetBranch: typeof configured === 'string' && configured ? configured : 'main',
      direct: config?.decide_publish === 'direct',
      message,
    });
  } catch (error) {
    return { status: 'failed', target: null, reason: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * Whether this campaign's publish merges other slots' state, and with it can renumber a parked question.
 * An unreadable run context is no: the publish fails there and says so.
 */
export function mergesOtherSlots(campaignDir: string): boolean {
  try {
    return resolveStateStore(campaignDir, process.env) === 'branch';
  } catch {
    return false;
  }
}

/** `output` plus the publish line; a JSON output stays parseable, so its line goes to stderr. */
export function published(output: string, json: boolean, result: PublishResult): string {
  const line = publishLine(result);
  if (!line) return output;
  if (json) {
    process.stderr.write(`${line}\n`);
    return output;
  }
  return `${output}\n${line}`;
}

export function handleKeepAwake(flags: Flags, now: Date, hold: HoldDeps): string {
  const workers = Number(flags.workers);
  if (flags.workers === undefined || !/^\d+$/.test(flags.workers)) {
    throw new Error(`keep-awake needs --workers <n>, the workers in flight. ${USAGE}`);
  }
  const persistentDisk = resolvePersistentDisk(flags.campaignDir, process.env);
  return reconcileHold(flags.campaignDir, persistentDisk, hold, now.toISOString(), { workers, wakeArmed: flags.wakeArmed });
}
