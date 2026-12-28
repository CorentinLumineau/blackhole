import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { writeJsonAtomic } from '../campaign-status/record.ts';
import { ownerGateLabelOf } from '../campaign-status/blocked-classes.ts';
import { heldDesigns } from '../design-approval.ts';
import { noteShownIds, readPendingDecisions, retiredSleepModeWarning, wakeBatch } from '../campaign-status/pending-decisions.ts';
import { type QueueIssue } from '../campaign-status/types.ts';
import { readBudgetPanel } from '../campaign-status/budget.ts';
import { USAGE_HISTORY_FILE } from '../usage-history.ts';
import {
  buildDecideReport,
  DECIDE_BASELINE_FILE,
  doneIssues,
  legacySleepBaseline,
  parseDecideBaseline,
  planWakeUps,
  type DecideBaseline,
} from '../campaign-status/decide-round.ts';
import {
  blockedReturnDecisions,
  ownerGateConfig,
  ownerGateDecisions,
  type OwnerGateRead,
  type OwnerGateReader,
} from '../campaign-status/owner-gate.ts';
import { resolveHost } from '../usage-source.ts';
import { resolveUsageBudget } from '../usage-budget.ts';
import { readConfig, readOptionalJson, type Flags } from './flags.ts';
import { type Publisher } from './publish.ts';
import { parkWaitingDesigns } from './decisions.ts';

/** `queue.json`'s issues, or null when there is no queue yet. */
function readQueueIssues(campaignDir: string): Record<string, QueueIssue> | null {
  const queue = readOptionalJson(path.join(campaignDir, 'queue.json')) as { issues?: Record<string, QueueIssue> } | null;
  return queue?.issues ?? null;
}

/** The last round's baseline; a missing file falls back once to a retired sleep baseline, a malformed one gives null and the reason. */
function readDecideBaseline(campaignDir: string, config: Record<string, unknown>): { baseline: DecideBaseline | null; warning: string | null } {
  const file = path.join(campaignDir, DECIDE_BASELINE_FILE);
  if (!fs.existsSync(file)) return { baseline: legacySleepBaseline(config), warning: null };
  const restarted = (reason: string): string => `${DECIDE_BASELINE_FILE} was not used, so this report compares with nothing and a new baseline is written: ${reason}`;
  try {
    const baseline = parseDecideBaseline(readJsonFile(file, file));
    return { baseline, warning: baseline === null ? restarted('it is not a baseline') : null };
  } catch (error) {
    return { baseline: null, warning: restarted(error instanceof Error ? error.message : String(error)) };
  }
}

/** The status page's budget panel for this host, now. */
const readBudget = (campaignDir: string, config: Record<string, unknown>, now: Date) =>
  readBudgetPanel(config, resolveHost(campaignDir, process.env), Math.floor(now.getTime() / 1000), path.join(campaignDir, USAGE_HISTORY_FILE));

/** `usage_budget.coordination.role`; an invalid block counts as solo, so no peer is woken on a guess. */
function coordinationRole(config: Record<string, unknown>): string {
  try {
    return resolveUsageBudget(config).coordination.role;
  } catch {
    return 'solo';
  }
}

function readOwnerGate(
  config: Record<string, unknown>,
  ownerGate: OwnerGateReader,
  issues: Record<string, QueueIssue> | null,
  nowIso: string,
): { gate: OwnerGateRead | null; gated: ReturnType<typeof ownerGateDecisions> } {
  const gateConfig = ownerGateConfig(config);
  if (!gateConfig) return { gate: null, gated: [] };
  if ('invalid' in gateConfig) return { gate: { status: 'unavailable', reason: gateConfig.invalid }, gated: [] };
  const gate = ownerGate(config, gateConfig);
  const gated = gate.status === 'ok' ? ownerGateDecisions(gate.prs, gateConfig, issues, nowIso) : [];
  return { gate, gated };
}

export function handleDecide(flags: Flags, now: Date, ownerGate: OwnerGateReader, publish: Publisher): string {
  // The round is the answer channel, not a gate: its cards ask directly, so parking is left as it
  // was. It records its own baseline so the next round reports what ran since this one.
  // Owner-gated PRs and blocked owner questions join the parked ones in the same sort; except a
  // waiting design (`parkWaitingDesigns`) they are never parked, so their answers go to the orchestrator, not to `resolve`.
  const config = readConfig(flags.campaignDir);
  const issues = readQueueIssues(flags.campaignDir);
  parkWaitingDesigns(flags.campaignDir, issues, now.toISOString(), publish);
  const parked = readPendingDecisions(flags.campaignDir).decisions;
  const { gate, gated } = readOwnerGate(config, ownerGate, issues, now.toISOString());
  const held = heldDesigns(flags.campaignDir, issues);
  noteShownIds(flags.campaignDir, parked);
  const asked = [...parked, ...gated];
  const heldBlocks = [...held.keys()].map((n) => ({ blocks: [n] }));
  const batch = wakeBatch([...asked, ...blockedReturnDecisions(issues, [...asked, ...heldBlocks], now.toISOString(), ownerGateLabelOf(config))], issues);
  const budget = readBudget(flags.campaignDir, config, now);
  const { baseline, warning: baselineWarning } = readDecideBaseline(flags.campaignDir, config);
  const report = buildDecideReport({
    baseline,
    issues,
    budget,
    pending: batch.total,
    held: [...held].map(([n, next]) => `#${n} — ${next}`),
    ...(gate?.status === 'unavailable' ? { ownerGateUnchecked: gate.reason } : {}),
  });
  const next: DecideBaseline = { at: now.toISOString(), done: issues ? doneIssues(issues) : null, weekly_pct: budget.weekly_pct };
  writeJsonAtomic(path.join(flags.campaignDir, DECIDE_BASELINE_FILE), next);
  const warning = [retiredSleepModeWarning(config), baselineWarning].filter(Boolean).join('\n');
  return JSON.stringify({ report, ...(warning ? { warning } : {}), ...batch }, null, 2);
}

export function handleRearm(flags: Flags, now: Date): string {
  const config = readConfig(flags.campaignDir);
  const runContext = readOptionalJson(path.join(flags.campaignDir, 'run-context.json')) as { route?: { schedule?: unknown } } | null;
  const wake_ups = planWakeUps({
    budget: readBudget(flags.campaignDir, config, now),
    issues: readQueueIssues(flags.campaignDir) ?? {},
    role: coordinationRole(config),
    nowIso: now.toISOString(),
  });
  return JSON.stringify({ schedule: runContext?.route?.schedule === 'routine' ? 'routine' : 'turn', wake_ups }, null, 2);
}
