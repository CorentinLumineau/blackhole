#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import {
  findMissingCriticalFiles,
  findVagueMitigations,
  splitTaskBreakdownBullets,
} from './checks/plan-quality-gate.check.ts';
import { parseFlags } from './lib/argv-flags.ts';
import { extractSection, parseMemberCriteria } from './lib/member-criteria.ts';

// Issue #716 (R-11) — CLI entrypoint wrapping plan-quality-gate.check.ts's exported pure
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

function usage(): never {
  console.error(
    'Usage: bun run --cwd <abs repo-root> scripts/plan-quality-gate.ts --plan-file <path> --repo-root <abs repo-root>'
  );
  process.exit(2);
}

function parseCliArgs(argv: string[]): { planFile: string | null; repoRoot: string | null } {
  const flags = parseFlags(argv);
  return {
    planFile: typeof flags['plan-file'] === 'string' ? flags['plan-file'] : null,
    repoRoot: typeof flags['repo-root'] === 'string' ? flags['repo-root'] : null,
  };
}

if (import.meta.main) {
  const { planFile, repoRoot } = parseCliArgs(process.argv.slice(2));
  if (!planFile) usage();
  // Required and absolute — same convention as check-review-artifact.ts's ABSOLUTE_PATH_KEYS
  // (issue #806 AC4). A silent default to blackhole's own checkout is exactly the false-pass
  // bug this flag exists to close (issue #891), so there is no fallback here.
  if (!repoRoot || !path.isAbsolute(repoRoot)) usage();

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
  console.log(
    JSON.stringify(memberAcMapping === null ? result : { ...result, member_ac_mapping: memberAcMapping }, null, 2)
  );
}
