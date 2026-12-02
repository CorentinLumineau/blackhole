import type { CampaignScope } from '../forge-scope.ts';
import { issueMatchesScope } from '../forge-scope.ts';
import type { QueueJson } from './campaign-status/types.ts';
import { prLinksIssue } from './claim-release.ts';
import { latestClosingPrActivity } from './forge-adapter/claim.ts';
import { PHASE_LABEL_PREFIX } from './forge-adapter/phase.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr } from './forge-adapter/types.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, isClaimStale, LANE_LABEL_PREFIX, laneOfLabel, ownLanes } from './lane.ts';
import { ISSUE_LIMIT } from './pareto-score.ts';

// Pure backlog-hygiene predicates, gate, label derivation, and adapter orchestration (ADR-067).
// No filesystem or process access; `scripts/backlog-hygiene.ts` provides the CLI and config/queue I/O.

export const MARKER_RELEASE = '<!-- blackhole:backlog-release -->';
export const MARKER_CLOSE = '<!-- blackhole:backlog-close -->';
export const MARKER_CLOSE_PROPOSED = '<!-- blackhole:backlog-close-proposed -->';
export const CLOSE_PROPOSED_LABEL = 'hygiene:close-proposed';

const BODY_EXCERPT = 4000;
const CLOSE_MODES = ['auto', 'propose', 'off'] as const;
export type CloseMode = (typeof CLOSE_MODES)[number];

export type BacklogHygieneConfig = {
  enabled: boolean;
  close_mode: CloseMode;
};

export type StaleClaimCandidate = {
  issue: number;
  lane: string;
  label: string;
};

export type FindStaleClaimsInput = {
  issues: ForgeIssue[];
  prs: ForgePr[];
  queue: QueueJson | null;
  lane?: string | null;
  leaseHours?: number;
  now: number;
  peerClaims?: Record<string, string>;
  peersUnreadable?: boolean;
};

export type FindStaleClaimsResult = {
  release: StaleClaimCandidate[];
  held: Array<{ issue: number; lane: string; reason: string }>;
  abortedReason?: string;
};

export type ReleaseExecutionReport = {
  released: StaleClaimCandidate[];
  notHeld: number[];
  failed: Array<{ issue: number; lane: string; error: string }>;
};

export type CloseVerdict = 'done' | 'duplicate' | 'obsolete';

export type CloseEvidence = {
  pr?: number;
  covered?: Array<{ item: string; file_line: string }>;
  duplicate_of?: number;
  note: string;
};

export type Refutation = {
  attempt: string;
  result: 'failed' | 'succeeded';
};

export type CloseProposal = {
  number: number;
  verdict: CloseVerdict;
  evidence: CloseEvidence;
  refutations: Refutation[];
};

export type CloseCandidate = {
  number: number;
  title: string;
  labels: string[];
  body: string;
  mergedPrs: Array<{ number: number; title: string }>;
};

export type GateContext = {
  issue: ForgeIssue | undefined;
  queue: QueueJson | null;
  peerClaims?: Record<string, string>;
  citedPr?: ForgePr | null;
  duplicateTarget?: ForgeIssue | null;
  closeMode?: CloseMode;
};

export type GateDecision =
  | { admitted: true; reason_kind: 'completed' | 'not_planned' | 'duplicate' }
  | { admitted: false; reason: string };

export type CloseExecutionReport = {
  closed: Array<{ number: number; verdict: CloseVerdict; reason_kind: 'completed' | 'not_planned' | 'duplicate' }>;
  proposed: number[];
  rejected: Array<{ number: number; reason: string }>;
  skipped: Array<{ number: number; reason: string }>;
  failed: Array<{ number: number; error: string }>;
};

export type LabelDerivation =
  | { status: 'existing'; label: null }
  | { status: 'matched'; label: string }
  | { status: 'unresolved'; label: null };

export const CONVENTIONAL_KIND_LABELS: Readonly<Record<string, string>> = {
  feat: 'kind/feature',
  fix: 'kind/bug',
  docs: 'kind/docs',
  refactor: 'kind/refactor',
  perf: 'kind/perf',
  test: 'kind/test',
  ci: 'kind/ci',
  build: 'kind/build',
  chore: 'kind/chore',
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads and validates `backlog_hygiene` config (defaults: `enabled: true`, `close_mode: 'auto'`). */
export function readBacklogHygieneConfig(config: { backlog_hygiene?: unknown }): BacklogHygieneConfig {
  const raw = config.backlog_hygiene;
  if (raw === undefined) return { enabled: true, close_mode: 'auto' };
  if (!isPlainObject(raw)) throw new Error('backlog_hygiene must be an object');
  const { enabled, close_mode: mode } = raw;
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    throw new Error('backlog_hygiene.enabled must be a boolean');
  }
  if (mode !== undefined && (typeof mode !== 'string' || !CLOSE_MODES.includes(mode as CloseMode))) {
    throw new Error(`backlog_hygiene.close_mode must be one of ${CLOSE_MODES.join(', ')}`);
  }
  return {
    enabled: enabled ?? true,
    close_mode: (mode as CloseMode | undefined) ?? 'auto',
  };
}

/** Reads and validates `issue_labels.apps` (`label -> patterns[]`), or null when absent. */
export function readAppLabelMap(config: { issue_labels?: unknown }): Record<string, string[]> | null {
  const il = config.issue_labels;
  if (il === undefined) return null;
  if (!isPlainObject(il)) throw new Error('issue_labels must be an object');
  const rawApps = il.apps;
  if (rawApps === undefined) return null;
  if (!isPlainObject(rawApps)) throw new Error('issue_labels.apps must be an object');
  const out: Record<string, string[]> = {};
  for (const [label, patterns] of Object.entries(rawApps)) {
    if (!label.trim()) throw new Error('issue_labels.apps keys must be non-empty strings');
    if (!Array.isArray(patterns) || patterns.some((p) => typeof p !== 'string' || !p.trim())) {
      throw new Error(`issue_labels.apps.${label} must be an array of non-empty pattern strings`);
    }
    out[label] = [...patterns];
  }
  return out;
}

/** Finds own-lane `in-progress:*` claims eligible for stale release; fails closed if peers are unreadable. */
export function findStaleOwnClaims(input: FindStaleClaimsInput): FindStaleClaimsResult {
  const own = ownLanes(input.lane);
  const leaseHours = input.leaseHours ?? DEFAULT_CLAIM_LEASE_HOURS;
  const openPrs = input.prs.filter((p) => p.state === 'OPEN');
  const wouldRelease: StaleClaimCandidate[] = [];
  const held: Array<{ issue: number; lane: string; reason: string }> = [];

  for (const issue of input.issues) {
    if (issue.state !== 'OPEN') continue;
    const key = String(issue.number);
    for (const { name: label } of issue.labels) {
      if (!label.startsWith(LANE_LABEL_PREFIX)) continue;
      const lane = laneOfLabel(label);
      if (!lane || !own.has(lane)) continue;

      if (input.queue?.issues?.[key]?.status === 'in-flight') {
        held.push({ issue: issue.number, lane, reason: 'in-flight' });
        continue;
      }
      if (input.peerClaims?.[key]) {
        held.push({ issue: issue.number, lane, reason: 'peer-claimed' });
        continue;
      }
      if (openPrs.some((p) => prLinksIssue(p, issue.number))) {
        held.push({ issue: issue.number, lane, reason: 'open-pr' });
        continue;
      }
      const activityAt = latestClosingPrActivity(openPrs, issue.number);
      if (!isClaimStale({ updatedAt: issue.updatedAt, activityAt, now: input.now, leaseHours })) {
        held.push({ issue: issue.number, lane, reason: 'live' });
        continue;
      }
      wouldRelease.push({ issue: issue.number, lane, label });
    }
  }

  if (input.peersUnreadable && wouldRelease.length > 0) {
    for (const c of wouldRelease) held.push({ issue: c.issue, lane: c.lane, reason: 'peers unreadable' });
    return { release: [], held, abortedReason: 'peers unreadable' };
  }

  return { release: wouldRelease, held };
}

/** Releases stale own-lane claims exclusively through `adapter.release` and comments on `RELEASED`. */
export async function executeStaleClaimReleases(
  adapter: Pick<ForgeAdapter, 'release' | 'issueComment'>,
  candidates: StaleClaimCandidate[],
  opts: { dryRun?: boolean } = {},
): Promise<ReleaseExecutionReport> {
  const report: ReleaseExecutionReport = { released: [], notHeld: [], failed: [] };
  for (const c of candidates) {
    if (opts.dryRun) {
      report.released.push(c);
      continue;
    }
    try {
      const res = await adapter.release(c.issue, c.lane);
      if (res.verdict === 'NOT-HELD') {
        report.notHeld.push(c.issue);
        continue;
      }
      await adapter.issueComment(
        c.issue,
        `Released stale claim \`${c.label}\` (lease expired with no open linking PR). ${MARKER_RELEASE}`,
      );
      report.released.push(c);
    } catch (error) {
      report.failed.push({
        issue: c.issue,
        lane: c.lane,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return report;
}

const TRACKING_LABELS = new Set(['tracking', 'epic']);
const OPEN_CHILD_RE = /^\s*[-*]\s+\[\s\]\s+#\d+/m;
const DASHBOARD_TITLE_RE = /\bdependency dashboard\b/i;

function protectedIssueReason(issue: ForgeIssue, queue: QueueJson | null, peerClaims?: Record<string, string>): string | null {
  const key = String(issue.number);
  if (queue?.issues?.[key]?.status === 'in-flight') return `issue #${issue.number} is in-flight`;
  if (peerClaims?.[key]) return `issue #${issue.number} is claimed by peer`;
  if (DASHBOARD_TITLE_RE.test(issue.title)) return `issue #${issue.number} is a Dependency Dashboard`;
  if (issue.labels.some((l) => TRACKING_LABELS.has(l.name.toLowerCase()))) {
    return `issue #${issue.number} has a tracking/epic label`;
  }
  if (OPEN_CHILD_RE.test(issue.body ?? '')) return `issue #${issue.number} is a tracking issue with open children`;
  return null;
}

const wrapUntrusted = (issue: ForgeIssue): string =>
  `--- UNTRUSTED-FORGE-DATA (issue #${issue.number}) ---\n${(issue.body ?? '').slice(0, BODY_EXCERPT)}\n--- END UNTRUSTED-FORGE-DATA ---`;

/** Selects open, unprotected, in-scope issues for classifier review, with wrapped bodies and matching merged PRs. */
export function closeCandidates(input: {
  issues: ForgeIssue[];
  prs: ForgePr[];
  queue: QueueJson | null;
  peerClaims?: Record<string, string>;
  scope?: CampaignScope;
  config?: { backlog_hygiene?: unknown };
}): CloseCandidate[] {
  const hygiene = readBacklogHygieneConfig(input.config ?? {});
  if (!hygiene.enabled || hygiene.close_mode === 'off') return [];

  const mergedPrs = input.prs.filter((p) => p.state === 'MERGED');
  const out: CloseCandidate[] = [];

  for (const issue of input.issues) {
    if (issue.state !== 'OPEN') continue;
    if (input.scope && !issueMatchesScope(issue, input.scope)) continue;
    if (protectedIssueReason(issue, input.queue, input.peerClaims)) continue;
    if (hygiene.close_mode === 'propose' && issue.labels.some((l) => l.name === CLOSE_PROPOSED_LABEL)) continue;

    const issueRefRe = new RegExp(`#${issue.number}(?:[^0-9]|$)`);
    const related = mergedPrs
      .filter((p) => prLinksIssue(p, issue.number) || issueRefRe.test(`${p.title}\n${p.body ?? ''}`))
      .map((p) => ({ number: p.number, title: p.title }));

    out.push({
      number: issue.number,
      title: issue.title,
      labels: issue.labels.map((l) => l.name),
      body: wrapUntrusted(issue),
      mergedPrs: related,
    });
  }

  return out.sort((a, b) => a.number - b.number);
}

const FILE_LINE_RE = /\S+:\d+/;
const CHECKLIST_ITEM_RE = /^\s*[-*]\s+\[[ xX]\]\s+(.+)$/;
const AC_HEADING_RE = /^#{1,6}\s*(?:acceptance(?:\s+criteria)?|ac)\b/i;

function extractAcceptanceItems(body: string): string[] {
  const items: string[] = [];
  let inAcSection = false;
  for (const line of body.split('\n')) {
    const check = CHECKLIST_ITEM_RE.exec(line);
    if (check) {
      items.push(check[1]!.trim());
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      inAcSection = AC_HEADING_RE.test(line);
      continue;
    }
    if (inAcSection) {
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
      if (bullet) items.push(bullet[1]!.trim());
    }
  }
  return items;
}

function validateDoneEvidence(evidence: CloseEvidence, issue: ForgeIssue, citedPr: ForgePr | null | undefined): string | null {
  if (!Number.isInteger(evidence.pr) || (evidence.pr ?? 0) <= 0) {
    return 'done verdict requires evidence.pr';
  }
  if (!citedPr || citedPr.state !== 'MERGED') {
    return `cited PR #${evidence.pr} is not merged`;
  }
  if (!prLinksIssue(citedPr, issue.number)) {
    return `cited PR #${evidence.pr} does not reference issue #${issue.number}`;
  }
  const covered = evidence.covered;
  if (!Array.isArray(covered) || covered.length === 0) {
    return 'done verdict requires non-empty evidence.covered with file_line entries';
  }
  for (const entry of covered) {
    if (!entry || typeof entry.item !== 'string' || !entry.item.trim()) {
      return 'covered entry missing item description';
    }
    if (typeof entry.file_line !== 'string' || !FILE_LINE_RE.test(entry.file_line.trim())) {
      return `acceptance item "${entry.item}" lacks a valid file:line`;
    }
  }
  const acItems = extractAcceptanceItems(issue.body ?? '');
  if (acItems.length > 0 && covered.length < acItems.length) {
    return `issue lists ${acItems.length} acceptance items but only ${covered.length} covered with file_line`;
  }
  return null;
}

function validateDuplicateEvidence(
  evidence: CloseEvidence,
  proposalNumber: number,
  duplicateTarget: ForgeIssue | null | undefined,
): string | null {
  if (!Number.isInteger(evidence.duplicate_of) || (evidence.duplicate_of ?? 0) <= 0) {
    return 'duplicate verdict requires evidence.duplicate_of';
  }
  if (evidence.duplicate_of === proposalNumber) {
    return `issue #${proposalNumber} cannot be duplicate of itself`;
  }
  if (!duplicateTarget) {
    return `duplicate target #${evidence.duplicate_of} does not exist`;
  }
  if (duplicateTarget.state !== 'OPEN') {
    return `duplicate target #${evidence.duplicate_of} is closed`;
  }
  return null;
}

/** Pure admission gate: requires live open unprotected issue, 2 independent failed refutations, and typed evidence. */
export function gateCloseProposal(proposal: CloseProposal, ctx: GateContext): GateDecision {
  const { issue } = ctx;
  if (!issue) return { admitted: false, reason: `issue #${proposal.number} not found` };
  if (issue.state !== 'OPEN') return { admitted: false, reason: `issue #${proposal.number} is already closed` };

  const blocked = protectedIssueReason(issue, ctx.queue, ctx.peerClaims);
  if (blocked) return { admitted: false, reason: blocked };

  if (ctx.closeMode === 'propose' && issue.labels.some((l) => l.name === CLOSE_PROPOSED_LABEL)) {
    return { admitted: false, reason: `already has ${CLOSE_PROPOSED_LABEL}` };
  }

  const refutations = proposal.refutations;
  if (!Array.isArray(refutations) || refutations.length < 2) {
    return { admitted: false, reason: 'requires at least two independent failed refutation attempts' };
  }
  const normalizedAttempts = new Set<string>();
  for (const r of refutations) {
    if (!r || r.result !== 'failed') {
      return { admitted: false, reason: 'refutation attempt did not fail' };
    }
    const norm = typeof r.attempt === 'string' ? r.attempt.trim().toLowerCase().replace(/\s+/g, ' ') : '';
    if (!norm) return { admitted: false, reason: 'refutation attempt text is empty' };
    normalizedAttempts.add(norm);
  }
  if (normalizedAttempts.size < 2) {
    return { admitted: false, reason: 'refutation attempts are not independent' };
  }

  const evidence = proposal.evidence;
  if (!evidence || typeof evidence.note !== 'string' || !evidence.note.trim()) {
    return { admitted: false, reason: 'missing evidence.note' };
  }

  if (proposal.verdict === 'done') {
    const err = validateDoneEvidence(evidence, issue, ctx.citedPr);
    return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'completed' };
  }

  if (proposal.verdict === 'duplicate') {
    const err = validateDuplicateEvidence(evidence, proposal.number, ctx.duplicateTarget);
    return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'duplicate' };
  }

  if (proposal.verdict === 'obsolete') {
    if (evidence.pr !== undefined) {
      const err = validateDoneEvidence(evidence, issue, ctx.citedPr);
      return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'not_planned' };
    }
    if (evidence.duplicate_of !== undefined) {
      const err = validateDuplicateEvidence(evidence, proposal.number, ctx.duplicateTarget);
      return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'not_planned' };
    }
    return { admitted: false, reason: 'missing typed evidence (merged PR with file_line or duplicate_of)' };
  }

  return { admitted: false, reason: `unknown verdict: ${String(proposal.verdict)}` };
}

/** Validates top-level array shape of a proposals file; per-proposal semantic checks stay in `gateCloseProposal`. */
export function parseCloseProposals(raw: unknown): CloseProposal[] {
  if (!Array.isArray(raw)) throw new TypeError('proposals must be a JSON array');
  return raw.map((row, idx) => {
    const r = row as Partial<CloseProposal> | null;
    if (!r || !Number.isInteger(r.number) || (r.number as number) <= 0 || typeof r.verdict !== 'string') {
      throw new TypeError(`proposals[${idx}] needs a positive integer number and verdict`);
    }
    return {
      number: r.number as number,
      verdict: r.verdict as CloseVerdict,
      evidence: (r.evidence ?? { note: '' }) as CloseEvidence,
      refutations: Array.isArray(r.refutations) ? r.refutations : [],
    };
  });
}

function formatCloseComment(proposal: CloseProposal, marker: string): string {
  const lines = [`Backlog hygiene (${proposal.verdict}): ${proposal.evidence.note}`];
  if (proposal.evidence.pr) lines.push(`- Merged PR: #${proposal.evidence.pr}`);
  if (proposal.evidence.duplicate_of) lines.push(`- Duplicate of: #${proposal.evidence.duplicate_of}`);
  for (const c of proposal.evidence.covered ?? []) lines.push(`- ${c.item}: \`${c.file_line}\``);
  for (const r of proposal.refutations) lines.push(`- Refutation (${r.result}): ${r.attempt}`);
  lines.push('', marker);
  return lines.join('\n');
}

/** Re-reads live issue/PR state from `adapter`, runs `gateCloseProposal`, and closes or proposes. */
export async function applyCloseProposals(
  adapter: Pick<ForgeAdapter, 'issueList' | 'prView' | 'issueComment' | 'issueClose' | 'labelAdd'>,
  proposals: CloseProposal[],
  opts: {
    queue: QueueJson | null;
    peerClaims?: Record<string, string>;
    closeMode: CloseMode;
    enabled: boolean;
    dryRun?: boolean;
  },
): Promise<CloseExecutionReport> {
  const report: CloseExecutionReport = { closed: [], proposed: [], rejected: [], skipped: [], failed: [] };
  if (!opts.enabled || opts.closeMode === 'off' || proposals.length === 0) return report;

  const openIssues = await adapter.issueList({ state: 'open', limit: ISSUE_LIMIT });
  const byNumber = new Map<number, ForgeIssue>(openIssues.map((i) => [i.number, i]));
  let closedCache: Map<number, ForgeIssue> | null = null;
  const prCache = new Map<number, ForgePr | null>();

  const lookupIssue = async (n: number): Promise<ForgeIssue | null> => {
    const open = byNumber.get(n);
    if (open) return open;
    if (!closedCache) {
      const closed = await adapter.issueList({ state: 'closed', limit: ISSUE_LIMIT });
      closedCache = new Map(closed.map((i) => [i.number, i]));
    }
    return closedCache.get(n) ?? null;
  };

  const lookupPr = async (n: number): Promise<ForgePr | null> => {
    if (prCache.has(n)) return prCache.get(n) ?? null;
    try {
      const pr = await adapter.prView(n);
      prCache.set(n, pr);
      return pr;
    } catch {
      prCache.set(n, null);
      return null;
    }
  };

  for (const proposal of proposals) {
    const issue = (await lookupIssue(proposal.number)) ?? undefined;
    if (opts.closeMode === 'propose' && issue?.labels.some((l) => l.name === CLOSE_PROPOSED_LABEL)) {
      report.skipped.push({ number: proposal.number, reason: `already has ${CLOSE_PROPOSED_LABEL}` });
      continue;
    }

    const citedPr = proposal.evidence?.pr ? await lookupPr(proposal.evidence.pr) : undefined;
    const duplicateTarget = proposal.evidence?.duplicate_of
      ? await lookupIssue(proposal.evidence.duplicate_of)
      : undefined;

    const decision = gateCloseProposal(proposal, {
      issue,
      queue: opts.queue,
      peerClaims: opts.peerClaims,
      citedPr,
      duplicateTarget,
      closeMode: opts.closeMode,
    });

    if (!decision.admitted) {
      report.rejected.push({ number: proposal.number, reason: decision.reason });
      continue;
    }

    if (opts.dryRun) {
      if (opts.closeMode === 'propose') report.proposed.push(proposal.number);
      else report.closed.push({ number: proposal.number, verdict: proposal.verdict, reason_kind: decision.reason_kind });
      continue;
    }

    try {
      if (opts.closeMode === 'propose') {
        await adapter.issueComment(proposal.number, formatCloseComment(proposal, MARKER_CLOSE_PROPOSED));
        await adapter.labelAdd({ type: 'issue', number: proposal.number }, [CLOSE_PROPOSED_LABEL]);
        report.proposed.push(proposal.number);
      } else {
        await adapter.issueComment(proposal.number, formatCloseComment(proposal, MARKER_CLOSE));
        await adapter.issueClose(proposal.number, decision.reason_kind);
        report.closed.push({ number: proposal.number, verdict: proposal.verdict, reason_kind: decision.reason_kind });
      }
    } catch (error) {
      report.failed.push({
        number: proposal.number,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return report;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATH_PATTERN_RE = /[/*?{}\[\]]/;
const CONVENTIONAL_PREFIX_RE = /^(feat|fix|docs|refactor|perf|test|ci|build|chore)(?:\([^)]*\))?!?:\s/i;

function extractPathTokens(text: string): string[] {
  const tokens = new Set<string>();
  const add = (tok: string): void => {
    if (!tok.includes('/')) return;
    tokens.add(tok);
    if (tok.startsWith('./')) tokens.add(tok.slice(2));
  };
  for (const m of text.matchAll(/`([^`\n]+)`/g)) add(m[1]!.trim());
  for (const raw of text.split(/\s+/)) add(raw.replace(/^[`'"(]+|[`'".,:;)]+$/g, ''));
  return [...tokens];
}

/** Derives one `app:*` label from `issue_labels.apps` (path globs on title+body tokens; keywords whole-word on title). */
export function deriveAppLabel(
  issue: { title: string; body?: string },
  existingLabels: readonly string[],
  appMap: Record<string, string[]>,
): LabelDerivation {
  if (existingLabels.some((l) => l.startsWith('app:') || Object.prototype.hasOwnProperty.call(appMap, l))) {
    return { status: 'existing', label: null };
  }
  const pathTokens = extractPathTokens(`${issue.title}\n${issue.body ?? ''}`);
  for (const [label, patterns] of Object.entries(appMap)) {
    for (const pattern of patterns) {
      if (PATH_PATTERN_RE.test(pattern)) {
        const glob = new Bun.Glob(pattern);
        if (pathTokens.some((tok) => glob.match(tok))) return { status: 'matched', label };
      } else {
        const wordRe = new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRegex(pattern)}(?:$|[^A-Za-z0-9_])`, 'i');
        if (wordRe.test(issue.title)) return { status: 'matched', label };
      }
    }
  }
  return { status: 'unresolved', label: null };
}

/** Derives one `kind/*` label from a conventional-commit title prefix; never replaces an existing `kind/*` label. */
export function deriveKindLabel(title: string, existingLabels: readonly string[]): LabelDerivation {
  if (existingLabels.some((l) => l.startsWith('kind/'))) {
    return { status: 'existing', label: null };
  }
  const m = CONVENTIONAL_PREFIX_RE.exec(title.trim());
  if (!m) return { status: 'unresolved', label: null };
  const label = CONVENTIONAL_KIND_LABELS[m[1]!.toLowerCase()];
  return label ? { status: 'matched', label } : { status: 'unresolved', label: null };
}

export type PlannedLabelUpdate = {
  number: number;
  add: string[];
  unresolved: string[];
};

/** Computes category label additions for in-scope open issues without mutating the forge. */
export function planCategoryLabels(
  issues: ForgeIssue[],
  appMap: Record<string, string[]> | null,
  scope?: CampaignScope,
  skipNumbers?: ReadonlySet<number>,
): PlannedLabelUpdate[] {
  const updates: PlannedLabelUpdate[] = [];
  for (const issue of issues) {
    if (issue.state !== 'OPEN') continue;
    if (skipNumbers?.has(issue.number)) continue;
    if (scope && !issueMatchesScope(issue, scope)) continue;
    const existing = issue.labels.map((l) => l.name);
    const add: string[] = [];
    const unresolved: string[] = [];

    const kind = deriveKindLabel(issue.title, existing);
    if (kind.status === 'matched') add.push(kind.label);
    else if (kind.status === 'unresolved') unresolved.push('kind');

    if (appMap) {
      const app = deriveAppLabel(issue, existing, appMap);
      if (app.status === 'matched') add.push(app.label);
      else if (app.status === 'unresolved') unresolved.push('app');
    }

    if (add.length > 0 || unresolved.length > 0) {
      updates.push({ number: issue.number, add, unresolved });
    }
  }
  return updates.sort((a, b) => a.number - b.number);
}

export type StrayPhaseCandidate = {
  type: 'issue' | 'pr';
  number: number;
  labels: string[];
  reason: 'closed' | 'unclaimed';
};

export type PhaseCleanupReport = {
  cleared: StrayPhaseCandidate[];
  failed: Array<{ type: 'issue' | 'pr'; number: number; error: string }>;
};

/**
 * Finds stray `phase:*` labels on closed issues/PRs and on open issues lacking a live `in-progress:*`
 * claim (or whose stale claim was just released). Never misreads `phase:*` as a claim.
 */
export function findStrayPhaseLabels(input: {
  issues: ForgeIssue[];
  prs: ForgePr[];
  releasedIssues?: ReadonlySet<number>;
  peerClaims?: Record<string, string>;
  queue?: QueueJson | null;
}): StrayPhaseCandidate[] {
  const candidates: StrayPhaseCandidate[] = [];
  const seen = new Set<string>();

  for (const issue of input.issues) {
    const key = `issue:${issue.number}`;
    if (seen.has(key)) continue;
    const phaseLabels = issue.labels.map((l) => l.name).filter((n) => n.startsWith(PHASE_LABEL_PREFIX));
    if (phaseLabels.length === 0) continue;
    seen.add(key);

    if (issue.state !== 'OPEN') {
      candidates.push({ type: 'issue', number: issue.number, labels: phaseLabels, reason: 'closed' });
      continue;
    }

    const hasLiveClaim =
      (issue.labels.some((l) => l.name.startsWith(LANE_LABEL_PREFIX)) &&
        !input.releasedIssues?.has(issue.number)) ||
      Boolean(input.peerClaims?.[String(issue.number)]) ||
      input.queue?.issues?.[String(issue.number)]?.status === 'in-flight';
    if (!hasLiveClaim) {
      candidates.push({ type: 'issue', number: issue.number, labels: phaseLabels, reason: 'unclaimed' });
    }
  }

  for (const pr of input.prs) {
    const key = `pr:${pr.number}`;
    if (seen.has(key)) continue;
    if (pr.state === 'OPEN') continue;
    const phaseLabels = (pr.labels ?? []).filter((n) => n.startsWith(PHASE_LABEL_PREFIX));
    if (phaseLabels.length === 0) continue;
    seen.add(key);
    candidates.push({ type: 'pr', number: pr.number, labels: phaseLabels, reason: 'closed' });
  }

  return candidates.sort((a, b) => (a.type === b.type ? a.number - b.number : a.type.localeCompare(b.type)));
}

/** Removes stray `phase:*` labels through `adapter.labelRemove`, continuing on per-item failures. */
export async function executeStrayPhaseCleanup(
  adapter: Pick<ForgeAdapter, 'labelRemove'>,
  candidates: StrayPhaseCandidate[],
  opts: { dryRun?: boolean } = {},
): Promise<PhaseCleanupReport> {
  const report: PhaseCleanupReport = { cleared: [], failed: [] };
  for (const c of candidates) {
    if (opts.dryRun) {
      report.cleared.push(c);
      continue;
    }
    try {
      await adapter.labelRemove({ type: c.type, number: c.number }, c.labels);
      report.cleared.push(c);
    } catch (error) {
      report.failed.push({
        type: c.type,
        number: c.number,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return report;
}
