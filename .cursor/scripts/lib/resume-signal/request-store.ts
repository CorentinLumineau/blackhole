import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import type { QueueJson } from '../campaign-status/types.ts';
import { readJsonFile, writeJsonAtomic } from '../fs.ts';
import type { CampaignAgent } from './barrier.ts';

export type { CampaignAgent };

export type ResumeReason = 'orchestrator_turn_complete' | 'stale_barrier';

export type ResumeRequest = {
  version: 1;
  requested_at: string;
  reason: ResumeReason;
  target: 'coordinator';
  dedupe_key: string;
  coalesce_until: string;
  stopping_agent: string;
  queue_refreshed_at: string;
  orchestrator_turn_id: number | null;
};

export type ResumeHookResult = {
  action: 'none' | 'file_only' | 'file_and_doorbell';
  resumeRequest?: ResumeRequest;
};

const COALESCE_MS = 5_000;

export function buildDedupeKey(
  reason: ResumeReason,
  orchestratorTurnId: number | null,
  queue: QueueJson,
): string {
  if (reason === 'orchestrator_turn_complete') {
    return `turn-${orchestratorTurnId ?? 0}`;
  }

  const issueNums = Object.keys(queue.issues ?? {})
    .map(Number)
    .sort((a, b) => a - b);
  const hash = createHash('sha256').update(issueNums.join(',')).digest('hex').slice(0, 8);
  return `stale-wave-${orchestratorTurnId ?? 0}-${hash}`;
}

export function readResumeRequest(filePath: string): ResumeRequest | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = readJsonFile(filePath, filePath) as ResumeRequest;
    if (parsed.version !== 1) return null;
    return parsed;
  } catch (error) {
    // Issue #864: a corrupt resume-request.json used to be indistinguishable from "no existing
    // request" — mergeResumeRequest would then treat this write as the first one, silently
    // discarding whatever coalescing state the corrupt file held. Log it so the loss is visible.
    console.error(
      `resume hook: existing resume-request.json unreadable at ${filePath} — ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

export function mergeResumeRequest(
  existing: ResumeRequest | null,
  next: ResumeRequest,
  now: Date,
): ResumeRequest {
  if (
    existing &&
    existing.dedupe_key === next.dedupe_key &&
    new Date(existing.coalesce_until).getTime() > now.getTime()
  ) {
    return {
      ...existing,
      requested_at: next.requested_at,
      coalesce_until: next.coalesce_until,
      stopping_agent: next.stopping_agent,
      queue_refreshed_at: next.queue_refreshed_at,
      orchestrator_turn_id: next.orchestrator_turn_id,
      reason: next.reason,
    };
  }
  return next;
}

export function writeResumeRequestAtomic(campaignDir: string, record: ResumeRequest): void {
  writeJsonAtomic(path.join(campaignDir, 'resume-request.json'), record);
}

export function buildResumeRequest(opts: {
  reason: ResumeReason;
  stoppingAgent: CampaignAgent;
  queue: QueueJson;
  orchestratorTurnId: number | null;
  now?: Date;
}): ResumeRequest {
  const now = opts.now ?? new Date();
  const coalesceUntil = new Date(now.getTime() + COALESCE_MS);
  return {
    version: 1,
    requested_at: now.toISOString(),
    reason: opts.reason,
    target: 'coordinator',
    dedupe_key: buildDedupeKey(opts.reason, opts.orchestratorTurnId, opts.queue),
    coalesce_until: coalesceUntil.toISOString(),
    stopping_agent: opts.stoppingAgent,
    queue_refreshed_at: opts.queue.refreshed_at ?? now.toISOString(),
    orchestrator_turn_id: opts.orchestratorTurnId,
  };
}
