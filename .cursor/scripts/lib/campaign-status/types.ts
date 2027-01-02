import type { AgentWaitSummary } from '../agent-wait.ts';
import type { IssuesPerPr } from './issues-per-pr.ts';
import type { WorkerContextRecord } from '../worker-context-report.ts';
import type { UsageVerdictName, WeeklyPace } from '../usage-budget.ts';
import type { UsageSourceName } from '../usage-source.ts';
import type { ScaleDecision } from '../scale.ts';
import type { PrSizingEscapeRate } from './pr-sizing-escape.ts';
import type { ConceptApprovalRow } from './concept-rows.ts';

// Mirrors the `route` object SSOT — `queue-dag.md` § `route` object. Field names and enum
// values are frozen there; this type must not rename or add fields (V-INT-01 / V-DRY-01).
// omits: docs_impact, ui, confidence.docs, confidence.brainstorm, confidence.analysis, confidence.ui — not read by campaign-status.ts's current consumers (V-SHAPE-01 declared narrowing).
export type Route = {
  needs_split?: boolean;
  needs_clarification?: boolean;
  needs_research?: boolean;
  needs_investigation?: boolean;
  needs_analysis?: boolean;
  needs_brainstorm?: boolean;
  needs_design?: boolean;
  task_type?: 'feature' | 'bugfix' | 'refactor' | 'docs';
  plan_mode?: 'skip' | 'quick' | 'full';
  security_review_required?: boolean;
  confidence?: { split?: number; design?: number; plan_mode?: number; security?: number };
  body_hash?: string;
  computed_at_phase?: 'handle' | 'plan' | 'implement' | 'review';
  revision?: number;
};

/** Queue state a score was made against: each dependency's status and the linked PR (`pareto-score.ts` `staleness`). */
export type ScoreBasis = { deps: Record<string, string>; pr: number | null };

// Narrow view of `queue.json`'s per-issue entry — field names and semantics are frozen in
// `queue-dag.md` § Field rules; this type reads a subset and never renames or redefines one.
/** The campaign's own review verdict for the PR, written at review triage (`phase-review.md`); `pr_facts.verdict` stays the `ai-review:*` label only. */
export type LastReview = { status: 'approved' | 'changes_requested' | 'rethink'; head_sha?: string | null; at: string };

/**
 * The remote CI of the entry's `pr` under `pipeline.ci_mode: async`, on one head: written by `scripts/ci-drain.ts` alone, live only while `pr` equals the entry's.
 * `ready` means CI is green there, not that the merge gate passed. `settled_at` is null while the head waits.
 */
export type CiWatch = { pr: number; head: string; state: 'awaiting-ci' | 'ready' | 'needs-fix' | 'merged'; awaiting_since: string; settled_at: string | null; stuck?: true };

export type QueueIssue = {
  title?: string;
  phase?: string;
  status?: string;
  pr?: number | null;
  /** The owner was asked about a planner low-ROI halt (`queue-dag.md` § Per-issue fields). */
  low_roi_asked?: boolean;
  /** The linked PR as the last forge sync read it; absent while `pr` is null. */
  pr_facts?: PrFacts;
  /** The campaign's own review verdict, the fallback when the PR carries no `ai-review:*` label; the forge sync preserves it (`queue-dag.md` § Per-issue fields). */
  last_review?: LastReview | null;
  ci_watch?: CiWatch;
  /** Live worker stamp, written through the state guard at spawn and cleared at triage; a stamped entry is held `running`. */
  dispatch?: { receipt_id: string; role: string; step: string; at: string };
  /** The number of acceptance criteria in the issue body (`acceptanceItems`), refreshed by the forge sync. */
  ac_count?: number;
  notes?: string | null;
  /** The issue waits for the owner to accept its author (`author-trust.ts`): written by the forge sync alone, and never on a `ready`, `in-flight` or dispatched entry. */
  awaiting_acceptance?: true;
  /** What the entry had when that wait began: another wait, or a note a worker or the owner left (`asHeld`). */
  held_from?: { status: 'ready' | 'blocked'; notes: string | null };
  /** `textDigest` of the text the owner accepted; absent for a trusted author. */
  accepted_text?: string;
  /** The park label the campaign wants on this entry while it is blocked (`needs-owner`, `awaiting-decision`, `blocked/<reason>`). */
  park_kind?: string;
  /** Forge labels mirrored by the forge sync; `in-progress:*` / `agent:*` name the lane that owns the issue. */
  labels?: string[];
  depends_on?: number[];
  /** The `depends_on` numbers outside the queue that the forge sync read as closed or merged (`unmetDependencies`). */
  landed_deps?: number[];
  /** Globs the plan declares it touches; `planWave` holds an issue whose globs overlap a live or admitted one. */
  touch_paths?: string[];
  /** Owns the schema migration; at most one such issue runs at a time. */
  migration_slot?: boolean;
  /** Demoted from an over-budget group (`planDemoteGroup`) or split out of one (`planSplitMember`); never grouped again. */
  group_demoted?: boolean;
  /** What the last PR-dependency sync saw on the forge (forge-sync.md § 6.8). */
  forge_deps?: { synced: string[]; body_cross: string[]; read_at?: string };
  /** The parent the last sub-issue sync saw on the forge, and when it was read (forge-sync.md § 6.8). */
  forge_parent?: { synced: number | null; read_at?: string };
  /** Null when no size label is on the forge issue. */
  size?: string | null;
  review_iteration?: number;
  rounds_to_lgtm?: number;
  /** The last red head a CI fix round was recorded for, once per head (`ci-diagnosis.md` § Fix-loop routing). */
  last_ci_fix?: { pr: number; head_sha: string; at: string };
  reviewed_head_shas?: string[];
  stacked_on?: number | null;
  parent_tip_sha?: string | null;
  stacked_on_pr?: number | null;
  parent_branch?: string | null;
  /** Merge order, read by `mergeEligible` (`merge-gate.md` § 1): never while `merge_hold`, nor before each `merge_after` issue is done. */
  merge_hold?: boolean | null;
  merge_after?: number[] | null;
  /** The pull request this issue's own one was folded into, which lands it (`queue-dag.md`). */
  folded_into?: number | null;
  /** Forge milestone title, synced every turn; a workstream source (`status_page.streams.from: milestone`). */
  milestone?: string | null;
  /** Parent epic issue; a workstream source (`status_page.streams.from: epic`). */
  epic_parent?: number | null;
  /** `audit` when the issue carries a label of `audit_scope_labels`; written by the forge sync, absent on every other entry. */
  kind?: 'audit';
  /** Set in memory by `withApprovedDesigns`, never stored: the chain skips the design steps. */
  design_approved?: boolean;
  route?: Route;
  /** Grouped dispatch (`wave_scheduling.pr_sizing`); absent until the grouping engine writes them. */
  group_id?: string;
  group_lead?: number;
  group_members?: number[];
  /**
   * Marks an open PR of another lane or a bot that this campaign adopted, so it gets a route and a retroactive plan carried onto its branch before review.
   * Written only by `scripts/record-adoption.ts`; live only while `pr` equals this entry's `pr`, so a closed or replaced PR leaves it inert.
   * `stage` walks plan -> carry -> done; `plan_attempts` counts adoption plans that did not come back ready.
   */
  adopted?: { pr: number; head_ref: string; at: string; stage: 'plan' | 'carry' | 'done'; plan_attempts?: number };
  /** Router spawns counted for an own open PR with no recorded route (`record-route.ts attempt`); cleared when the route records, parks the entry at `ROUTER_ATTEMPT_LIMIT`. */
  router_attempts?: number;
  milestone_plan_id?: string;
  /** The initiative and the one of its milestones that has claimed this issue (`queue.initiatives`); both or neither. Distinct from the forge `milestone` title and from `milestone_plan_id`. */
  initiative?: string;
  milestone_id?: string;
  /** Parsed from the forge body's `Pareto:` line by the forge sync (`scripts/lib/pareto.ts`); absent when unscored. `scored_at`/`rationale`/`basis` are written by `scripts/pareto-score.ts apply` and kept by the sync while the forge line is unchanged. */
  pareto?: { gain: number; effort: number; priority: number; scored_at?: string; rationale?: string; basis?: ScoreBasis };
  /** The time (`YYYY-MM-DDTHH:MMZ`) of the forge body's `Not before:` line, written by the forge sync; the issue is not started before it (`notBeforeHold`). */
  not_before?: string;
};

/** The exit condition of a drain milestone (`pr-drain.ts`); at least one field. */
export type PrDrain = { prs?: number[]; stale_hours?: number };

export type InitiativeMilestone = {
  id: string;
  issues: number[];
  touch_paths?: string[];
  /** Ids of milestones of the same initiative; acyclic. */
  depends_on?: string[];
  pr?: number | null;
  status: string;
  /** Listed issues that left the milestone (closed, claimed elsewhere, moved); a drop never edits `issues`, which keeps listing them. */
  dropped?: Array<{ issue: number; reason: string; at: string }>;
  /** Makes it a drain milestone: it is over once this holds, whatever its issues do. */
  drain?: PrDrain;
};

/** The scope every worker of the initiative is given (`initiative-brief.ts`); each field optional. */
export type InitiativeBrief = { problem?: string; goals?: string[]; not_goals?: string[]; success_kpi?: string };

/** Limits an initiative sets on itself (`stop-rules.ts`). */
export type StopRules = { max_consecutive_failures?: number; min_kpi_delta?: number };

export type Initiative = {
  topic: string;
  status: string;
  /** The plan file its milestones were taken from (`initiative-plan.ts`); absent on an initiative the campaign designed itself. */
  plan_file?: string;
  /** It never becomes `done`: with every milestone over it is designed again. */
  perpetual?: true;
  brief?: InitiativeBrief;
  stop_rules?: StopRules;
  /** Set exactly while `status` is `paused`: the rule that was broken and what was observed. */
  pause_reason?: string;
  /** When the owner last resumed it; earlier failures no longer count. */
  resumed_at?: string;
  /** Pull requests of its issues closed unmerged since the last merged one, written by the forge sync. */
  failed_prs?: Array<{ pr: number; at: string }>;
  milestones: InitiativeMilestone[];
};

/** One open agent pull request on the forge as the last forge sync read it (`open_agent_prs`); same predicate as `claim.ts`. */
export type OpenAgentPr = { number: number; draft?: boolean };

export type QueueJson = {
  refreshed_at?: string;
  campaign_started_at?: string;
  /** Owner pins: the run takes these first (`planWave`). */
  user_queue_order?: number[];
  /** Sorted by number; absent before the first sync that writes it. */
  open_agent_prs?: OpenAgentPr[];
  issues?: Record<string, QueueIssue>;
  /** Optional: milestone-sized bundles of issues, keyed by initiative id (`queue-dag.md` § Root-level fields). */
  initiatives?: Record<string, Initiative>;
};

export type LedgerFinding = {
  id?: string;
  vcode?: string;
  severity?: string;
  status?: string;
  summary?: string;
  deferred_to_issue?: number | null;
  issue_ref?: number | null;
  pr_ref?: number | null;
  // ADR-042 — hook-derived rows only: occurrence count and most-recent-arrival
  // timestamp, plus the pre-existing created_at as a sort fallback when last_seen_at is absent.
  occurrences?: number;
  last_seen_at?: string;
  created_at?: string;
  reconciliation_rule?: string | null;
};

export type LedgerJson = {
  refreshed_at?: string;
  findings?: LedgerFinding[];
};

export type CheckpointMeta = {
  orchestrator_turn_id?: number;
  last_completed_phase?: string;
  refreshed_at?: string;
};

export type ForgeCounts = {
  openIssues: number;
  openPrs: number;
  /** The open PRs behind `openPrs`, when they were fetched; absent offline (`--no-gh`) or on a failed list. */
  openPrList?: Array<{ number: number; title: string }>;
  ok: boolean;
  error?: string;
};

// Narrow config subset this renderer reads — mirrors forge-scope.ts's per-consumer narrow type
// rather than introducing a shared monolithic CampaignConfig (V-KISS-01).
export type ConfigSummaryInput = {
  scope_milestone?: string;
  scope_labels?: string[];
  merge_mode?: string;
  parallel_max?: number;
  kaizen?: { enabled?: boolean };
  docs_governance?: { enabled?: boolean };
  incident_mode?: { enabled?: boolean; parallel_max_override?: number };
  scaling?: { floor?: number; cap?: number; mb_per_worker?: number };
  status_page?: {
    enabled?: boolean;
    streams?: StreamConfig;
    links?: Array<{ label?: string; url?: string }>;
  };
  /** The recorded campaign scope (`config-template.md` § `campaign_scope`), written by `scripts/campaign-record.ts`. */
  campaign_scope?: { entries?: ScopeEntry[] };
  autonomy?: { mode?: string };
  display_targets?: number[];
};

/** The kinds a scope entry can have. `in` includes work; the others say why work is not being done. */
export const SCOPE_KINDS = ['in', 'parked', 'deferred', 'blocked_upstream', 'out'] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

/** One line of the recorded campaign scope. `refs` names issues or PRs; `filter` marks the line the launch gate writes. */
export type ScopeEntry = {
  kind: ScopeKind;
  text: string;
  /** `YYYY-MM-DD` the owner set it. */
  set_at: string;
  reason?: string;
  refs?: number[];
  filter?: boolean;
};

/** One owner decision (`owner-decisions.json`), appended by `scripts/campaign-record.ts decision` or `resolve`. */
export type OwnerDecision = {
  date: string;
  text: string;
  refs?: number[];
  concept_approval?: { issue: number; body_hash: string };
  /** The `PD-<n>` id and the bare answer a `resolve` recorded; rows from before this carry neither. */
  id?: string;
  answer?: string;
  /** The ids this row, or the question it answers, had before state merges gave them to others. */
  renumbered_from?: string[];
  /** The `evidence` of the question a `resolve` answered: another reason is another question (`isSameAsk`). */
  evidence?: string;
  /** On a design card's answer: the `route.body_hash` each issue was asked about. */
  body_hashes?: Record<string, string>;
  /** On a hold: what keeps it apart from another hold of the same words (`stampRuling`). */
  nonce?: string;
  /** On a release: the holds that stood when it was recorded (`stands`). */
  releases?: string[];
};

/** One decision-journal record as the status page lists it; store locators and Pareto scores stay off the page. */
export type DecisionRow = {
  id: string;
  kind: string;
  at: string;
  actor: string;
  issues: number[];
  prs: number[];
  text: string;
  reason: string | null;
  outcome: string | null;
};

/** How issues map to workstreams. Absent ⇒ one stream holding everything. */
export type StreamConfig = {
  from?: 'label' | 'milestone' | 'epic';
  /** `from: label` only: the label prefix naming a stream (default `stream:`). */
  label_prefix?: string;
  /** Issue or PR number → stream name; wins over `from`. */
  overrides?: Record<string, string>;
  /** Stream for an item `from` cannot place (default `All work`). */
  default?: string;
};

/**
 * Review verdict, CI and mergeability of one open PR, read from the forge. Absent offline. The
 * reads are independent: one that failed leaves its fact unknown (`ci: 'unknown'`,
 * `review_read: false`, `mergeable: null`) and keeps the others.
 */
export type PrSignal = {
  /** The PR's `ai-review:*` label without the prefix, or null when it carries none or `review_read` is false. */
  review: string | null;
  /** False when the PR read that carries the labels failed, so a null `review` means "not read", not "no verdict". */
  review_read: boolean;
  /** `none` is a CI in which nothing ran (no check, or only skipped ones); `unknown` is a CI read that failed. */
  ci: 'green' | 'failing' | 'running' | 'none' | 'unknown';
  /** Names of the failing checks. */
  failing: string[];
  /** False when the forge reports a conflict; null when it has not computed it yet. */
  mergeable: boolean | null;
};

/**
 * A pull request the forge reports as merged, with its merge time. `closes` holds the issues its
 * body closes (`Closes #N`); `labels` is absent when the forge channel does not report them.
 */
export type MergedPr = { number: number; title: string; mergedAt: string; closes?: number[]; labels?: string[] };

/** What the forge sync read of an entry's linked PR (`forge-sync.md` § 5); CI is deliberately not cached. `mergeable: null` is not computed or not read, never clean. */
export type PrFacts = {
  state: 'open' | 'merged' | 'closed-unmerged' | 'folded-into' | 'unknown';
  /** The `ai-review:*` label suffix; null when the PR carries none or was not read. */
  verdict: string | null;
  mergeable: boolean | null;
  read_at: string;
  /** Absent when the listing did not say, or the PR was not in it: an unknown draft state is never read as a draft. */
  draft?: boolean;
  /** How the label was dated against the head, on a forge that can date one; absent elsewhere. */
  verdict_read?: VerdictRead;
};

/** `current`: the label was set after `head` reached its branch. `updated_at` is the PR's at that read; null when the dating failed. */
export type VerdictRead = { label: string; head: string; current: boolean; updated_at: string | null; undated?: boolean; promoted_from?: string };

export type StatusMode = 'dashboard' | 'config-summary' | 'json' | 'html' | 'data' | 'db-batch' | 'summary' | 'stale-check' | 'record-refresh';

export type StatusArgs = {
  mode: StatusMode;
  campaignDir: string;
  skipGh: boolean;
  /** `--include-security-text`, and the mode is one of the two local outputs. */
  includeSecurityText: boolean;
  /** `--html` only: absolute output path; null ⇒ `<campaignDir>/.tmp/status.html`. */
  outPath: string | null;
  /** `--data` only: absolute directory the row files are written to; null otherwise. */
  dataDir: string | null;
  /** `--db-batch` only: absolute directory `writes.json` and its docs are written to; null otherwise. */
  dbBatchDir: string | null;
  /** `--record-refresh` only: absolute path of the file whose mtime becomes the refresh time; null otherwise. */
  recordRefreshFile: string | null;
  /** `--db-batch` only: the `ArtifactData list` out_dir root pinning document versions; null ⇒ every doc is created. */
  versionsDir: string | null;
  /** `--summary` only: the raw `--usage` JSON (parsed by `main`, which exits 2 on a malformed one); null otherwise. */
  usage: string | null;
  /** `--summary` only: `--now` in epoch seconds; null ⇒ the clock. */
  now: number | null;
  /** `--summary --json`: print the rows and the question cards as JSON. */
  summaryJson: boolean;
  /** `--summary --unattended`: this invocation has no owner to ask, so the launch gate is print-only. */
  unattended: boolean;
  /** `--summary --mode catchup` only: the catchup flags; null for `--mode run` (the default) and every other mode. */
  catchup: CatchupArgs | null;
  /** `--summary --unattended` in run mode only: the launch flags given (empty when none); null otherwise. */
  launchFlags: LaunchFlags | null;
};

/** The run-mode launch flags of `--summary --unattended`: each must match `config.json` (`flagRefusals`). */
export type LaunchFlags = {
  mergeMode?: string;
  scopeMilestone?: string;
  scopeLabels?: string[];
  parallelMax?: number;
  stopWorkersAt?: number;
  usageBudget?: boolean;
  kaizen?: boolean;
  staging?: boolean;
};

/** The catchup flags of `--summary --mode catchup`; each override is for this invocation only. */
export type CatchupArgs = {
  usageFile: string | null;
  floorPct: number | null;
  weeklyTarget: number | null;
  fiveHourTarget: number | null;
  noSpawnAt: number | null;
  stopWorkersAt: number | null;
  lane: string | null;
  parallelMax: number | null;
};

/** Queue and ledger counts — the single computation both the text dashboard and the report read. */
export type StatusCounts = {
  queue: {
    active: number;
    done: number;
    in_flight: number;
    blocked: number;
    ready: number;
    /** Active entries whose `status` is missing or outside the documented set (listed in `unclassified`). */
    unclassified: number;
    /** Every `status` value present in queue.json, including ones outside the documented enum. */
    by_status: Record<string, number>;
  };
  ledger: { open: number; block: number; warn: number; info: number; deferred: number };
};

/** One queue issue as the status page shows it. Every string is untrusted state — escape before rendering. */
export type StatusItem = {
  issue: number;
  title: string;
  phase: string | null;
  status: string | null;
  pr: number | null;
  notes: string | null;
  /** Plain-language next step derived from phase/status/PR. */
  next_step: string;
  /** Forge link to the PR; set on `waiting_on_owner` items that have one and whose URL can be built. */
  pr_url?: string | null;
};

/** Blocked issues sharing one wait reason: an `awaiting-*` gate token, or `dependency` / `overlap` / `merge-conflict` / `other`. */
export type BlockedGroup = {
  waits_on: string;
  /** True when only the owner can clear it (an `awaiting-*` gate, a `blocked-escalated:` note or a merge-order cycle). */
  owner: boolean;
  count: number;
  issues: StatusItem[];
};

/** Why a non-owner blocked issue waits, derived from its labels, note and `depends_on`; no new state. */
export type BlockedClassKind = 'tracking_issue' | 'dependency' | 'merge_conflict' | 'overlap' | 'sequenced_phase' | 'other' | 'another_lane';

/** The extra rows `elseClasses` adds after the blocked classes on the page: `unclassified` and `untracked_prs`. */
export type ElseClassKind = BlockedClassKind | 'unclassified' | 'untracked_pr';

/** Blocked non-owner issues sharing one reason class. Every such issue is in exactly one class. */
export type BlockedClass = {
  class: ElseClassKind;
  /** Plain-language name for the page. */
  label: string;
  count: number;
  /** True when an item's note addresses the owner (`owner:` / `needs-owner`) outside another lane; the page renders it open. */
  attention: boolean;
  issues: StatusItem[];
};

/**
 * `bun run status --json` output, and the input of `--html`. Same data the text dashboard shows,
 * computed from the same helpers. Documented in `src/references/coordinator-dashboard.md`
 * § Status page. Bump `schema_version` on any breaking field change.
 */
/**
 * A PR that reached LGTM and waits on the owner to merge: delivered under `leave-open`, or held by
 * the low-risk merge gate (`needs-chef`). `held_for` is set only for a held PR and carries the
 * categories its note names (`''` when the note names none). `pr_url` is null when no link can be built.
 */
export type ReadyToMergeItem = StatusItem & { pr_url: string | null; held_for?: string };

/** A loud line `bun run status` prints when the campaign's state stopped moving, its page was never published, or a state file is corrupt. */
export type StatusAlert = { kind: 'stale_state' | 'not_synced' | 'page_never_published' | 'corrupt_state'; message: string };

/** What the campaign is doing right now. `stale` replaces any other kind when the state is old. */
export type StatusStateKind = 'running' | 'waiting_on_you' | 'idle' | 'done' | 'stale';

export type StatusState = {
  kind: StatusStateKind;
  /** The state the campaign would show if it were fresh; equals `kind` unless `kind` is `stale`. */
  underlying: Exclude<StatusStateKind, 'stale'>;
  /** Short reason, e.g. `2 workers active`. */
  reason: string;
  /** Newest of `checkpoint.refreshed_at` / `campaign.queue_refreshed_at`; null when neither parses. */
  last_activity_at: string | null;
  /** Age of `last_activity_at` at `generated_at`, in hours; null when unknown. */
  stale_hours: number | null;
  /** What the owner has to do, or the "running on its own" line. */
  next_action: string;
};

/** One milestone of an initiative as `--json` reports it; counts come from the queue entries, never the forge. */
export type InitiativeMilestoneReport = {
  id: string;
  status: string;
  pr: number | null;
  /** Issues the milestone lists. */
  issues: number;
  /** Listed issues whose queue entry is merged or closed. */
  merged: number;
  /** Listed issues neither done nor dropped; one absent from the queue counts as open. */
  open: number;
  dropped: Array<{ issue: number; reason: string; at: string }>;
  /** The `depends_on` milestones still open (`openParents`). */
  blocked_by: string[];
};

export type InitiativeReport = { id: string; topic: string; status: string; pause_reason?: string; milestones: InitiativeMilestoneReport[] };

export type StatusReport = {
  schema_version: 1;
  generated_at: string;
  campaign: {
    repo: string | null;
    scope: { milestone: string | null; labels: string[] };
    started_at: string | null;
    queue_refreshed_at: string | null;
  };
  /** The queue's `initiatives` with per-milestone state; `[]` when the queue has none. Additive. */
  initiatives: InitiativeReport[];
  /** The banner: running / waiting on you / idle / done, or stale when the state is old. Additive. */
  state: StatusState;
  /** Stale-state and never-published lines, empty when all is well. Additive. */
  alerts: StatusAlert[];
  checkpoint: {
    turn: number | null;
    refreshed_at: string | null;
    last_completed_phase: string | null;
    /** Lines of the checkpoint's `## Notes` section. */
    notes: string[];
    /** Lines of the checkpoint's `## In-flight workers` section. */
    active_workers: string[];
  };
  forge: ForgeCounts;
  counts: StatusCounts;
  queue_health: 'healthy' | 'stalled' | 'degraded';
  /**
   * Open PRs delivered at LGTM (`leave-open` mode: queue `notes` starts with `delivered-at-LGTM`),
   * which passed review, CI and the conflict check — the owner reviews and merges them.
   */
  ready_to_merge: ReadyToMergeItem[];
  waiting_on_owner: StatusItem[];
  /** In-flight issues not yet in review. */
  in_flight: StatusItem[];
  /** In-flight issues in the review phase. */
  in_review: StatusItem[];
  blocked: BlockedGroup[];
  /** The non-owner part of `blocked`, regrouped by reason class. Additive: `blocked` is unchanged. */
  blocked_classes: BlockedClass[];
  ready: StatusItem[];
  /** Active entries whose `status` is missing or undocumented, so no section above lists them. Additive. */
  unclassified: StatusItem[];
  /**
   * Open forge PRs that no queue entry's `pr` names (work opened without an issue). `null` when the
   * open-PR list was not fetched (`--no-gh` or a forge failure), so "none" is never claimed unchecked. Additive.
   */
  untracked_prs: Array<{ pr: number; title: string }> | null;
  /** Newest merged/closed items, highest PR then issue number first (the queue carries no merge time), at most 5. */
  recently_done: StatusItem[];
  /** Open findings, BLOCK first then most recent — the dashboard's `Ledger open` order, uncapped. */
  ledger_open: Array<{
    id: string | null;
    vcode: string | null;
    severity: string | null;
    summary: string;
    issue_ref: number | null;
  }>;
  /** How many of `ledger_open` are parked as `manual-triage`: no rule could settle them, so each needs a look. Additive. */
  ledger_manual_triage: number;
  host: {
    /** The `bun run status` pace line, or null when `pace-log.jsonl` has no record. */
    pace: string | null;
    /** Plugin-drift and other environment lines the text dashboard prints after the counts. */
    notes: string[];
  };
  /** The recorded campaign scope; `recorded: false` when `config.json` has none; surfaces then print the shared label from `scope-label.ts`. Additive. */
  scope_record: { recorded: boolean; entries: ScopeEntry[] };
  /** The decision journal's records, newest first (`decision-journal.ts`); `route` records included, the surfaces hide them by default. Additive. */
  decisions: DecisionRow[];
  /** Journal rows skipped for failing the record contract; the page notes the count only when above zero. Additive. */
  decisions_skipped: number;
  /** One sentence on where the run stands: the checkpoint's `## Headline`, else generated from the counts. Additive. */
  headline: { text: string; source: 'checkpoint' | 'generated' };
  /** What holds the run back: the checkpoint's `## Blocking the run` lines, else generated. Additive. */
  blockers: Array<{ text: string; tone: Tone; source: 'checkpoint' | 'generated' }>;
  /** Whether PR review verdicts, CI and conflicts were read from the forge this render. Additive. */
  forge_checked: boolean;
  /** Every queue entry and untracked PR as one card of the stage board. Additive. */
  board: BoardItem[];
  /** The board's counts; `on_you` is the length of `moves`. Additive. */
  stage_counts: StageCounts;
  /** What the owner can do now: PRs delivered at LGTM and owner gates first. Additive. */
  moves: Array<{ text: string; url: string | null; ref: number }>;
  /** Board items per workstream. Additive. */
  streams: Array<{ stream: string; done: number; in_review: number; left: number; next: string }>;
  /** Forge pages and configured links. Additive. */
  links: Array<{ label: string; url: string }>;
  /** The rules the run works under, read from `config.json`. Additive. */
  config_rows: Array<{ key: string; value: string }>;
  /** The usage reading and the usage-budget verdict for it (`budget.ts`); `probed: false` when no reading was found. Additive. */
  budget: BudgetPanel;
  /** Run route, the decisions mode with its parked count and the owner's absence, and the coordination role (`run-state.ts`). Additive. */
  run: RunPanel;
  /** Parked concept approvals, one per `concept-approval` decision in file order; the "Your move" panel's count line and links. Not part of `moves` or `stage_counts.on_you`. Additive. */
  concept_approvals: ConceptApprovalRow[];
  /** The parked owner decisions, most-blocking first: the "Decisions waiting for you" panel. Additive. */
  pending_decisions: PendingRow[];
  /** The runtime worker-context report `scripts/worker-context-report.ts --record` wrote; null when none is recorded. Additive. */
  worker_context: WorkerContextRecord | null;
  /** CI wait of the pull requests merged in the last 7 days; null when there is no readable record. Additive. */
  agent_wait: AgentWaitSummary | null;
  /** Issues closed per merged pull request, by day and over the last 7 days (`issues-per-pr.ts`). Additive. */
  issues_per_pr: IssuesPerPr;
  /** Post-merge BLOCK findings on grouped vs singleton merged PRs since campaign start (`pr-sizing-escape.ts`). Additive. */
  pr_sizing_escape: PrSizingEscapeRate;
};

/** The status page's usage-budget panel. Times are ISO 8601; every number is null when the window or the reading is absent. */
export type BudgetPanel = {
  /** Whether a current rate-limit reading was read; false ⇒ the page says "usage not probed". */
  probed: boolean;
  /** Why no reading was read; null when `probed`. */
  reason: string | null;
  /** Seconds since the rate-limit cache was written. */
  age_seconds: number | null;
  /** Only set when the plan has a current five_hour window. */
  five_hour_pct: number | null;
  five_hour_resets_at: string | null;
  weekly_pct: number | null;
  /** The weekly (seven_day) reset. */
  resets_at: string | null;
  /** `workersAllowed()`'s count, or `parallel_max` when the verdict is `unavailable`. */
  workers_allowed: number | null;
  verdict: UsageVerdictName | null;
  verdict_reasons: string[];
  /**
   * The weekly pace since the window opened, and when it reaches each distinct weekly threshold
   * (`no_new_starts_at`, `stop_campaign_at`): `at` null when not before the reset or already crossed. Null without a weekly window.
   */
  forecast: { pct_per_hour: number | null; reaches: Array<{ pct: number; at: string | null }> } | null;
  /** The usage source the reading came from (`usage-source.ts`); null when not probed. */
  source: UsageSourceName | null;
  /** The windows the reading shows: `five_hour` only when the plan has one. */
  windows: Array<'five_hour' | 'seven_day'>;
  /** Spending pace against `target_at_reset` over the usage history (`weeklyPace`); shown on every panel, `unknown` with a reason when it cannot be judged. */
  pace: WeeklyPace;
  /** `usage_budget.weekly.target_at_reset`: the weekly % the pace aims to land on at the reset; null when unset or invalid. */
  target_at_reset: number | null;
  /**
   * The last weekly reading of a cache older than `DEFAULT_RATE_LIMIT_MAX_AGE_SECONDS`, shown so the page is not blind
   * while `probed` stays false for pacing: its %, when it was written, its age, and where the line from 0% at the window
   * start to `target_at_reset` at the reset stands now (null without a target). Null when not stale or no weekly window is current. Additive.
   */
  stale: { weekly_pct: number; read_at: string; age_seconds: number; target_line_pct: number | null } | null;
};

/** A status colour name. Text always carries the meaning; the colour only repeats it. */
export type Tone = 'ok' | 'info' | 'warn' | 'bad' | '';

/**
 * Where a card sits. The page folds them into five columns: in review (`ready`, `review`, `active`),
 * blocked, not started (`you`, `todo`), parked, done.
 */
export type BoardStage = 'ready' | 'review' | 'active' | 'blocked' | 'you' | 'todo' | 'parked' | 'done';

export type BoardItem = {
  stage: BoardStage;
  /** The number the card links to: the PR when there is one, else the issue. */
  ref: number;
  kind: 'issue' | 'pr';
  issue: number | null;
  pr: number | null;
  title: string;
  /** One line saying where the item stands; empty for a plain not-started or done item. */
  status: string;
  tone: Tone;
  url: string | null;
  stream: string;
  /** Non-route decision records naming this card's issue; 0 for a card with no issue. */
  decisions: number;
};

export type StageCounts = {
  done: number;
  in_review: number;
  on_you: number;
  blocked: number;
  parked: number;
  not_started: number;
  total: number;
};

export type IssueRow = { num: number; issue: QueueIssue };

/** The launch summary's rows, in display order, for a run and for a catchup alike (`launch-summary.ts`). */
export const LAUNCH_ROW_KEYS = [
  'scope', 'order', 'roadmap', 'merge', 'pacing', 'budget', 'status_page', 'kaizen_staging',
  'release_contract', 'autonomy', 'resource_policy', 'wave_scheduling', 'peers', 'decisions', 'other_config',
] as const;
export type LaunchRowKey = (typeof LAUNCH_ROW_KEYS)[number];

export type GateOption = { label: string; description: string; preview?: string };

/** One section of the launch summary and, when adjustable, one question of its gate. */
export type LaunchRow = {
  key: LaunchRowKey;
  label: string;
  /** Short card header (12 characters at most). */
  header: string;
  value: string;
  consequence: string;
  /** False for a display-only row, which never becomes a question. */
  adjustable: boolean;
  /** The row's own choices; absent ⇒ Accept / Adjust. */
  options?: GateOption[];
  /** Status page only: the stored URL to probe before the gate asks. */
  probe_needed?: { url: string };
};

/**
 * How this run works, read from `run-context.json`, `config.json` and `pending-decisions.json`
 * (`run-state.ts`). Every field the page cannot read is null, with its reason where one exists.
 */
export type RunPanel = {
  /** The resolved route (`run-context.ts`); null when `run-context.json` is absent or holds no route. */
  route: {
    host: string | null;
    pattern: string;
    state_store: string | null;
    question_channel: string | null;
    forge_channel: string | null;
    missing: string[];
    refreshed_at: string | null;
    /** `route.worker_cap` (`workerCapOf`): the most workers the checkout can host, null when uncapped. */
    worker_cap: number | null;
  } | null;
  /** `decisions.mode` resolved (`decisionsMode`): `park` unless the config opts into `ask`. */
  decisions_mode: 'park' | 'ask';
  /** `config.json` still carries the retired `sleep_mode` block, which is ignored (`retiredSleepModeWarning`). */
  retired_sleep_mode: boolean;
  /** Decisions parked in `pending-decisions.json`; null when the file is unreadable (`parked_error`). */
  parked: number | null;
  parked_error: string | null;
  /** `usage_budget.coordination`; null when `usage_budget` is invalid (`coordination_invalid`). */
  coordination: { role: 'manager' | 'peer' | 'solo'; manager_session: string | null; peer_floor: number } | null;
  coordination_invalid: string | null;
  /** Artifacts promised vs staged vs carried; null when docs governance is off (or `doc_carry_error` is set). */
  doc_carry: DocCarry | null;
  doc_carry_error: string | null;
  /** Archivable deprecated docs and open `docs-lifecycle: archive` task; null when docs governance is off or `documentation/` is absent (or `doc_lifecycle_error` is set). */
  doc_lifecycle: DocLifecycle | null;
  doc_lifecycle_error: string | null;
  /** The installed mercure when it is a newer minor than the one blackhole was reviewed against (`run-context.json` `companions.mercure`); null otherwise. */
  mercure_unreviewed: { installed: string; reviewed: string } | null;
  /** Workers, shared slots and lanes (`parallel-rows.ts`); null when the caller did not read them. */
  parallel: ParallelWork | null;
};

/** Who works in parallel now, and why the last wave had the size it had. */
export type ParallelWork = {
  /** Live dispatch stamps of this queue. */
  running: number;
  /** The newest logged `decideScale` result; null when no wave logged one. */
  scale: (Pick<ScaleDecision, 'target' | 'live' | 'direction' | 'limited_by' | 'reason'> & { at: string }) | null;
  /** The shared slots per account, as this host sees them. `host` is `this host` or a hash, never a host name. */
  slots: Array<{ account: string; host: string; held: number; sessions: number; lapsed: number }>;
  slots_error: string | null;
  /** This campaign's configured lane; null for the default. */
  lane: string | null;
  /** The other lanes and sessions that hold open issues of this queue. */
  others: Array<{ name: string; issues: number[] }>;
};

/**
 * The Run panel's Doc carry totals over the live (not done) issues: routes promised and staged, docs
 * carried, issues with no route (named) or an unreadable manifest, and the issues past `handle` whose promised
 * routes are not all staged. `history` is the merged issues' routes promised/staged, null when none.
 */
export type DocCarry = {
  promised: number;
  staged: number;
  carried: number;
  unrouted: number[];
  unreadable: number;
  gaps: Array<{ issue: number; staged: number; promised: number }>;
  history: { promised: number; staged: number } | null;
  /** Unpromoted staged artifacts across completed (`merged`/`closed`) issues; omitted when not swept. */
  unpromoted_merged?: number;
};

/** The figures of `.blackhole/doc-health.json`; `stale` says why they are missing or not current. */
export type DocHealthSummary = {
  doc_debt?: 'yes' | 'no';
  lifecycle_debt?: number;
  decision_log_silent_prs?: number;
  stale?: string;
};

/**
 * The Run panel's Docs lifecycle counts from `planArchive` (`scripts/lib/doc-curate.ts`), the
 * open `docs-lifecycle: archive` issue number when one is filed, and synced `.blackhole/doc-health.json`
 * metrics when present.
 */
export type DocLifecycle = DocHealthSummary & {
  archivable: number;
  skipped: number;
  task: number | null;
};

/** One parked owner decision as the "Decisions waiting for you" panel lists it, most-blocking first. */
export type PendingRow = {
  id: string;
  question: string;
  /** The label of the recommended option. */
  recommended: string;
  waiting_items: number;
  gate: string | null;
  created_at: string;
};
