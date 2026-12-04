import * as fs from 'fs';
import * as path from 'path';
import { isSameRepoKey } from './campaign-status/queue.ts';
import type { QueueJson } from './campaign-status/types.ts';
import { readJsonFile } from './fs.ts';
import { WORKER_CONTEXT_FILE, type WorkerContextReport } from './worker-context-report.ts';

/** Persisted under `.blackhole/` while the opt-in experiment is armed. */
export const FRESH_SESSION_STATE_FILE = 'experiment-fresh-session.json';

export const FRESH_SESSION_TURN_MIN = 100;
export const FRESH_SESSION_TURN_MAX = 150;

export type FreshSessionSegment = {
  session_epoch: number;
  orchestrator_turn_start: number;
  orchestrator_turn_end: number;
  session_turns: number;
  merged_issues_at_end: number;
  recorded_at: string;
};

export type FreshSessionState = {
  schema: 1;
  session_epoch: number;
  session_turns: number;
  orchestrator_turn_at_session_start: number;
  pending_handoff: boolean;
  segments: FreshSessionSegment[];
};

export type FreshSessionHandoffVerdict = {
  active: boolean;
  handoff: boolean;
  reason: string | null;
  threshold: number | null;
  session_turns: number;
  session_epoch: number;
  orchestrator_turn_id: number;
};

/** Audit constants — 2026-12-03 workstation measurement (issue #1916); estimates marked in the comparison table. */
export const WORK_ENVIRONMENT_AUDIT_BASELINE = {
  audit_date: '2026-12-03',
  window_days: 7,
  orchestrator_cache_read_tokens: 624_000_000,
  orchestrator_share_of_host_tokens_pct: 35,
  long_sessions: [
    { session_id: '939dfe31', turns: 881, reread_share: 0.995 },
    { session_id: 'c53f8e4e', turns: 300, reread_share: 0.994 },
  ],
  fresh_context_signal: 'insufficient_data' as const,
  long_session_count_in_window: 8,
};

export const emptyFreshSessionState = (): FreshSessionState => ({
  schema: 1,
  session_epoch: 0,
  session_turns: 0,
  orchestrator_turn_at_session_start: 0,
  pending_handoff: false,
  segments: [],
});

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Absent block or invalid value ⇒ inert (null). Valid values are integers in [100, 150]. */
export const readFreshSessionEveryTurns = (config: Record<string, unknown>): number | null => {
  const exp = config.experiment;
  if (!isPlainObject(exp)) return null;
  const raw = exp.fresh_session_every_turns;
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new Error(`experiment.fresh_session_every_turns must be an integer in [${FRESH_SESSION_TURN_MIN}, ${FRESH_SESSION_TURN_MAX}]`);
  }
  if (raw < FRESH_SESSION_TURN_MIN || raw > FRESH_SESSION_TURN_MAX) {
    throw new Error(
      `experiment.fresh_session_every_turns=${raw} is out of range [${FRESH_SESSION_TURN_MIN}, ${FRESH_SESSION_TURN_MAX}]`,
    );
  }
  return raw;
};

export const statePath = (campaignDir: string): string => path.join(campaignDir, FRESH_SESSION_STATE_FILE);

export const loadFreshSessionState = (campaignDir: string): FreshSessionState => {
  const file = statePath(campaignDir);
  if (!fs.existsSync(file)) return emptyFreshSessionState();
  const parsed = readJsonFile(file, file) as FreshSessionState;
  if (parsed.schema !== 1 || !Array.isArray(parsed.segments)) return emptyFreshSessionState();
  return {
    schema: 1,
    session_epoch: Number(parsed.session_epoch) || 0,
    session_turns: Number(parsed.session_turns) || 0,
    orchestrator_turn_at_session_start: Number(parsed.orchestrator_turn_at_session_start) || 0,
    pending_handoff: parsed.pending_handoff === true,
    segments: parsed.segments,
  };
};

export const saveFreshSessionState = (campaignDir: string, state: FreshSessionState): void => {
  const file = statePath(campaignDir);
  fs.mkdirSync(campaignDir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
};

export const countMergedIssues = (queue: QueueJson | null): number =>
  Object.entries(queue?.issues ?? {}).filter(([key, issue]) => isSameRepoKey(key) && issue.status === 'merged').length;

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
};

export const evaluateFreshSessionHandoff = (
  config: Record<string, unknown>,
  state: FreshSessionState,
  orchestratorTurnId: number,
): FreshSessionHandoffVerdict => {
  const threshold = readFreshSessionEveryTurns(config);
  if (threshold === null) {
    return {
      active: false,
      handoff: false,
      reason: 'experiment.fresh_session_every_turns unset — inert',
      threshold: null,
      session_turns: state.session_turns,
      session_epoch: state.session_epoch,
      orchestrator_turn_id: orchestratorTurnId,
    };
  }
  if (state.pending_handoff) {
    return {
      active: true,
      handoff: true,
      reason: 'pending_handoff still set — coordinator must start a fresh orchestrator session, then run session-resumed',
      threshold,
      session_turns: state.session_turns,
      session_epoch: state.session_epoch,
      orchestrator_turn_id: orchestratorTurnId,
    };
  }
  const handoff = state.session_turns >= threshold;
  return {
    active: true,
    handoff,
    reason: handoff ? `session_turns ${state.session_turns} >= threshold ${threshold}` : null,
    threshold,
    session_turns: state.session_turns,
    session_epoch: state.session_epoch,
    orchestrator_turn_id: orchestratorTurnId,
  };
};

export type TurnEndResult = {
  verdict: FreshSessionHandoffVerdict;
  state: FreshSessionState;
  segment: FreshSessionSegment | null;
};

/** Call after the orchestrator increments `orchestrator_turn_id` and finishes the checkpoint write. */
export const recordFreshSessionTurnEnd = (
  campaignDir: string,
  config: Record<string, unknown>,
  orchestratorTurnId: number,
): TurnEndResult => {
  const threshold = readFreshSessionEveryTurns(config);
  let state = loadFreshSessionState(campaignDir);
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = (fs.existsSync(queuePath) ? readJsonFile(queuePath, queuePath) : null) as QueueJson | null;
  const merged = countMergedIssues(queue);

  if (threshold === null) {
    return {
      verdict: evaluateFreshSessionHandoff(config, state, orchestratorTurnId),
      state,
      segment: null,
    };
  }

  if (state.session_epoch === 0 && state.session_turns === 0 && state.orchestrator_turn_at_session_start === 0) {
    state = {
      ...state,
      session_epoch: 1,
      orchestrator_turn_at_session_start: orchestratorTurnId,
    };
  }

  const nextTurns = state.session_turns + 1;
  state = { ...state, session_turns: nextTurns };

  const verdict = evaluateFreshSessionHandoff(config, state, orchestratorTurnId);
  let segment: FreshSessionSegment | null = null;

  if (verdict.handoff && !state.pending_handoff) {
    segment = {
      session_epoch: state.session_epoch,
      orchestrator_turn_start: state.orchestrator_turn_at_session_start,
      orchestrator_turn_end: orchestratorTurnId,
      session_turns: nextTurns,
      merged_issues_at_end: merged,
      recorded_at: new Date().toISOString(),
    };
    state = {
      ...state,
      pending_handoff: true,
      segments: [...state.segments, segment],
    };
  }

  saveFreshSessionState(campaignDir, state);
  return { verdict: evaluateFreshSessionHandoff(config, state, orchestratorTurnId), state, segment };
};

/** Call on the first orchestrator turn after the coordinator spawned a fresh session. */
export const acknowledgeFreshSessionResume = (
  campaignDir: string,
  orchestratorTurnId: number,
): FreshSessionState => {
  const state = loadFreshSessionState(campaignDir);
  if (!state.pending_handoff) return state;
  const next: FreshSessionState = {
    ...state,
    pending_handoff: false,
    session_epoch: state.session_epoch + 1,
    session_turns: 0,
    orchestrator_turn_at_session_start: orchestratorTurnId,
  };
  saveFreshSessionState(campaignDir, next);
  return next;
};

export type ComparisonRow = {
  variant: string;
  tokens_per_merged_pr: string;
  cache_read_share: string;
  median_session_turns: string;
  quality_signals: string;
};

export const buildComparisonRows = (
  campaignDir: string,
  workerContext: WorkerContextReport | null,
): ComparisonRow[] => {
  const state = loadFreshSessionState(campaignDir);
  const sessionTurns = state.segments.map((s) => s.session_turns);
  const medianSessionTurns =
    sessionTurns.length > 0 ? String(Math.round(median(sessionTurns)!)) : 'pending measurement';
  const medianLong = median(WORK_ENVIRONMENT_AUDIT_BASELINE.long_sessions.map((s) => s.turns));
  const medianReread = median(WORK_ENVIRONMENT_AUDIT_BASELINE.long_sessions.map((s) => s.reread_share));
  const estTokensPerPr =
    workerContext?.spawns_per_merged_pr !== null && workerContext?.spawns_per_merged_pr !== undefined
      ? `worker spawns/merged PR ${workerContext.spawns_per_merged_pr.toFixed(2)} (runtime, not orchestrator tokens)`
      : 'pending — run worker-context-report.ts --record';

  const experimentTokens =
    state.segments.length > 0
      ? `segments recorded: ${state.segments.length}; per-PR orchestrator tokens need usage export (owner-scheduled)`
      : 'pending measurement — arm experiment.fresh_session_every_turns and run a campaign slice';

  return [
    {
      variant: 'Baseline (long orchestrator session)',
      tokens_per_merged_pr: `~${Math.round(WORK_ENVIRONMENT_AUDIT_BASELINE.orchestrator_cache_read_tokens / 1_000_000)}M cache-read / 7d host window (estimate — not per-PR)`,
      cache_read_share: medianReread === null ? 'n/a' : `~${medianReread.toFixed(3)} (estimate)`,
      median_session_turns: medianLong === null ? 'n/a' : `~${Math.round(medianLong)} (estimate, audit)`,
      quality_signals: `fresh-context signal: ${WORK_ENVIRONMENT_AUDIT_BASELINE.fresh_context_signal}; ${WORK_ENVIRONMENT_AUDIT_BASELINE.long_session_count_in_window} long sessions in window`,
    },
    {
      variant: 'Fresh session every 100–150 turns (experiment)',
      tokens_per_merged_pr: experimentTokens,
      cache_read_share: 'pending measurement',
      median_session_turns: medianSessionTurns,
      quality_signals: `${estTokensPerPr}; adoption is owner-gated after comparison`,
    },
  ];
};

export const renderComparisonMarkdown = (rows: ComparisonRow[]): string => {
  const header = '| Variant | Tokens per merged PR | Cache-read share | Median session turns | Quality signals |';
  const sep = '| --- | --- | --- | --- | --- |';
  const body = rows.map(
    (r) => `| ${r.variant} | ${r.tokens_per_merged_pr} | ${r.cache_read_share} | ${r.median_session_turns} | ${r.quality_signals} |`,
  );
  return ['## Fresh-session experiment — results template', '', header, sep, ...body, ''].join('\n');
};

export const readWorkerContextReport = (campaignDir: string): WorkerContextReport | null => {
  const file = path.join(campaignDir, WORKER_CONTEXT_FILE);
  if (!fs.existsSync(file)) return null;
  const parsed = readJsonFile(file, file) as WorkerContextReport & { recorded_at?: string };
  return parsed;
};