import { groupIssuesByPhase } from '../campaign-status/queue.ts';
import { waitReason } from '../campaign-status/blocked-classes.ts';
import type { QueueJson } from '../campaign-status/types.ts';
import { checkpointItems, checkpointWorkers } from '../campaign-status/dashboard.ts';
import {
  extractWorkerJson,
  resolveRole,
  validateWorker,
  type HookInput,
  type Role,
} from '../../validate-worker-json.ts';

export type CampaignAgent =
  | 'orchestrator'
  | 'router'
  | 'planner'
  | 'implementer'
  | 'reviewer'
  | 'investigator'
  | 'hunter'
  | 'auditor';

const WORKER_AGENTS = new Set<CampaignAgent>([
  'router',
  'planner',
  'implementer',
  'reviewer',
  'investigator',
  'hunter',
  'auditor',
]);

const AGENT_FROM_TYPE: Record<string, CampaignAgent> = {
  orchestrator: 'orchestrator',
  router: 'router',
  planner: 'planner',
  implementer: 'implementer',
  reviewer: 'reviewer',
  investigator: 'investigator',
  hunter: 'hunter',
  auditor: 'auditor',
  'blackhole:orchestrator': 'orchestrator',
  'blackhole:router': 'router',
  'blackhole:planner': 'planner',
  'blackhole:implementer': 'implementer',
  'blackhole:reviewer': 'reviewer',
  'blackhole:investigator': 'investigator',
  'blackhole:hunter': 'hunter',
  'blackhole:auditor': 'auditor',
};

const AGENT_PATTERN =
  /\b(?:blackhole:)?(orchestrator|router|planner|implementer|reviewer|investigator|hunter|auditor)\b/i;

export function isWorkerAgent(agent: CampaignAgent): boolean {
  return WORKER_AGENTS.has(agent);
}

export function resolveCampaignAgent(input: HookInput): CampaignAgent | null {
  if (input.subagent_type && input.subagent_type in AGENT_FROM_TYPE) {
    return AGENT_FROM_TYPE[input.subagent_type];
  }

  const haystack = [input.description, input.task].filter(Boolean).join(' ');
  const match = haystack.match(AGENT_PATTERN);
  if (match) {
    return match[1].toLowerCase() as CampaignAgent;
  }

  return null;
}

export function checkpointReadySetNonEmpty(checkpointBody: string): boolean {
  return checkpointItems(checkpointBody, 'Ready set').some((line) => /\d/.test(line));
}

export function checkpointInFlightWorkersNonEmpty(checkpointBody: string): boolean {
  return checkpointWorkers(checkpointBody).length > 0;
}

export function hasWorkRemaining(queue: QueueJson, checkpointBody = ''): boolean {
  const issues = queue.issues ?? {};
  const { ready, inFlight } = groupIssuesByPhase(issues);
  // No label is read: the default owner label is also the park label, which outlives the park.
  if ([...ready, ...inFlight].some(({ issue }) => !waitReason(issue, issues, null).owner)) return true;
  if (checkpointReadySetNonEmpty(checkpointBody)) return true;
  if (checkpointInFlightWorkersNonEmpty(checkpointBody)) return true;
  return false;
}

export function workerArtifactsSatisfyGate(input: HookInput, role: Role): boolean {
  try {
    const summary = input.summary ?? '';
    const workerJson = extractWorkerJson(summary);
    return validateWorker(role, workerJson).length === 0;
  } catch (error) {
    // Issue #864: this used to swallow silently. A worker summary that fails to parse is a real
    // gate failure (the stale-barrier resume never fires), not a routine "no artifacts yet" —
    // log it so the campaign has a trail when the doorbell unexpectedly stays quiet.
    console.error(
      `resume hook: worker artifact gate check failed — ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

export function detectStaleBarrier(
  input: HookInput,
  agent: CampaignAgent,
  checkpointBody: string,
): boolean {
  if (!WORKER_AGENTS.has(agent)) return false;
  if (!checkpointInFlightWorkersNonEmpty(checkpointBody)) return false;

  const role = resolveRole(input);
  if (!role) return false;
  return workerArtifactsSatisfyGate(input, role);
}
