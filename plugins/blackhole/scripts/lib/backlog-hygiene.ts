import type { CampaignScope } from '../forge-scope.ts';
import { issueMatchesScope } from '../forge-scope.ts';
import { acceptanceItems } from './acceptance-criteria.ts';
import { isOutsidePr, isTextHeld, withAssociations } from './author-trust.ts';
import { DONE_STATUSES } from './campaign-status/queue.ts';
import type { QueueJson } from './campaign-status/types.ts';
import { linkedIssues, prLinksIssue } from './claim-release.ts';
import { errorLine } from './error-line.ts';
import { latestClosingPrActivity } from './forge-adapter/claim.ts';
import { isPhaseLabel, PHASE_LABEL_PREFIX, phaseLabelFor, type LifecyclePhase, type PhaseLabelName } from './forge-adapter/phase.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr } from './forge-adapter/types.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, isClaimStale, LANE_LABEL_PREFIX, laneOfLabel, ownLanes } from './lane.ts';
import { ISSUE_LIMIT } from './pareto-score.ts';

// Pure backlog-hygiene predicates, gate, label derivation, and adapter orchestration (ADR-067).
// No filesystem or process access; `scripts/backlog-hygiene.ts` provides the CLI and config/queue I/O.

export const MARKER_RELEASE = '<!-- blackhole:backlog-release -->';
export const MARKER_CLOSE = '<!-- blackhole:backlog-close -->';

const BODY_EXCERPT = 4000;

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
  trusted?: ReadonlySet<string>;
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
  labels: string[];
  /** Title, body excerpt and merged PR titles, fenced (`fenceForgeData`). */
  text: string;
  mergedPrs: number[];
};

export type GateContext = {
  issue: ForgeIssue | undefined;
  queue: QueueJson | null;
  peerClaims?: Record<string, string>;
  trusted?: ReadonlySet<string>;
  citedPr?: ForgePr | null;
  /** Why the cited PR could not be read; absent when it was. */
  citedPrError?: string;
  duplicateTarget?: ForgeIssue | null;
};

export type GateDecision =
  | { admitted: true; reason_kind: 'completed' | 'not_planned' | 'duplicate' }
  | { admitted: false; reason: string };

export type CloseExecutionReport = {
  closed: Array<{ number: number; verdict: CloseVerdict; reason_kind: 'completed' | 'not_planned' | 'duplicate' }>;
  rejected: Array<{ number: number; reason: string }>;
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

/** Whether an open pull request can keep a claim: not an outside one (`isOutsidePr`). One whose author could not be read still does: a failed read is no reason to take a claim off. */
const mayHoldClaim = (pr: ForgePr, trusted?: ReadonlySet<string>): boolean => pr.associationUnread === true || !isOutsidePr(pr, trusted);

/** Finds own-lane `in-progress:*` claims eligible for stale release; fails closed if peers are unreadable. */
export function findStaleOwnClaims(input: FindStaleClaimsInput): FindStaleClaimsResult {
  const own = ownLanes(input.lane);
  const leaseHours = input.leaseHours ?? DEFAULT_CLAIM_LEASE_HOURS;
  const openPrs = input.prs.filter((p) => p.state === 'OPEN' && mayHoldClaim(p, input.trusted));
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
      const activityAt = latestClosingPrActivity(openPrs, issue.number, input.trusted);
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

/** Whether hygiene leaves the text of the issue alone (`isTextHeld`). */
export const waitsForAcceptance = (issue: ForgeIssue, queue: QueueJson | null, trusted: ReadonlySet<string> = new Set()): boolean =>
  isTextHeld(queue?.issues?.[String(issue.number)], issue, trusted);

/** The issues with the association `waitsForAcceptance` needs, for those without a queue entry. One that cannot be read waits; the sync reports it. */
export async function withNewAuthors(adapter: Pick<ForgeAdapter, 'associationReader'>, issues: ForgeIssue[], queue: QueueJson | null, trusted: ReadonlySet<string> = new Set()): Promise<ForgeIssue[]> {
  const unqueued = issues.filter((i) => i.state === 'OPEN' && !queue?.issues?.[String(i.number)]);
  const read = new Map((await withAssociations(unqueued, adapter.associationReader?.(), trusted, () => {})).map((i) => [i.number, i] as const));
  return issues.map((i) => read.get(i.number) ?? i);
}

/** The open fork pull requests with the association `isOutsidePr` needs, where the forge rows omit it. One that cannot be read stays unknown (`mayHoldClaim`). */
export async function withForkPrAuthors(adapter: Pick<ForgeAdapter, 'associationReader'>, prs: ForgePr[], trusted: ReadonlySet<string> = new Set()): Promise<ForgePr[]> {
  const forks = prs.filter((p) => p.state === 'OPEN' && p.headRepoIsFork === true);
  const read = new Map((await withAssociations(forks, adapter.associationReader?.(), trusted, () => {})).map((p) => [p.number, p] as const));
  return prs.map((p) => read.get(p.number) ?? p);
}

function protectedIssueReason(issue: ForgeIssue, { queue, peerClaims, trusted }: Pick<GateContext, 'queue' | 'peerClaims' | 'trusted'>): string | null {
  const key = String(issue.number);
  if (queue?.issues?.[key]?.status === 'in-flight') return `issue #${issue.number} is in-flight`;
  if (waitsForAcceptance(issue, queue, trusted)) return `issue #${issue.number} waits for the owner to accept it`;
  if (peerClaims?.[key]) return `issue #${issue.number} is claimed by peer`;
  if (DASHBOARD_TITLE_RE.test(issue.title)) return `issue #${issue.number} is a Dependency Dashboard`;
  if (issue.labels.some((l) => TRACKING_LABELS.has(l.name.toLowerCase()))) {
    return `issue #${issue.number} has a tracking/epic label`;
  }
  if (OPEN_CHILD_RE.test(issue.body ?? '')) return `issue #${issue.number} is a tracking issue with open children`;
  return null;
}

/** Forge text for a prompt. `<` is escaped, so the text cannot close the fence it stands in, and so are the two line separators JSON leaves raw, so it stays one line. */
export const fenceForgeData = (data: unknown): string =>
  `<UNTRUSTED-FORGE-DATA>\n${JSON.stringify(data).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n</UNTRUSTED-FORGE-DATA>`;

const ISSUE_MENTION = /#([1-9]\d*)/g;

/** The merged PRs that link or mention each issue, in the order of `prs`. */
function mergedPrsByIssue(prs: ForgePr[]): Map<number, ForgePr[]> {
  const byIssue = new Map<number, ForgePr[]>();
  for (const pr of prs) {
    if (pr.state !== 'MERGED') continue;
    const mentions = [...`${pr.title}\n${pr.body ?? ''}`.matchAll(ISSUE_MENTION)].map((m) => Number(m[1]));
    for (const issue of new Set([...linkedIssues(pr), ...mentions])) {
      const known = byIssue.get(issue);
      if (known) known.push(pr);
      else byIssue.set(issue, [pr]);
    }
  }
  return byIssue;
}

/** Selects open, unprotected, in-scope issues for classifier review, with fenced text and matching merged PRs. */
export function closeCandidates(input: {
  issues: ForgeIssue[];
  prs: ForgePr[];
  queue: QueueJson | null;
  peerClaims?: Record<string, string>;
  trusted?: ReadonlySet<string>;
  scope?: CampaignScope;
}): CloseCandidate[] {
  const mergedPrs = mergedPrsByIssue(input.prs);
  const out: CloseCandidate[] = [];

  for (const issue of input.issues) {
    if (issue.state !== 'OPEN') continue;
    if (input.scope && !issueMatchesScope(issue, input.scope)) continue;
    if (protectedIssueReason(issue, input)) continue;

    const related = (mergedPrs.get(issue.number) ?? []).map((p) => ({ number: p.number, title: p.title }));

    out.push({
      number: issue.number,
      labels: issue.labels.map((l) => l.name),
      text: fenceForgeData({ issue: issue.number, title: issue.title, body: (issue.body ?? '').slice(0, BODY_EXCERPT), merged_prs: related }),
      mergedPrs: related.map((p) => p.number),
    });
  }

  return out.sort((a, b) => a.number - b.number);
}

const FILE_LINE_RE = /\S+:\d+/;
function validateDoneEvidence(evidence: CloseEvidence, issue: ForgeIssue, { citedPr, citedPrError }: Pick<GateContext, 'citedPr' | 'citedPrError'>): string | null {
  if (!Number.isInteger(evidence.pr) || (evidence.pr ?? 0) <= 0) {
    return 'done verdict requires evidence.pr';
  }
  if (citedPrError !== undefined) return `cited PR #${evidence.pr} could not be read: ${citedPrError}`;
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
  const acItems = acceptanceItems(issue.body ?? '');
  if (acItems.length > 0 && covered.length < acItems.length) {
    return `issue lists ${acItems.length} acceptance items but only ${covered.length} covered with file_line`;
  }
  return null;
}

function validateDuplicateEvidence(
  evidence: CloseEvidence,
  proposalNumber: number,
  { duplicateTarget, queue, trusted }: Pick<GateContext, 'duplicateTarget' | 'queue' | 'trusted'>,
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
  if (waitsForAcceptance(duplicateTarget, queue, trusted)) {
    return `duplicate target #${evidence.duplicate_of} waits for the owner to accept it`;
  }
  return null;
}

/** Pure admission gate: requires live open unprotected issue, 2 independent failed refutations, and typed evidence. */
export function gateCloseProposal(proposal: CloseProposal, ctx: GateContext): GateDecision {
  const { issue } = ctx;
  if (!issue) return { admitted: false, reason: `issue #${proposal.number} not found` };
  if (issue.state !== 'OPEN') return { admitted: false, reason: `issue #${proposal.number} is already closed` };

  const blocked = protectedIssueReason(issue, ctx);
  if (blocked) return { admitted: false, reason: blocked };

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
    const err = validateDoneEvidence(evidence, issue, ctx);
    return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'completed' };
  }

  if (proposal.verdict === 'duplicate') {
    const err = validateDuplicateEvidence(evidence, proposal.number, ctx);
    return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'duplicate' };
  }

  if (proposal.verdict === 'obsolete') {
    if (evidence.pr !== undefined) {
      const err = validateDoneEvidence(evidence, issue, ctx);
      return err ? { admitted: false, reason: err } : { admitted: true, reason_kind: 'not_planned' };
    }
    if (evidence.duplicate_of !== undefined) {
      const err = validateDuplicateEvidence(evidence, proposal.number, ctx);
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

/** Re-reads live issue/PR state from `adapter`, runs `gateCloseProposal`, and closes each admitted proposal. */
export async function applyCloseProposals(
  adapter: Pick<ForgeAdapter, 'issueList' | 'prView' | 'issueComment' | 'issueClose' | 'associationReader'>,
  proposals: CloseProposal[],
  opts: {
    queue: QueueJson | null;
    peerClaims?: Record<string, string>;
    trusted?: ReadonlySet<string>;
    dryRun?: boolean;
  },
): Promise<CloseExecutionReport> {
  const report: CloseExecutionReport = { closed: [], rejected: [], failed: [] };
  if (proposals.length === 0) return report;

  const openIssues = await adapter.issueList({ state: 'open', limit: ISSUE_LIMIT });
  const byNumber = new Map<number, ForgeIssue>(openIssues.map((i) => [i.number, i]));
  let closedCache: Map<number, ForgeIssue> | null = null;
  const prCache = new Map<number, Pick<GateContext, 'citedPr' | 'citedPrError'>>();

  const lookupIssue = async (n: number): Promise<ForgeIssue | null> => {
    const open = byNumber.get(n);
    if (open) return (await withNewAuthors(adapter, [open], opts.queue, opts.trusted))[0];
    if (!closedCache) {
      const closed = await adapter.issueList({ state: 'closed', limit: ISSUE_LIMIT });
      closedCache = new Map(closed.map((i) => [i.number, i]));
    }
    return closedCache.get(n) ?? null;
  };

  const lookupPr = async (n: number): Promise<Pick<GateContext, 'citedPr' | 'citedPrError'>> => {
    const known = prCache.get(n);
    if (known) return known;
    const read = await adapter.prView(n).then(
      (citedPr) => ({ citedPr }),
      (error: unknown) => ({ citedPrError: errorLine(error) }),
    );
    prCache.set(n, read);
    return read;
  };

  for (const proposal of proposals) {
    const issue = (await lookupIssue(proposal.number)) ?? undefined;
    const cited = proposal.evidence?.pr ? await lookupPr(proposal.evidence.pr) : {};
    const duplicateTarget = proposal.evidence?.duplicate_of
      ? await lookupIssue(proposal.evidence.duplicate_of)
      : undefined;

    const decision = gateCloseProposal(proposal, {
      issue,
      queue: opts.queue,
      peerClaims: opts.peerClaims,
      trusted: opts.trusted,
      ...cited,
      duplicateTarget,
    });

    if (!decision.admitted) {
      report.rejected.push({ number: proposal.number, reason: decision.reason });
      continue;
    }

    // A later proposal must see this close, or two that name each other as the duplicate would both close.
    const markClosed = (): void => void byNumber.set(proposal.number, { ...(issue as ForgeIssue), state: 'CLOSED' });
    if (opts.dryRun) {
      markClosed();
      report.closed.push({ number: proposal.number, verdict: proposal.verdict, reason_kind: decision.reason_kind });
      continue;
    }

    try {
      await adapter.issueComment(proposal.number, formatCloseComment(proposal, MARKER_CLOSE));
      await adapter.issueClose(proposal.number, decision.reason_kind);
      markClosed();
      report.closed.push({ number: proposal.number, verdict: proposal.verdict, reason_kind: decision.reason_kind });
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

/** Extracts the slash-bearing path tokens from free text (issue titles and bodies), adding the `./`-stripped form of each relative one. */
export function extractPathTokens(text: string): string[] {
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
    const phaseLabels = issue.labels.map((l) => l.name).filter(isPhaseLabel);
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
    const phaseLabels = (pr.labels ?? []).filter(isPhaseLabel);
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

const PARK_LABEL = /^(?:needs-owner|awaiting-decision|blocked\/[a-z0-9][a-z0-9-]{0,39})$/;

/** The park label a queue entry's `park_kind` names, or null when the value is absent or malformed. */
export const parkLabelOf = (value: unknown): string | null =>
  typeof value === 'string' && PARK_LABEL.test(value) ? value : null;

export type StateLabelChange = { issue: number; add: string[]; remove: string[] };

export type PlanStateLabelsInput = {
  /** Open issues, plus the closed ones that still carry a claim label. */
  issues: ForgeIssue[];
  prs: ForgePr[];
  queue: QueueJson | null;
  claimLabels: string[];
  lane?: string | null;
  leaseHours?: number;
  now: number;
  peerClaims?: Record<string, string>;
  peersUnreadable?: boolean;
  trusted?: ReadonlySet<string>;
  /** Row counts at which a list read is taken as truncated; the forge gives no truncation signal. */
  issueLimit?: number;
  prLimit?: number;
  /** Issues already written this run: counted for completeness, never planned (their labels are stale). */
  skip?: ReadonlySet<number>;
};

export type StateLabelPlan = {
  changes: StateLabelChange[];
  held: Array<{ issue: number; reason: string }>;
  abortedReason?: string;
};

export type StateLabelExecutionReport = {
  applied: StateLabelChange[];
  deferred: StateLabelChange[];
  failed: Array<{ issue: number; error: string }>;
};

/**
 * Queue phases that project to a `phase:*` label. `done` and unknown values plan no phase change:
 * no playbook writes `done` on an in-flight entry, and removing a label there could fight `phase:loop`.
 */
const LABELLED_QUEUE_PHASES: ReadonlySet<string> = new Set(['handle', 'plan', 'implement', 'review']);

const STATUS_RANK: Readonly<Record<string, number>> = { 'in-flight': 0, blocked: 1 };

/**
 * Plans the claim, phase and park labels the queue expects on the campaign's own issues. The queue
 * is projected onto three label families only (the configured claim labels, `phase:*`, the entry's
 * own `park_kind`), so a wrong queue entry can never add or strip an unrelated label. A park label
 * is only ever added: the queue cannot tell one the campaign set from one a person set, so removal
 * stays with a person. Plans nothing on a list it cannot prove complete or with unreadable peers,
 * like `findStaleOwnClaims`.
 */
export function planStateLabels(input: PlanStateLabelsInput): StateLabelPlan {
  const allOpenPrs = input.prs.filter((p) => p.state === 'OPEN');
  const openCount = input.issues.filter((i) => i.state === 'OPEN').length;
  if (openCount >= (input.issueLimit ?? ISSUE_LIMIT)) {
    return { changes: [], held: [], abortedReason: 'open issue list incomplete' };
  }
  if (input.prLimit !== undefined && allOpenPrs.length >= input.prLimit) {
    return { changes: [], held: [], abortedReason: 'open pr list incomplete' };
  }
  const openPrs = allOpenPrs.filter((p) => mayHoldClaim(p, input.trusted));

  const leaseHours = input.leaseHours ?? DEFAULT_CLAIM_LEASE_HOURS;
  const own = new Set<string>(ownLanes(input.lane));
  for (const label of input.claimLabels) {
    const lane = laneOfLabel(label);
    if (lane) own.add(lane);
  }

  const ranked: Array<{ rank: number; change: StateLabelChange }> = [];
  const held: StateLabelPlan['held'] = [];

  for (const issue of input.issues) {
    if (input.skip?.has(issue.number)) continue;
    const key = String(issue.number);
    const labels = issue.labels.map((l) => l.name);
    const carried = input.claimLabels.filter((l) => labels.includes(l));
    const entry = issue.state === 'OPEN' ? input.queue?.issues?.[key] : undefined;
    const status = entry?.status;
    const add: string[] = [];
    const remove: string[] = [];
    let holdReason: string | null = null;
    let parkInvalid = false;

    if (issue.state !== 'OPEN') {
      remove.push(...carried);
    } else if (entry) {
      if (status === 'in-flight') {
        add.push(...input.claimLabels.filter((l) => !labels.includes(l)));
        if (typeof entry.phase === 'string' && LABELLED_QUEUE_PHASES.has(entry.phase)) {
          const wanted = phaseLabelFor(entry.phase as LifecyclePhase);
          const phases = labels.filter(isPhaseLabel);
          const inMergeTriage = entry.phase === 'review' && phases.includes('phase:loop');
          if (inMergeTriage) remove.push(...phases.filter((l) => l !== 'phase:loop'));
          else {
            if (!phases.includes(wanted)) add.push(wanted);
            remove.push(...phases.filter((l) => l !== wanted));
          }
        }
      } else if (DONE_STATUSES.includes(status ?? '') && carried.length > 0) {
        if (openPrs.some((p) => prLinksIssue(p, issue.number))) holdReason = 'open-pr';
        else if (
          !isClaimStale({
            updatedAt: issue.updatedAt,
            activityAt: latestClosingPrActivity(openPrs, issue.number, input.trusted),
            now: input.now,
            leaseHours,
          })
        ) {
          holdReason = 'live';
        } else remove.push(...carried);
      }

      const parkKind: unknown = entry.park_kind;
      if (parkKind !== undefined && parkKind !== null) {
        const park = parkLabelOf(parkKind);
        if (!park) parkInvalid = true;
        else if (status === 'blocked' && !labels.includes(park)) add.push(park);
      }
    }

    const pending = add.length > 0 || remove.length > 0;
    if (pending && input.peerClaims?.[key]) holdReason ??= 'peer-claimed';
    else if (pending && labels.some((l) => { const lane = laneOfLabel(l); return lane !== null && !own.has(lane); })) {
      holdReason ??= 'another-lane';
    }
    if (holdReason) {
      held.push({ issue: issue.number, reason: holdReason });
      continue;
    }
    if (parkInvalid) held.push({ issue: issue.number, reason: 'invalid park_kind' });
    if (pending) ranked.push({ rank: STATUS_RANK[String(status)] ?? 2, change: { issue: issue.number, add, remove } });
  }

  ranked.sort((a, b) => a.rank - b.rank || a.change.issue - b.change.issue);
  const changes = ranked.map((r) => r.change);

  if (input.peersUnreadable && changes.length > 0) {
    const changed = new Set(changes.map((c) => c.issue));
    const others = held.filter((h) => !changed.has(h.issue));
    for (const c of changes) others.push({ issue: c.issue, reason: 'peers unreadable' });
    return { changes: [], held: others, abortedReason: 'peers unreadable' };
  }
  return { changes, held };
}

/**
 * Applies a state-label plan, one issue whole or not at all, and stops before the first issue whose
 * forge requests would pass `cap`; the rest is `deferred` to the next run. A phase label goes
 * through `adapter.setPhase`, which owns the exclusive swap, so the phase labels it replaces are not
 * removed a second time here. Requests are counted as the GitHub adapter spends them: a swap is
 * three (read, ensure, add) plus one per label it replaces, an add is one, a remove is one per label.
 */
export async function executeStateLabelPlan(
  adapter: Pick<ForgeAdapter, 'setPhase' | 'labelAdd' | 'labelRemove'>,
  changes: StateLabelChange[],
  opts: { dryRun?: boolean; cap: number },
): Promise<StateLabelExecutionReport> {
  const report: StateLabelExecutionReport = { applied: [], deferred: [], failed: [] };
  let writes = 0;

  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i]!;
    const phase = change.add.find(isPhaseLabel) as PhaseLabelName | undefined;
    const add = change.add.filter((l) => l !== phase);
    const remove = phase ? change.remove.filter((l) => !isPhaseLabel(l)) : change.remove;
    const swapCost = phase ? 3 + (change.remove.length - remove.length) : 0;
    const calls = swapCost + (add.length > 0 ? 1 : 0) + remove.length;
    if (writes + calls > opts.cap) {
      report.deferred.push(...changes.slice(i));
      break;
    }
    writes += calls;
    if (opts.dryRun) {
      report.applied.push(change);
      continue;
    }
    const target = { type: 'issue' as const, number: change.issue };
    try {
      if (phase) {
        const swap = await adapter.setPhase(target, phase.slice(PHASE_LABEL_PREFIX.length) as LifecyclePhase);
        if (swap.verdict === 'PARTIAL') throw new Error('phase label swap incomplete');
      }
      if (add.length > 0) await adapter.labelAdd(target, add);
      if (remove.length > 0) await adapter.labelRemove(target, remove);
      report.applied.push(change);
    } catch (error) {
      report.failed.push({ issue: change.issue, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return report;
}
