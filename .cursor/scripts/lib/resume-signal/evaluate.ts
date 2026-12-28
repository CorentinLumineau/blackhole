import * as fs from 'fs';
import * as path from 'path';
import { parseCheckpointFrontmatter } from '../campaign-status/checkpoint.ts';
import type { QueueJson } from '../campaign-status/types.ts';
import { readJsonFile } from '../fs.ts';
import type { HookInput } from '../../validate-worker-json.ts';
import {
  detectStaleBarrier,
  hasWorkRemaining,
  isWorkerAgent,
  resolveCampaignAgent,
  type CampaignAgent,
} from './barrier.ts';
import {
  buildResumeRequest,
  mergeResumeRequest,
  readResumeRequest,
  writeResumeRequestAtomic,
  type ResumeHookResult,
  type ResumeReason,
} from './request-store.ts';

export type CheckpointState = {
  body: string;
  orchestratorTurnId: number | null;
};

export function loadQueue(campaignDir: string): QueueJson | null {
  const queuePath = path.join(campaignDir, 'queue.json');
  if (!fs.existsSync(queuePath)) {
    return null;
  }

  try {
    return readJsonFile(queuePath, queuePath) as QueueJson;
  } catch (error) {
    // Issue #864: a corrupt queue.json used to drop the resume doorbell with no trace — the
    // campaign's own failure scenario ("a corrupt queue drops the resume doorbell with no log").
    // `action: 'none'` here is legitimately correct (there is no readable queue to resume
    // against), but it must never be silent.
    console.error(
      `resume hook: queue.json unreadable at ${queuePath} — ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

export function loadCheckpoint(campaignDir: string): CheckpointState {
  const checkpointPath = path.join(campaignDir, 'campaign-checkpoint.md');
  const body = fs.existsSync(checkpointPath) ? fs.readFileSync(checkpointPath, 'utf-8') : '';
  const checkpoint = parseCheckpointFrontmatter(body);
  return {
    body,
    orchestratorTurnId: checkpoint.orchestrator_turn_id ?? null,
  };
}

export function classifyResumeReason(
  input: HookInput,
  agent: CampaignAgent,
  queue: QueueJson,
  checkpointBody: string,
): ResumeReason | null {
  if (agent === 'orchestrator') {
    return hasWorkRemaining(queue, checkpointBody) ? 'orchestrator_turn_complete' : null;
  }

  if (isWorkerAgent(agent) && detectStaleBarrier(input, agent, checkpointBody)) {
    return 'stale_barrier';
  }

  return null;
}

export function evaluateResumeHook(
  input: HookInput,
  campaignDir: string,
  now: Date = new Date(),
): ResumeHookResult {
  if (input.status === 'error' || input.status === 'aborted') {
    return { action: 'none' };
  }

  const agent = resolveCampaignAgent(input);
  if (!agent) {
    return { action: 'none' };
  }

  const queue = loadQueue(campaignDir);
  if (!queue) {
    return { action: 'none' };
  }

  const checkpoint = loadCheckpoint(campaignDir);
  const reason = classifyResumeReason(input, agent, queue, checkpoint.body);
  if (!reason) {
    return { action: 'none' };
  }

  const resumeRequest = buildResumeRequest({
    reason,
    stoppingAgent: agent,
    queue,
    orchestratorTurnId: checkpoint.orchestratorTurnId,
    now,
  });

  const existing = readResumeRequest(path.join(campaignDir, 'resume-request.json'));
  const merged = mergeResumeRequest(existing, resumeRequest, now);
  writeResumeRequestAtomic(campaignDir, merged);

  return {
    action: agent === 'orchestrator' ? 'file_and_doorbell' : 'file_only',
    resumeRequest: merged,
  };
}
