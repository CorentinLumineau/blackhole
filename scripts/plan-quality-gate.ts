#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { extractSection, parseMemberCriteria } from './lib/member-criteria.ts';
import {
  findFactsLiteralBumps,
  findMissingCriticalFiles,
  findSweepRetainConflicts,
  findUnscopedSweepACs,
  findVagueMitigations,
} from './lib/plan-quality-gate.ts';
import { findTouchPathSsotGaps } from './lib/plan-touch-path-ssot-pairs.ts';
import { readPrSizing, sizingForIssue } from './lib/pr-sizing.ts';
import {
  checkUnitSize,
  countTasks,
  measurePlan,
  splitTaskBreakdownBullets,
  type PlanMeasure,
  type SizeBudget,
} from './lib/unit-size.ts';

// Issue #716 (R-11) — CLI entrypoint wrapping scripts/lib/plan-quality-gate.ts's exported pure
// detectors against a real plan file on disk. Invoked from `planner.md` Step 8 in place of the
// prior manual Glob/word-list re-derivation; see that step for the invocation contract.

// `ac_mapping` has no existing exported detector — reuses the already-exported
// splitTaskBreakdownBullets rather than inventing a new parsing primitive (Design Decision,
// documentation/plans/plan-retrospective-v0.21.0-remediation.md § R-11).
export const findMissingAcMapping = (taskBreakdownSection: string): string[] =>
  splitTaskBreakdownBullets(taskBreakdownSection)
    .filter((t) => !/\*\*AC\*\*:/.test(t.text))
    .map((t) => t.label);

export { extractSection };

// A group plan's `## Member Criteria` maps criteria per member: at least two members, each with
// at least one `AC<k>:` bullet. `null` when the plan carries no such section (single-issue plan).
export const checkMemberAcMapping = (planText: string): boolean | null => {
  const byMember = parseMemberCriteria(planText);
  if (byMember === null) return null;
  const lists = Object.values(byMember);
  return lists.length >= 2 && lists.every((ids) => ids.length > 0);
};

/** The plan's measured figures and the budgets it exceeds (`plan_over_budget`, advisory): the same judgment `wave-plan.ts check` applies as R6, under the initiative budget of the lead `entry` when it carries an `initiative`. */
export const planBudget = (planText: string, config: Record<string, unknown>, entry?: { initiative?: string; group_members?: number[] }): PlanMeasure & { over: SizeBudget[] } => {
  const plan = measurePlan(extractSection(planText, 'Touch-Paths'), countTasks(planText));
  const refusals = checkUnitSize({ key: 'plan', step: 'implement', members: [{ issue: 0 }], plan }, sizingForIssue(readPrSizing(config), entry, entry?.group_members?.length ?? 1));
  return { ...plan, over: [...new Set(refusals.map((r) => r.budget))] };
};

/** The advisory findings by check id, as the sentences the plan shows; a check without one is left out. */
export const planAdvisories = (planText: string): Record<string, string[]> => {
  const breakdown = extractSection(planText, 'Task Breakdown');
  const tasks = breakdown.trim() === '' ? extractSection(planText, 'Task Steps') : breakdown;
  const found: Record<string, string[]> = {
    ac_sweep_conflict: findSweepRetainConflicts(breakdown).map((c) => `"${c.sweepTask}" sweeps \`${c.token}\` to zero matches, "${c.retainTask}" retains it`),
    ac_sweep_scope: findUnscopedSweepACs(breakdown).map((task) => `"${task}" sweeps to zero matches without a scope path and an exemption clause`),
    ac_facts_literal_bump: findFactsLiteralBumps(breakdown).map((b) => `"${b.task}" fixes ${b.constant} from ${b.from} to ${b.to}: derive the live value instead`),
    touch_paths_ssot_gap: findTouchPathSsotGaps(extractSection(planText, 'Touch-Paths'), tasks).map((gap) => gap.reason),
  };
  return Object.fromEntries(Object.entries(found).filter(([, findings]) => findings.length > 0));
};

// The lead's queue entry for a plan named `issue-<N>.md`; none for any other name or when there is no queue.
function leadEntry(planFile: string, repoRoot: string): { initiative?: string } | undefined {
  const n = /^issue-(\d+)\.md$/.exec(path.basename(planFile))?.[1];
  const queuePath = path.join(repoRoot, '.blackhole', 'queue.json');
  if (n === undefined || !fs.existsSync(queuePath)) return undefined;
  const queue = readJsonFile(queuePath, queuePath) as { issues?: Record<string, { initiative?: string }> };
  return queue.issues?.[n];
}

const KNOWN_FLAGS = ['plan-file', 'repo-root', 'budget'];

function usage(message?: string): never {
  if (message) console.error(`plan-quality-gate: ${message}`);
  console.error(
    'Usage: bun run --cwd <abs repo-root> scripts/plan-quality-gate.ts --plan-file <path> --repo-root <abs repo-root> [--budget]'
  );
  process.exit(2);
}

function parseCliArgs(argv: string[]): { planFile: string | null; repoRoot: string | null; budget: boolean } {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const planFile = typeof flags['plan-file'] === 'string' && flags['plan-file'].trim() !== '' ? flags['plan-file'] : null;
  const repoRoot = typeof flags['repo-root'] === 'string' && flags['repo-root'].trim() !== '' ? flags['repo-root'] : null;
  return {
    planFile,
    repoRoot,
    budget: booleanFlag(flags, 'budget', usage),
  };
}

if (import.meta.main) {
  const { planFile, repoRoot, budget } = parseCliArgs(process.argv.slice(2));
  if (!planFile) usage('--plan-file requires a non-empty value');
  // Required and absolute — same convention as check-review-artifact.ts's ABSOLUTE_PATH_KEYS
  // (issue #806 AC4). A silent default to blackhole's own checkout is exactly the false-pass
  // bug this flag exists to close (issue #891), so there is no fallback here.
  if (!repoRoot || !path.isAbsolute(repoRoot)) usage('--repo-root requires an absolute path');

  const content = fs.readFileSync(planFile, 'utf-8');
  const exists = (p: string) => fs.existsSync(path.join(repoRoot, p));
  const result = {
    ac_mapping: findMissingAcMapping(extractSection(content, 'Task Breakdown')).length === 0,
    critical_files_exist:
      findMissingCriticalFiles(extractSection(content, 'Critical Files'), exists).length === 0,
    mitigation_concrete:
      findVagueMitigations(extractSection(content, 'Execution Strategy & Stop Conditions')).length === 0,
  };
  const memberAcMapping = checkMemberAcMapping(content);
  const out: Record<string, unknown> = memberAcMapping === null ? result : { ...result, member_ac_mapping: memberAcMapping };
  const advisories = planAdvisories(content);
  if (Object.keys(advisories).length > 0) out.advisories = advisories;
  if (budget) {
    const configPath = path.join(repoRoot, '.blackhole', 'config.json');
    try {
      out.plan_budget = planBudget(
        content,
        fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {},
        leadEntry(planFile, repoRoot),
      );
    } catch (error) {
      console.error(`plan-quality-gate: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
  }
  console.log(JSON.stringify(out, null, 2));
}
