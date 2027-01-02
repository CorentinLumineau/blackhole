import { REVIEW_LABEL } from '../campaign-status/pr-signals.ts';
import { closedIssues } from '../campaign-status/merged.ts';
import { DONE_STATUSES, isActiveHoldNote, isSameRepoKey, openIssuesOfPr, prReviewOf, unmetDependencies } from '../campaign-status/queue.ts';
import type { OwnerDecision, QueueIssue, QueueJson } from '../campaign-status/types.ts';
import { holderName, standingOf, type ClaimHolder, type ClaimRecord, type ClaimStore } from '../claim-ref.ts';
import { questionOf } from '../concept-approval.ts';
import type { ForgePr } from '../forge-adapter/types.ts';
import { namedIssues } from '../group-closes.ts';
import type { Loop } from '../improvement-loop/read-loops.ts';
import { mergeQuestion, mergeRefusal } from '../merge-gate/merge-approval.ts';
import { classifyMergeRisk, filesFromNameStatus, filesWithoutPatch, hasNeedsChefLabel, patchesFromUnifiedDiff } from '../merge-gate/merge-risk.ts';
import { writeGovernanceActive, type DocsGovernanceConfig } from '../merge-gate/review-artifact.ts';
import { findAuthorClosedWithoutRecheck } from '../merge-gate/review-independence.ts';
import type { StackMergeMode } from '../merge-modes.ts';
import { mergeNextOrder, trunkFixIssues } from '../merge-next.ts';
import { answeredHolds, withAnsweredHolds } from '../owner-hold.ts';
import { drainStep, isTrunkHeld } from '../pareto-order.ts';
import { batchIssues, issueWaitsOnOwner, prHolds } from '../pr-drain.ts';
import { NON_CLOSING_LINK } from '../pr-state.ts';
import { isClosedFinding, type LedgerFinding } from '../promote-review-artifact.ts';
import { evaluatePreMergeStagedGate, sweepStaged, type SweepInput } from '../staged-promotion-sweep.ts';
import { readReleaseContract } from '../version-bump-model.ts';
import { normalizeSeverity, normalizeStatus, SEVERITIES } from '../worker-json/constants.ts';
import type { Gate, Outcome } from './evaluate.ts';

// The gates of ADR-147 § 3 that read campaign files and git only: 1 to 3 and 10 to 13.

/** The campaign settings the local gates read: those of the drain holds, and the documentation governance of gate 10. */
export type LocalGateConfig = Parameters<typeof prHolds>[3] & { docs_governance?: DocsGovernanceConfig };

/** A reader throws when it cannot read, and never answers "nothing there" instead: only a throw makes its gate wait. */
export type LocalGateInput = {
  /** The pull request as read with `head`, the commit that would land. */
  pr: ForgePr;
  head: string;
  mode: StackMergeMode;
  lane: string | null;
  /** Optional stacked-merge target branch (`--stacked-into`); when it names the parent PR's branch, the stack edge and `depends_on` naming that parent do not block gate 1. */
  stackedInto?: string | null;
  now: number;
  config: LocalGateConfig;
  queue: () => QueueJson;
  decisions: () => OwnerDecision[];
  loops: () => Loop[];
  /** The parsed findings ledger. */
  ledger: () => unknown;
  /** Every open pull request of the repository, with its labels. */
  open: () => ForgePr[] | Promise<ForgePr[]>;
  /** `git diff --name-status` and `git diff` of `origin/<target_branch>...<head>`, also when the base is another branch (`merge-risk.md`). */
  diff: () => { nameStatus: string; patches: string };
  /** Why a review of `reviewed` does not carry to `head`, or null when it does (`promotionGap`). */
  headGap: (reviewed: string, head: string) => string | null;
  /** The staged files of one issue, their targets read at `head`. */
  staged: (issue: number) => SweepInput;
  /** Null when the repository has no place for claims. */
  claims: () => Pick<ClaimStore, 'read'> | null;
  me: ClaimHolder;
};

const PASS: Outcome = { answer: 'pass' };
const issueList = (issues: number[]): string => issues.map((n) => `#${n}`).join(', ');

const isUnfinished = (issue: QueueIssue | undefined): issue is QueueIssue => issue !== undefined && !DONE_STATUSES.includes(issue.status ?? '');

/**
 * When `--stacked-into` names the open parent PR's branch (which must also be this PR's base),
 * drops the stack edge (`stacked_on` / `stacked_on_pr`) and any `depends_on` naming that parent
 * on this PR's landed issues so gate 1 allows a stacked merge into the parent. Owner holds and
 * explicit `merge_after` edges stay intact.
 */
const withoutStackedParentOrder = (
  issues: Record<string, QueueIssue>,
  open: ForgePr[],
  pr: ForgePr,
  landed: number[],
  stackedInto: string | null | undefined,
): { issues: Record<string, QueueIssue>; parentIssues: Set<number> } => {
  if (!stackedInto || stackedInto !== pr.baseRefName) return { issues, parentIssues: new Set() };
  const parentPr = open.find((row) => row.number !== pr.number && !row.headRepoIsFork && row.headRefName === stackedInto);
  if (!parentPr) return { issues, parentIssues: new Set() };
  const parentIssues = new Set(openIssuesOfPr(issues, parentPr.number));
  const landedSet = new Set(landed);
  const next: Record<string, QueueIssue> = {};
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key) || !landedSet.has(Number(key))) {
      next[key] = issue;
      continue;
    }
    const dropStackedOn = issue.stacked_on != null && parentIssues.has(issue.stacked_on);
    const dropStackedPr = issue.stacked_on_pr === parentPr.number;
    const depends = issue.depends_on?.filter((dep) => !parentIssues.has(dep));
    next[key] = {
      ...issue,
      ...(dropStackedOn ? { stacked_on: null } : {}),
      ...(dropStackedPr ? { stacked_on_pr: null } : {}),
      ...(issue.depends_on !== undefined ? { depends_on: depends } : {}),
    };
  }
  return { issues: next, parentIssues };
};

type Members = {
  issues: Record<string, QueueIssue>;
  /** The open issues linked to this pull request. */
  members: number[];
  /** The open issues whose own pull request was folded into this one. Their review is of that one, so it never counts as the review of this one. */
  folded: number[];
};

const membersOf = (issues: Record<string, QueueIssue>, pr: number): Members => {
  const members = openIssuesOfPr(issues, pr);
  const folded = Object.keys(issues).filter((key) => isSameRepoKey(key) && issues[key]!.folded_into === pr && isUnfinished(issues[key])).map(Number);
  return { issues, members, folded: folded.filter((n) => !members.includes(n)) };
};
const readMembers = ({ queue, pr }: LocalGateInput): Members => membersOf(queue().issues ?? {}, pr.number);
/** Every open issue this pull request lands. */
const landedBy = ({ members, folded }: Members): number[] => [...members, ...folded];

const findingsOf = (ledger: unknown): LedgerFinding[] => {
  const findings = (ledger as { findings?: LedgerFinding[] } | null)?.findings;
  if (!Array.isArray(findings)) throw new Error('the findings ledger has no findings list');
  return findings;
};

/** The unsettled BLOCK rows of a pull request or its issues. A row with no status is open, and one whose severity names no tier may be a BLOCK, so it is an error. */
const blockingRows = (findings: LedgerFinding[], pr: number | null | undefined, issues: number[]): LedgerFinding[] => {
  const isLive = (f: LedgerFinding): boolean => f.status !== 'deferred' && !isClosedFinding(f);
  const live = findings
    .map((f) => ({ ...f, status: normalizeStatus(f.status), severity: normalizeSeverity(f.severity) }))
    .filter((f) => isLive(f) && ((typeof pr === 'number' && f.pr_ref === pr) || issues.includes(f.issue_ref)));
  const untiered = live.find((f) => !(SEVERITIES as readonly string[]).includes(f.severity));
  if (untiered) throw new Error(`finding ${untiered.id} has an unknown severity`);
  return live.filter((f) => f.severity === 'BLOCK');
};

const isRefusal = (verdict: string | null | undefined): boolean => verdict === 'NEEDS_CHANGES' || verdict === 'CRITICAL_ISSUES';

type Risk = { question: string; refusal: string | null } | null;

/** Null for a low-risk change, else the owner's question about it and why no recorded answer lets this head land (null when one does). */
const readRisk = ({ pr, head, config, diff, decisions }: LocalGateInput): Risk => {
  // The classifier takes an unnamed head branch, and one it is not told is in a fork, for the campaign's own.
  if (!pr.headRefName || typeof pr.headRepoIsFork !== 'boolean') throw new Error('the pull request does not say where its head branch is');
  const text = diff();
  const files = filesFromNameStatus(text.nameStatus);
  if (!files.length) throw new Error('the diff is empty');
  const patches = patchesFromUnifiedDiff(text.patches);
  const missing = filesWithoutPatch(files, patches);
  if (missing.length) throw new Error(`the diff is cut or holds no change of ${missing.join(', ')}`);
  const { versionBump, holdPaths } = readReleaseContract(config);
  const verdict = classifyMergeRisk({ files, patches, headRef: pr.headRefName, headIsFork: pr.headRepoIsFork, versionBump: versionBump.model, holdPaths });
  if (verdict.automerge) return null;
  const question = mergeQuestion(pr.number, head, verdict);
  const rows = decisions();
  const id = rows.findLast((row) => row.id !== undefined && questionOf(row) === question)?.id;
  return { question, refusal: id === undefined ? 'the owner has not answered' : mergeRefusal(rows, id, pr.number, question) };
};

const riskGate = (risk: Risk): Outcome => (risk === null || risk.refusal === null ? PASS : { answer: 'hold', code: 'risk', reason: `${risk.refusal}: ${risk.question}` });

const CHEF_NOTE = /^needs-chef\b:?/;
const isChefNote = (part: string): boolean => CHEF_NOTE.test(part) && !isActiveHoldNote(part.replace(CHEF_NOTE, ''));

/** The note without the `needs-chef` hold; a part that also asks something else stays. */
const withoutChefNote = (notes: string): string | null => notes.split('; ').filter((part) => !isChefNote(part)).join('; ') || null;

/** The queue and the open rows without the `needs-chef` hold of this pull request, which the owner's yes for this head answers. */
const withoutChefHold = (queue: QueueJson, open: ForgePr[], pr: number): { queue: QueueJson; open: ForgePr[] } => ({
  queue: {
    ...queue,
    issues: Object.fromEntries(Object.entries(queue.issues ?? {}).map(([key, issue]) => [key, issue.pr === pr && issue.notes ? { ...issue, notes: withoutChefNote(issue.notes) } : issue])),
  },
  open: open.map((row) => (row.number === pr ? { ...row, labels: row.labels?.filter((label) => !hasNeedsChefLabel([label])) } : row)),
});

/**
 * The issues of the batch the campaign has not approved. An external verdict only refuses here: it is no review of the campaign (`review-core.md`).
 * `prHolds` reads it as an approval, and leaves out the wait of a pull request that has another step before its merge.
 */
const unapprovedInBatch = (issues: Record<string, QueueIssue>, { config, ledger }: LocalGateInput): string[] => {
  const findings = findingsOf(ledger());
  const isApproved = ([key, issue]: [string, QueueIssue]): boolean => {
    // The pull request number and the ledger rows of an issue of another repository are not of this one.
    const members = isSameRepoKey(key) ? (typeof issue.pr === 'number' ? openIssuesOfPr(issues, issue.pr) : [Number(key)]) : [];
    const entries = members.length ? members.map((n) => issues[String(n)]!) : [issue];
    return prReviewOf(entries).last_review?.status === 'approved' && !entries.some((e) => isRefusal(e.pr_facts?.verdict)) && !blockingRows(findings, members.length ? issue.pr : null, members).length;
  };
  return batchIssues(issues, config).filter((item) => !isApproved(item)).map(([key]) => (isSameRepoKey(key) ? `#${key}` : key));
};

/** An order that names its issues as anything but numbers would be read as no order at all, so it is an error. */
const assertOrder = (issues: Record<string, QueueIssue>, landed: number[]): void => {
  for (const n of landed) {
    for (const list of [issues[String(n)]!.merge_after, issues[String(n)]!.depends_on]) {
      if (list != null && !(Array.isArray(list) && list.every((v) => Number.isInteger(v)))) throw new Error(`the merge order of #${n} is not a list of issue numbers`);
    }
  }
};

/** The waits `drainStep` puts ahead of a merge that neither `prHolds` nor the merge order knows. */
const stepWait = (all: Members): Outcome | null => {
  const landed = landedBy(all);
  for (const n of landed) {
    const issue = all.issues[String(n)]!;
    // A folded issue with `pr: null` still carries its foreign and trunk-fix waits into this pull request; `drainStep` needs a number to read them.
    const forStep = typeof issue.pr === 'number' ? issue : { ...issue, pr: 0 };
    const step = drainStep(forStep);
    // A trunk fix that this pull request brings would make it wait for itself.
    const heldBy = step?.kind === 'held' && step.reason === 'foreign' ? step.reason : isTrunkHeld(forStep, landed) ? 'trunk-fix' : null;
    if (heldBy) return { answer: 'wait', code: heldBy, reason: `#${n} is held: ${issue.notes}` };
    // A folded issue's route and adoption are of its own pull request, not of this one.
    if (step?.kind !== 'worker' || !all.members.includes(n)) continue;
    if (step.step === 'router') return { answer: 'wait', code: 'unrouted', reason: `#${n} has no route yet` };
    if (issue.adopted && issue.adopted.pr === issue.pr && issue.adopted.stage !== 'done') return { answer: 'wait', code: 'adopting', reason: `the adoption of #${n} is not finished` };
  }
  return null;
};

const holdGate = async (input: LocalGateInput, isApproved: () => boolean): Promise<Outcome> => {
  const { pr, mode, lane } = input;
  const rows = await input.open();
  // `prHolds` reads a missing row, and one without its labels, as one with no hold.
  if (!rows.find((row) => row.number === pr.number)?.labels) throw new Error('the open pull requests do not list this one with its labels');
  const read = { queue: input.queue(), open: rows };
  const { queue, open } = isApproved() ? withoutChefHold(read.queue, read.open, pr.number) : read;
  const issues = queue.issues ?? {};

  const decisions = input.decisions();
  const loops = input.loops();

  // The batch wait is no owner hold, so it is judged apart, below.
  const { held, running } = prHolds(queue, decisions, open, { ...input.config, merge_mode: 'immediate' }, { loops, lane });
  if (held.has(pr.number)) return { answer: 'hold', code: 'held', reason: 'waits for the owner, or merges after something that does' };
  if (running.has(pr.number)) return { answer: 'wait', code: 'running', reason: 'a worker is on it' };

  // A hold or an order set on a folded issue moved with it to this pull request (`queue-dag.md`).
  const all = membersOf(issues, pr.number);
  const answered = all.folded.length ? (withAnsweredHolds(queue, decisions, loops).issues ?? {}) : issues;
  const answeredHold = answeredHolds(decisions);
  const heldFolds = all.folded.filter((n) => {
    const issue = answered[String(n)]!;
    const refs = typeof issue.pr === 'number' ? [n, issue.pr] : [n];
    return (typeof issue.pr === 'number' && held.has(issue.pr)) || answeredHold(...refs) !== undefined || issueWaitsOnOwner(issue, answered);
  });
  if (heldFolds.length) return { answer: 'hold', code: 'held', reason: `${issueList(heldFolds)}, folded into this pull request, waits for the owner` };
  assertOrder(issues, landedBy(all));
  const { issues: orderIssues } = withoutStackedParentOrder(issues, open, pr, landedBy(all), input.stackedInto);
  const waitsOn = (issue: QueueIssue): number[] => [...(issue.merge_after ?? []).filter((n) => !issues[String(n)] || isUnfinished(issues[String(n)])), ...unmetDependencies(issue, orderIssues)];
  const before = [...new Set(all.folded.flatMap((n) => waitsOn(orderIssues[String(n)]!)))].filter((n) => !landedBy(all).includes(n));
  if (before.length) return { answer: 'wait', code: 'order', reason: `an issue folded into this pull request merges after ${issueList(before)}` };

  const { items, cycles } = mergeNextOrder(orderIssues, trunkFixIssues(orderIssues));
  const cycle = cycles.find((lead) => lead.some((n) => issues[String(n)]?.pr === pr.number));
  if (cycle) return { answer: 'wait', code: 'cycle', reason: `${issueList(cycle)} wait on each other` };
  const item = items.find((i) => i.pr === pr.number);
  if (!item) return { answer: 'wait', code: 'not-queued', reason: 'no open queue entry names this pull request' };
  if (!item.blocker.startsWith('none')) return { answer: 'wait', code: 'order', reason: item.blocker };
  const waiting = stepWait(all);
  if (waiting) return waiting;

  const unapproved = mode === 'gated-batch' ? unapprovedInBatch(issues, input) : [];
  return unapproved.length ? { answer: 'wait', code: 'batch', reason: `the batch waits for the review of ${unapproved.join(', ')}` } : PASS;
};

const reviewGate = (input: LocalGateInput): Outcome => {
  const { pr, head } = input;
  const all = readMembers(input);
  const { issues, members, folded } = all;
  const findings = findingsOf(input.ledger());
  const { last_review: review } = prReviewOf(members.map((n) => issues[String(n)]!));

  const landed = landedBy(all);
  if (review?.status === 'rethink') return { answer: 'hold', code: 'rethink', reason: 'the review asks to rethink the change' };
  if (review?.status === 'changes_requested') return { answer: 'delegate', code: 'changes-requested', reason: 'the review requests changes' };
  const blocking = blockingRows(findings, pr.number, landed);
  if (blocking.length) return { answer: 'delegate', code: 'open-block', reason: `open BLOCK findings: ${blocking.map((f) => f.id).join(', ')}` };

  if (review?.status !== 'approved') return { answer: 'wait', code: 'no-review', reason: 'no recorded review' };
  const unreviewed = folded.filter((n) => issues[String(n)]!.last_review?.status !== 'approved');
  if (unreviewed.length) return { answer: 'wait', code: 'no-review', reason: `folded into this pull request with no approval: ${issueList(unreviewed)}` };
  const reviewed = review.head_sha;
  if (!reviewed) return { answer: 'wait', code: 'stale-review', reason: 'the review names no head' };
  const gap = reviewed === head ? null : input.headGap(reviewed, head);
  if (gap !== null) return { answer: 'wait', code: 'stale-review', reason: `the review is of another head: ${gap}` };
  const unchecked = findAuthorClosedWithoutRecheck(findings, pr.number, reviewed, landed);
  return unchecked.length ? { answer: 'wait', code: 'recheck-missing', reason: `closed by the author with no independent recheck: ${unchecked.map((f) => f.id).join(', ')}` } : PASS;
};

const externalReviewGate = (input: LocalGateInput): Outcome => {
  const { pr, head } = input;
  if (!pr.labels) throw new Error('the labels of the pull request were not read');
  const { issues, members } = readMembers(input);
  // `verdict_read` is absent where the forge cannot date a label: the recorded verdict then counts for any head.
  const isOnHead = (facts: QueueIssue['pr_facts']): boolean => isRefusal(facts?.verdict) && (facts?.verdict_read === undefined || facts.verdict_read.head === head);
  if (members.some((n) => isOnHead(issues[String(n)]!.pr_facts))) return { answer: 'delegate', code: 'external-refusal', reason: 'the external review requests changes' };
  const label = pr.labels.find((l) => l.startsWith(REVIEW_LABEL) && isRefusal(l.slice(REVIEW_LABEL.length)));
  return label ? { answer: 'wait', code: 'external-undated', reason: `${label} is not dated for this head` } : PASS;
};

const stagedGate = (input: LocalGateInput): Outcome => {
  if (!writeGovernanceActive(input.config.docs_governance)) return PASS;
  const { ok, messages } = evaluatePreMergeStagedGate(landedBy(readMembers(input)).flatMap((n) => sweepStaged(input.staged(n))));
  return ok ? PASS : { answer: 'delegate', code: 'uncarried', reason: messages.join('; ') };
};

const linkGate = (input: LocalGateInput): Outcome => {
  const { body } = input.pr;
  const all = readMembers(input);
  const landed = landedBy(all);
  const linked = [...namedIssues(body), ...[...body.matchAll(NON_CLOSING_LINK)].map((m) => Number(m[1]))];
  const unlinked = landed.filter((n) => !linked.includes(n));
  if (unlinked.length) return { answer: 'delegate', code: 'unlinked', reason: `the pull request body does not link ${issueList(unlinked)}` };
  // No other gate judges an issue that the merge would close but the queue does not link to this pull request.
  const unjudged = closedIssues(body).filter((n) => !landed.includes(n) && isUnfinished(all.issues[String(n)]));
  return unjudged.length ? { answer: 'wait', code: 'unlinked-entry', reason: `the body closes ${issueList(unjudged)}, which the queue does not link to this pull request: run the forge sync first` } : PASS;
};

const claimGate = (input: LocalGateInput): Outcome => {
  const store = input.claims();
  if (!store) return PASS;
  const members = landedBy(readMembers(input));
  const tips = store.read(members);
  const standing = (wanted: 'held' | 'expired'): string[] =>
    members.flatMap((n) => {
      const record: ClaimRecord | null = tips.get(n)?.record ?? null;
      return record && standingOf(record, input.me, input.now) === wanted ? [`#${n} by ${holderName(record)}`] : [];
    });
  const held = standing('held');
  if (held.length) return { answer: 'refuse', code: 'claim-held', reason: `claimed: ${held.join(', ')}` };
  const expired = standing('expired');
  return expired.length ? { answer: 'wait', code: 'claim-expired', reason: `the claim is past its lease: ${expired.join(', ')}` } : PASS;
};

/** The gates in ADR order. `leave-open` has no `hold`: there a person decides when to merge. */
export function localGates(input: LocalGateInput): Gate[] {
  let known: { risk: Risk } | undefined;
  const risk = (): Risk => (known ??= { risk: readRisk(input) }).risk;
  // An approval that cannot be read lifts nothing; gate 13 reports the failed read.
  const isApproved = (): boolean => {
    try {
      return risk()?.refusal === null;
    } catch {
      return false;
    }
  };
  return [
    ...(input.mode === 'leave-open' ? [] : [{ name: 'hold' as const, run: () => holdGate(input, isApproved) }]),
    { name: 'review', run: () => reviewGate(input) },
    { name: 'external-review', run: () => externalReviewGate(input) },
    { name: 'staged', run: () => stagedGate(input) },
    { name: 'link', run: () => linkGate(input) },
    { name: 'claim', run: () => claimGate(input) },
    { name: 'risk', run: () => riskGate(risk()) },
  ];
}
