import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { awaitsAcceptance } from './author-trust.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import {
  loadManifest,
  resolveDocsGovernanceActive,
  validateEntries,
  type Manifest,
} from './carry-staged-artifacts.ts';
import { conceptApprovalsIn, parseConceptApproval, type ConceptApproval } from './concept-approval.ts';
import { isAdrPath, unquote } from './doc-status-vocabulary.ts';
import { FORGE_CLI_MAX_BUFFER } from './forge-adapter/spawn.ts';
import { readJsonFile } from './fs.ts';
import { checkCampaignPlanBase, resolveTargetBranch } from './plan-base.ts';
import { designFlagText, needsDesign } from './route-flags.ts';
import { NOTE_KINDS, planBody, stagedPlanIsStale } from './stage-document.ts';
import { bareSize } from './unit-size.ts';

// V-AUTO-03 — pure checks that a route's promised documentation artifacts were
// staged (dispatch) and carried (PR). The manifest loader and entry validator are
// `carry-staged-artifacts.ts`'s; this module only compares their output against the route flags.

export type RouteFlags = Record<string, unknown>;

type LedgerShape = { routing_decisions?: Array<{ id?: string; issue_ref?: number; created_at?: string; route?: RouteFlags }> };
type QueueShape = { issues?: Record<string, { route?: RouteFlags } | undefined> };

const idNumber = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;

/**
 * The issue's latest `routing_decisions` route, else the queue entry's `route`, else null. Latest is by
 * `created_at`, then by id: machines number rows on their own, so an older row can hold the higher id.
 * A row without a date is older than any that has one.
 */
export const latestRoute = (ledger: LedgerShape | null, queue: QueueShape | null, issue: number): RouteFlags | null => {
  const rows = (ledger?.routing_decisions ?? []).filter((r) => r.issue_ref === issue && r.route);
  if (rows.length > 0) {
    const at = (row: (typeof rows)[number]): number => Date.parse(row.created_at ?? '') || 0;
    return rows.reduce((a, b) => (at(b) - at(a) || idNumber(b.id) - idNumber(a.id)) > 0 ? b : a).route as RouteFlags;
  }
  return queue?.issues?.[String(issue)]?.route ?? null;
};

const FLAG_TO_ROUTE: Array<[string, string]> = [
  ['needs_design', 'design'],
  ['needs_analysis', 'analyze'],
  ['needs_investigation', 'investigate'],
  ['needs_research', 'research'],
];

/** Manifest routes the issue's route promises: `plan` always, plus one per set `needs_*` flag (`needsDesign` for the design). */
export const promisedRoutes = (route: RouteFlags): string[] => [
  'plan',
  ...FLAG_TO_ROUTE.filter(([flag]) => (flag === 'needs_design' ? needsDesign(route) : route[flag] === true)).map(([, name]) => name),
];

/** Promised routes with no valid manifest entry; a null manifest is every promised route. */
export const dispatchGaps = (promised: string[], manifest: Manifest | null): string[] => {
  const staged = new Set(validateEntries(manifest?.entries ?? []).valid.map((e) => e.route));
  return promised.filter((route) => !staged.has(route));
};

/** True when `--diff-file` holds a unified diff (`diff --git ` or `+++ ` line) instead of one path per line. */
export const looksLikeUnifiedDiff = (lines: string[]): boolean =>
  lines.some((l) => l.startsWith('diff --git ') || l.startsWith('+++ '));

/** Staged `new_file` entries whose target is absent from the PR's changed-files list. */
export const uncarriedEntries = (manifest: Manifest | null, diffFiles: string[]): Manifest['entries'] => {
  const changed = new Set(diffFiles.map((f) => f.trim()).filter(Boolean));
  return validateEntries(manifest?.entries ?? []).valid.filter((e) => e.target_kind === 'new_file' && !changed.has(e.target_path));
};

/** The targets of `uncarriedEntries`. */
export const checkRouteArtifacts = (manifest: Manifest | null, diffFiles: string[]): string[] => uncarriedEntries(manifest, diffFiles).map((e) => e.target_path);

/** The status without its quotes and without a YAML or HTML comment after it. */
const adrStatus = (text: string): string =>
  unquote((parseFrontmatterFields(parseMdFrontmatter(text).frontmatter).status ?? '').replace(/((^|\s+)#|\s*<!--).*$/, '')).toLowerCase();

/**
 * Why the document staged for `entry` has not landed on `ref`, or null when it has, as for a second pull request of the
 * same issue. A missing or empty document on either side has not, and neither has an ADR the base still proposes and the
 * staged copy does not. Any other status may have moved on since the document landed.
 */
export const notLandedReason = (campaignDir: string, ref: string, entry: { staged_path: string; target_path: string }): string | null => {
  const absent = `${ref} does not hold the staged text`;
  const repoRoot = path.dirname(campaignDir);
  const file = path.resolve(repoRoot, entry.staged_path);
  const staged = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  if (!planBody(staged)) return absent;
  const shown = spawnSync('git', ['-C', repoRoot, 'show', `${ref}:${entry.target_path}`], { encoding: 'utf-8', maxBuffer: FORGE_CLI_MAX_BUFFER });
  if (shown.status !== 0 || planBody(shown.stdout) !== planBody(staged)) return absent;
  const decided = adrStatus(staged);
  return isAdrPath(entry.target_path) && adrStatus(shown.stdout) === 'proposed' && decided !== 'proposed'
    ? `${ref} holds the ADR as proposed while the staged copy is ${decided || 'without a status'}`
    : null;
};

/** Counts of staged `new_file` docs and how many `isCarried` reports as present. */
export const collectDocCarry = (
  manifest: Manifest | null,
  isCarried: (targetPath: string) => boolean,
): { staged: number; carried: number } => {
  const files = validateEntries(manifest?.entries ?? []).valid.filter((e) => e.target_kind === 'new_file');
  return { staged: files.length, carried: files.filter((e) => isCarried(e.target_path)).length };
};

const missingEntry = (route: string): string => `route "${route}" has no staged manifest entry`;

export type InvestigatorNotes = {
  research?: boolean;
  investigation?: boolean;
  analysis?: boolean;
};

export type DispatchVerdictInput = {
  route: RouteFlags | null;
  manifest: Manifest | null;
  docsGovernance: boolean;
  investigatorNotes?: InvestigatorNotes;
  approvals?: ConceptApproval[];
  currentBodyHash?: string | null;
  issue?: number;
};

export type DispatchVerdict = {
  ok: boolean;
  reasons: string[];
};

const INVESTIGATOR_FLAG_NOTES: Array<[string, keyof InvestigatorNotes]> = [
  ['needs_research', 'research'],
  ['needs_investigation', 'investigation'],
  ['needs_analysis', 'analysis'],
];

const resolveTargetHash = (route: RouteFlags, currentBodyHash: string | null | undefined): string | null => {
  const routeHash = typeof route.body_hash === 'string' && route.body_hash.trim() !== '' ? route.body_hash : null;
  if (currentBodyHash === undefined) return routeHash;
  if (typeof currentBodyHash !== 'string' || currentBodyHash.trim() === '') return null;
  if (routeHash !== null && routeHash !== currentBodyHash) return null;
  return currentBodyHash;
};

/**
 * Unwaivable, fail-closed dispatch verdict (V-AUTO-03). Route-flag refusals (no route, park
 * flags, concept approval, and investigator notes when docs governance is off) always run;
 * only the staged-manifest comparison is gated by `docsGovernance`.
 */
export const dispatchVerdict = (input: DispatchVerdictInput): DispatchVerdict => {
  const { route, manifest, docsGovernance, investigatorNotes, approvals, currentBodyHash, issue } = input;
  if (route === null) return { ok: false, reasons: ['no route recorded'] };

  const reasons: string[] = [];

  if (route.needs_clarification === true) reasons.push('needs_clarification: park');
  if (route.needs_split === true) reasons.push('needs_split: park');

  const designFlag = designFlagText(route);
  const conceptFlags = [...(needsDesign(route) ? [designFlag] : []), ...(route.needs_brainstorm === true ? ['needs_brainstorm'] : [])];
  if (conceptFlags.length > 0) {
    const targetHash = resolveTargetHash(route, currentBodyHash);
    const approved =
      targetHash !== null &&
      (approvals ?? []).some((raw) => {
        const approval = parseConceptApproval(raw);
        if (!approval) return false;
        if (issue !== undefined && approval.issue !== issue) return false;
        return approval.body_hash === targetHash;
      });
    if (!approved) {
      reasons.push(`${conceptFlags.join('/')}: no owner concept approval for this issue and body hash`);
    }
  }

  if (docsGovernance) {
    for (const promised of dispatchGaps(promisedRoutes(route), manifest)) {
      reasons.push(missingEntry(promised));
    }
  } else {
    for (const [flag, key] of INVESTIGATOR_FLAG_NOTES) {
      if (route[flag] === true && investigatorNotes?.[key] !== true) {
        reasons.push(`${flag}: investigator output missing`);
      }
    }
  }

  return { ok: reasons.length === 0, reasons };
};

const readCampaignJsonIfPresent = (campaignDir: string, name: string): any => {
  const file = path.join(campaignDir, name);
  return fs.existsSync(file) ? readJsonFile(file, file) : null;
};

const hasNonEmptyNote = (campaignDir: string, issue: number, kind: keyof InvestigatorNotes): boolean => {
  const file = path.join(campaignDir, 'plans', `issue-${issue}-${kind}.md`);
  return fs.existsSync(file) && fs.readFileSync(file, 'utf-8').trim().length > 0;
};

/** The commands that close a gap whose working document exists, so an issue planned while docs governance was off needs no new plan. */
const unstagedDocuments = (campaignDir: string, issue: number, reasons: string[]): string[] => {
  const gap = (route: string): boolean => reasons.includes(missingEntry(route));
  const command = (rest: string): string => `its working copy exists: run scripts/stage-document.ts ${rest} --issue ${issue}`;
  const plan = path.join(campaignDir, 'plans', `issue-${issue}.md`);
  return [
    ...(gap('plan') && fs.existsSync(plan) ? [command('plan')] : []),
    ...Object.entries(NOTE_KINDS).filter(([, n]) => gap(n.route) && hasNonEmptyNote(campaignDir, issue, n.file)).map(([kind]) => command(`note --kind ${kind}`)),
  ];
};

export type CampaignDispatchState = DispatchVerdict & {
  route: RouteFlags | null;
  docsGovernance: boolean;
  manifest: Manifest | null;
};

type CampaignFiles = { docsGovernance: () => boolean; targetBranch: () => string; json: (name: string) => any };

/** What every issue shares, each value read when first asked for and then kept. A read that fails is not kept. */
const campaignFiles = (campaignDir: string): CampaignFiles => {
  const kept = new Map<string, unknown>();
  const once = <T>(key: string, read: () => T): T => {
    if (!kept.has(key)) kept.set(key, read());
    return kept.get(key) as T;
  };
  return {
    docsGovernance: () => once('docs_governance', () => resolveDocsGovernanceActive(path.join(campaignDir, 'config.json'))),
    targetBranch: () => once('target_branch', () => resolveTargetBranch(campaignDir)),
    json: (name) => once(name, () => readCampaignJsonIfPresent(campaignDir, name)),
  };
};

/** `evaluateCampaignDispatch` for many issues of one campaign: the verdicts share the values read from the campaign-wide files. */
export const campaignDispatchEvaluator = (campaignDir: string): ((issue: number) => CampaignDispatchState) => {
  const files = campaignFiles(campaignDir);
  return (issue) => evaluateDispatch(campaignDir, issue, files);
};

/** Assembles the dispatch inputs from `.blackhole` state and returns the verdict with them. */
export const evaluateCampaignDispatch = (campaignDir: string, issue: number): CampaignDispatchState =>
  campaignDispatchEvaluator(campaignDir)(issue);

const evaluateDispatch = (campaignDir: string, issue: number, files: CampaignFiles): CampaignDispatchState => {
  const docsGovernance = files.docsGovernance();
  const queue = files.json('queue.json');
  const route = latestRoute(files.json('findings-ledger.json'), queue, issue);
  const unaccepted = awaitsAcceptance(queue?.issues?.[String(issue)]) ? [`issue #${issue} waits for the owner to accept it (trusted-authors.md)`] : [];
  const manifest = docsGovernance
    ? loadManifest(path.join(campaignDir, 'staged', String(issue), 'manifest.json'))
    : null;
  const investigatorNotes = {
    research: hasNonEmptyNote(campaignDir, issue, 'research'),
    investigation: hasNonEmptyNote(campaignDir, issue, 'investigation'),
    analysis: hasNonEmptyNote(campaignDir, issue, 'analysis'),
  };
  const approvals = conceptApprovalsIn(files.json('owner-decisions.json'), issue);
  const verdict = dispatchVerdict({ route, manifest, docsGovernance, investigatorNotes, approvals, issue });
  const planBase = checkCampaignPlanBase(campaignDir, issue, { targetBranch: files.targetBranch });
  const stageable = docsGovernance ? unstagedDocuments(campaignDir, issue, verdict.reasons) : [];
  const plan = manifest?.entries.find((e) => e.route === 'plan' && e.target_kind === 'new_file');
  const stale = plan && stagedPlanIsStale(campaignDir, issue, plan.staged_path) ? [`the staged plan is older than its working copy: run scripts/stage-document.ts plan --issue ${issue}`] : [];
  const reasons = [...unaccepted, ...verdict.reasons, ...stageable, ...stale, ...(planBase.ok ? [] : [planBase.reason])];
  return { ok: reasons.length === 0, reasons, route, docsGovernance, manifest };
};

export type PlanGateInput = {
  route: RouteFlags | null;
  size: string | null;
  frontmatter: Record<string, string>;
  hasThreatModel?: boolean;
};

/** True when the route asks for a plan gate, so a missing plan is itself a refusal. */
export const routeNeedsPlanGate = (route: RouteFlags | null): boolean =>
  route !== null && (route.ui === true || route.security_review_required === true);

/**
 * Decide-time plan check (V-UI-01): a ui:true issue past size xs needs `ui_gate: approved`, and a
 * security_review_required issue needs `threat_screen_passed: true` or a Threat Model section.
 * An unset size is gated (ADR-017 cautious default).
 */
export const planGateVerdict = ({ route, size, frontmatter, hasThreatModel }: PlanGateInput): DispatchVerdict => {
  const reasons: string[] = [];
  if (route?.ui === true && bareSize(size) !== 'xs') {
    const gate = unquote(frontmatter.ui_gate ?? '');
    if (gate === 'pending') reasons.push('ui_gate: pending, awaiting owner interpretation approval');
    else if (gate !== 'approved') reasons.push('ui_gate missing (route.ui: true, size not xs)');
  }
  if (route?.security_review_required === true) {
    if (unquote(frontmatter.threat_screen_passed ?? '') !== 'true' && hasThreatModel !== true) {
      reasons.push('threat_screen_passed missing (security_review_required: true)');
    }
  }
  return { ok: reasons.length === 0, reasons };
};
