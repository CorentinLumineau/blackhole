import { ownerGateConfig } from '../campaign-status/owner-gate.ts';
import { DONE_STATUSES, isSameRepoKey, openIssuesOfPr } from '../campaign-status/queue.ts';
import type { QueueJson } from '../campaign-status/types.ts';
import type { ForgeCheck, ForgePr, ForgeType, RepoMergeSettings } from '../forge-adapter/types.ts';
import type { PrRowFetcher } from '../forge-adapter/pr-landing.ts';
import { ciVerdict } from '../merge-gate/ci-verdict.ts';
import { assertPreMergeBase } from '../merge-gate/merge-base.ts';
import {
  cancelledClearsOnLaterSkipFromConfig,
  ignoredChecksFromConfig,
  ignoredPathsFromConfig,
  requiredChecksFromConfig,
  targetHealthPolicyFromConfig,
  targetRequiredChecksFromConfig,
} from '../merge-gate/merge-ready-config.ts';
import { evaluateTargetHealth, targetHealthBlock, type TargetHealthReader } from '../merge-gate/merge-train-target.ts';
import type { PrReadiness } from '../merge-gate/pr-readiness.ts';
import type { StackMergeMode } from '../merge-modes.ts';
import type { StackApiStatus } from '../native-stack.ts';
import { prBaseRevs, PR_REF_PREFIX, type GitResult, type OpenPrSnapshot, type SnapshotPr } from '../open-pr-snapshot.ts';
import { olderOnly } from '../stack-lifecycle.ts';
import { pickParent, verifiedPrMergeTree } from '../stack-overlap.ts';
import { deriveParentTips, findStackedChildren, planRepair, resolveIssueBranch, type StackedChild } from '../stack-repair/plan.ts';
import { evaluateGuard } from '../../native-stack.ts';
import type { Gate, Outcome } from './evaluate.ts';

// The gates of ADR-147 § 3 that read the forge and git: 4 to 9 (stack, mergeable, children, base, ci, target).

/** Campaign configuration fields read by forge gates 4 to 9. */
export type ForgeGateConfig = Record<string, unknown>;

/** Inputs required to evaluate forge gates 4 to 9 (`stack`, `mergeable`, `children`, `base`, `ci`, `target`). */
export type ForgeGateInput = {
  pr: ForgePr;
  head: string;
  mode: StackMergeMode;
  targetBranch: string;
  stackedInto?: string | null;
  repo: string;
  forge: ForgeType;
  repoRoot: string;
  /** Path to `queue.json`, passed as `--queue` in a restack `command` when gate 4 delegates. */
  queuePath: string;
  buildOutput: boolean;
  stackApi: StackApiStatus;
  config: ForgeGateConfig;
  queue: () => QueueJson;
  /** Shared open-PR snapshot built once per land run (gates 4 and 7). */
  snapshot: () => OpenPrSnapshot | Promise<OpenPrSnapshot>;
  git: (args: string[]) => GitResult;
  /** Optional custom PR row fetcher for `deriveParentTips` (avoids spawning `gh` in tests). */
  fetchPrRow?: PrRowFetcher;
  /** Repository merge settings, read only when open stacked children exist; null when unreadable. */
  mergeSettings: () => RepoMergeSettings | null;
  /** Checks on `head` (`adapter.prChecks(pr.number)`, filtered for cancelled duplicates on GitHub). */
  readChecks: () => ForgeCheck[] | Promise<ForgeCheck[]>;
  /** Re-read the PR head SHA after checks to detect pushes during evaluation (`adapter.prView(n).headRefOid`). */
  recheckPrHead: () => (string | undefined) | Promise<string | undefined>;
  /** Optional GitHub readiness reader, used when `decisions.owner_gate.gate_workflow` is set; absent/null on unsupported forges. */
  readiness?: (() => PrReadiness | Promise<PrReadiness>) | null;
  /** Optional GitHub target-branch health reader for gate 9 (`gated-batch` only); absent/null on unsupported forges. */
  targetHealthReader?: TargetHealthReader | null;
};

const PASS: Outcome = { answer: 'pass' };

/** POSIX single-quote escaping for shell command arguments emitted by gate 4. */
const shellQuote = (value: string): string => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`);

const stackGate = async (input: ForgeGateInput): Promise<Outcome> => {
  const snapshot = await input.snapshot();
  if (snapshot.status !== 'ok') return { answer: 'wait', code: 'unreadable', reason: snapshot.reason };
  const me = snapshot.prs.find((p) => p.number === input.pr.number);
  if (!me) return { answer: 'wait', code: 'unreadable', reason: `PR #${input.pr.number} is not in the open-PR snapshot` };
  if (me.headSha !== input.head) {
    return { answer: 'wait', code: 'head-moved', reason: `head moved from ${input.head} to ${me.headSha}` };
  }
  const baseRevsOf = prBaseRevs(snapshot);
  const res = pickParent(input.pr.number, olderOnly(input.pr.number, snapshot), {
    conflicts: (a: SnapshotPr, b: SnapshotPr) => verifiedPrMergeTree(input.git, PR_REF_PREFIX, a, b, baseRevsOf, input.buildOutput),
    buildOutput: input.buildOutput,
  });
  switch (res.kind) {
    case 'none':
    case 'keep':
      return PASS;
    case 'stack': {
      const members = openIssuesOfPr(input.queue().issues ?? {}, input.pr.number);
      const command =
        members[0] !== undefined
          ? `bun run scripts/stack-repair.ts restack --apply --child-issue ${members[0]} --parent-branch ${shellQuote(res.parentBranch)} --parent-pr ${res.parent} --repo-slug ${shellQuote(input.repo)} --repo-root ${shellQuote(input.repoRoot)} --forge ${input.forge} --queue ${shellQuote(input.queuePath)}`
          : undefined;
      return {
        answer: 'delegate',
        code: 'restack',
        reason: `overlaps older open PR #${res.parent} (${res.parentBranch})`,
        ...(command === undefined ? {} : { command }),
      };
    }
    case 'unstackable':
      return { answer: 'hold', code: 'unstackable', reason: `unstackable-parent:${res.reason}:#${res.parent}` };
    case 'defer':
      return {
        answer: 'wait',
        code: 'defer',
        reason: res.reason === 'native-stack' ? `native stack parent #${res.parent} is not a supported stack member` : `stack depth cap reached under #${res.parent}`,
      };
    case 'unknown':
      return { answer: 'wait', code: 'unreadable', reason: res.reason };
  }
};

const mergeableGate = (input: ForgeGateInput): Outcome => {
  if (input.pr.mergeable === true) return PASS;
  if (input.pr.mergeable === false) return { answer: 'delegate', code: 'conflict', reason: 'the pull request has merge conflicts' };
  return { answer: 'wait', code: 'mergeable-unknown', reason: 'mergeability is not yet computed' };
};

const childrenGate = (input: ForgeGateInput): Outcome => {
  const issues = input.queue().issues ?? {};
  const members = openIssuesOfPr(issues, input.pr.number);
  const folded = Object.keys(issues)
    .filter((key) => isSameRepoKey(key) && issues[key]!.folded_into === input.pr.number && !DONE_STATUSES.includes(issues[key]!.status ?? ''))
    .map(Number)
    .filter((n) => !members.includes(n));
  const landed = [...members, ...folded];
  const landedSet = new Set(landed);
  const fetchRow: PrRowFetcher =
    input.fetchPrRow ??
    ((_forge, _repo, prNum) =>
      prNum === input.pr.number ? { head: { sha: input.head, ref: input.pr.headRefName } } : null);
  const seen = new Set<number>();
  const children: StackedChild[] = [];
  for (const parentIssue of landed) {
    const found = findStackedChildren(issues, parentIssue).filter((c) => !seen.has(c.issue));
    if (found.length === 0) continue;
    for (const child of deriveParentTips(found, issues, parentIssue, input.forge, input.repo, fetchRow)) {
      seen.add(child.issue);
      children.push(child);
    }
  }
  const directByPr: StackedChild[] = Object.entries(issues)
    .filter(([key, issue]) => {
      if (!isSameRepoKey(key)) return false;
      const issueId = Number(key);
      if (seen.has(issueId) || landedSet.has(issueId)) return false;
      if (DONE_STATUSES.includes(issue.status ?? '')) return false;
      if (issue.stacked_on_pr !== input.pr.number) return false;
      if (issue.stacked_on != null) {
        const parent = issues[String(issue.stacked_on)];
        if (parent && !DONE_STATUSES.includes(parent.status ?? '')) {
          const parentPr = parent.pr ?? parent.folded_into ?? null;
          if (parentPr !== null && parentPr !== input.pr.number) return false;
        }
      }
      return true;
    })
    .map(([key, issue]) => ({
      issue: Number(key),
      pr: issue.pr ?? null,
      branch: resolveIssueBranch({ issueId: Number(key), entry: issue }),
      parentTipSha: issue.parent_tip_sha ?? null,
    }))
    .sort((a, b) => a.issue - b.issue);
  if (directByPr.length > 0) {
    children.push(...deriveParentTips(directByPr, issues, landed[0] ?? 0, input.forge, input.repo, fetchRow));
  }
  if (children.length === 0) return PASS;

  for (const child of children) {
    const planned = planRepair(child, input.targetBranch, input.repo, input.repoRoot, input.forge);
    if (planned.refusal !== null) return { answer: 'wait', code: 'child-tip-missing', reason: planned.refusal };
  }
  const settings = input.mergeSettings();
  if (settings === null) {
    return { answer: 'wait', code: 'merge-settings-unreadable', reason: 'repository merge settings could not be read with open stacked children' };
  }
  return PASS;
};

const baseGate = async (input: ForgeGateInput): Promise<Outcome> => {
  const baseCheck = assertPreMergeBase({
    baseRefName: input.pr.baseRefName ?? '',
    targetBranch: input.targetBranch,
    stackedInto: input.stackedInto,
  });
  if (!baseCheck.ok) return { answer: 'refuse', code: 'wrong-base', reason: baseCheck.reason ?? 'wrong base branch' };

  if (input.stackApi !== 'available') return PASS;
  const snapshot = await input.snapshot();
  const guard = evaluateGuard('merge', input.pr.number, snapshot);
  if (guard.exit === 0) return PASS;
  if (guard.exit === 1) return { answer: 'refuse', code: 'native-stack', reason: guard.message };
  return { answer: 'wait', code: 'unreadable', reason: guard.message };
};

const isRedReadinessReason = (reason: string): boolean =>
  reason.startsWith('checks-failed:') || reason.startsWith('gate-failed:') || reason === 'gate-cancelled';

const ciGate = async (input: ForgeGateInput): Promise<Outcome> => {
  const requiredChecks = requiredChecksFromConfig(input.config);
  const ignoredChecks = ignoredChecksFromConfig(input.config);
  const owner = ownerGateConfig(input.config);
  if (owner !== null && 'invalid' in owner) throw new Error(owner.invalid);
  const hasGateWorkflow = Boolean(owner && (owner.gate_workflow || (owner.gate_workflows?.length ?? 0) > 0));

  const checks = await input.readChecks();
  const verdict = ciVerdict(checks, { requiredChecks, ignoredChecks });

  let readinessOutcome: Outcome | null = null;
  if (hasGateWorkflow) {
    if (!input.readiness) {
      readinessOutcome = { answer: 'wait', code: 'readiness-unsupported', reason: 'gate_workflow readiness is only supported on GitHub' };
    } else {
      const readiness = await input.readiness();
      if (readiness.head_sha && readiness.head_sha !== input.head) {
        return { answer: 'wait', code: 'head-moved', reason: `head moved from ${input.head} to ${readiness.head_sha}` };
      }
      if (readiness.blocking_reasons.length > 0) {
        const red = readiness.blocking_reasons.some(isRedReadinessReason);
        readinessOutcome = {
          answer: red ? 'delegate' : 'wait',
          code: red ? 'ci-red' : 'readiness',
          reason: readiness.blocking_reasons.join('; '),
        };
      }
    }
  }

  const afterHead = await input.recheckPrHead();
  if (!afterHead) return { answer: 'wait', code: 'unreadable', reason: 'PR head SHA could not be re-read after checks' };
  if (afterHead !== input.head) {
    return { answer: 'wait', code: 'head-moved', reason: `head moved during checks from ${input.head} to ${afterHead}` };
  }

  if (verdict.verdict === 'red') {
    return { answer: 'delegate', code: 'ci-red', reason: `checks failed: ${verdict.failing.join(', ')}` };
  }
  if (readinessOutcome && readinessOutcome.answer === 'delegate') return readinessOutcome;
  if (verdict.verdict === 'pending') {
    const detail = verdict.pending.length
      ? `checks pending: ${verdict.pending.join(', ')}`
      : 'no gating check executed on this head';
    return { answer: 'wait', code: 'ci-pending', reason: detail };
  }
  if (readinessOutcome) return readinessOutcome;
  return PASS;
};

const targetGate = (input: ForgeGateInput): Outcome => {
  if (!input.targetHealthReader) {
    return { answer: 'wait', code: 'target-unsupported', reason: `target-branch health reader is not available for forge "${input.forge}"` };
  }
  const { names: required, targetOnly } = targetRequiredChecksFromConfig(input.config);
  const ignored = ignoredChecksFromConfig(input.config);
  const ignoredPaths = ignoredPathsFromConfig(input.config);
  const clearsOnLaterSkip = cancelledClearsOnLaterSkipFromConfig(input.config);
  const policy = targetHealthPolicyFromConfig(input.config);
  const owner = ownerGateConfig(input.config);
  if (owner !== null && 'invalid' in owner) throw new Error(owner.invalid);
  const gateWorkflows = owner ? [...(owner.gate_workflow ? [owner.gate_workflow] : []), ...(owner.gate_workflows ?? [])] : [];

  const health = evaluateTargetHealth(
    {
      repo: input.repo,
      branch: input.targetBranch,
      required,
      targetOnly,
      ignored,
      ignoredPaths,
      gateWorkflows,
      clearsOnLaterSkip,
    },
    input.targetHealthReader,
  );
  const block = targetHealthBlock(input.targetBranch, health, policy);
  return block ? { answer: 'wait', code: `target-${block.state}`, reason: block.reason } : PASS;
};

/** Gates 4 to 9 of ADR-147 § 3. Gate 9 (`target`) is present only in `gated-batch`. */
export function forgeGates(input: ForgeGateInput): Gate[] {
  return [
    { name: 'stack', run: () => stackGate(input) },
    { name: 'mergeable', run: () => mergeableGate(input) },
    { name: 'children', run: () => childrenGate(input) },
    { name: 'base', run: () => baseGate(input) },
    { name: 'ci', run: () => ciGate(input) },
    ...(input.mode === 'gated-batch' ? [{ name: 'target' as const, run: () => targetGate(input) }] : []),
  ];
}
