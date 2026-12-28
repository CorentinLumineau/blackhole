import * as fs from 'fs';
import * as path from 'path';
import { extractBacktickPaths } from './plan-touch-path-ssot-pairs.ts';
import { splitTaskBreakdownBullets } from './unit-size.ts';

// Pure runtime plan-section detectors invoked by `scripts/plan-quality-gate.ts` (split out of
// `scripts/checks/plan-quality-gate.check.ts`, issue #3425). Kept free of `scripts/checks/`
// imports so plugin bundles ship only runtime code without static verify checks.

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

export type SweepRetainConflict = {
  sweepTask: string;
  retainTask: string;
  token: string;
};

export type FactsLiteralBump = {
  task: string;
  constant: string;
  from: string;
  to: string;
};

// Pure — `exists` is injected so fixtures never touch the real filesystem (a fixture plan naming
// a nonexistent file is flagged without needing one to actually be absent from disk); defaults
// to a real repo-root-relative existence check for production use.
export const findMissingCriticalFiles = (
  criticalFilesSection: string,
  exists: (filePath: string) => boolean = (p) => fs.existsSync(path.join(repoRoot, p)),
): string[] => extractBacktickPaths(criticalFilesSection).filter((p) => !exists(p));

// mercure's own vague-mitigation vocabulary ("monitor", "be careful", "watch for") — the
// "stated word list" required by issue #459, so the planner checks a fixed list rather than an
// ad hoc judgment call each time.
export const PLAN_QUALITY_GATE_VAGUE_WORDS = [
  'monitor',
  'watch for',
  'keep an eye on',
  'be careful',
  'check periodically',
];

// A bullet naming a vague-word phrase is non-actionable UNLESS it also carries a testable stop
// condition — a conditional trigger (if/when/once/unless) paired with a stop verb
// (abort/halt/stop/block/revert), both present *anywhere* in the bullet. This is a structural
// test, not a fixed-width proximity window: a long qualifying clause between the trigger and the
// verb ("if depth exceeds threshold sustained for five consecutive intervals ..., abort") is
// still a concrete stop condition, so no window-width constant would be the right knob to tune.
const CONDITION_TRIGGER_PATTERN = /\b(if|when|once|unless)\b/i;
const STOP_VERB_PATTERN = /\b(abort|halt|stop|block|revert)\b/i;

const hasConcreteStopCondition = (line: string): boolean =>
  CONDITION_TRIGGER_PATTERN.test(line) && STOP_VERB_PATTERN.test(line);

export const findVagueMitigations = (
  mitigationSection: string,
  wordList: string[] = PLAN_QUALITY_GATE_VAGUE_WORDS,
): string[] =>
  mitigationSection
    .split('\n')
    .filter((line) => /^\s*[-*]/.test(line))
    .filter((line) => {
      const lower = line.toLowerCase();
      return wordList.some((w) => lower.includes(w)) && !hasConcreteStopCondition(line);
    });

// Plan-time AC-satisfiability heuristics (advisory-only, no CheckResult/runChecks entry).
export const extractQuotedBranches = (line: string): string[] => {
  const quoted = line.match(/"([^"]+)"/);
  return quoted ? quoted[1].split('\\|') : [];
};

const SWEEP_ZERO_PATTERN = /zero (remaining )?matches/i;
const RETAIN_PATTERN = /\bretain\b/i;
const EXEMPTION_PATTERN = /\b(except|excluding|exempt)\b|no exemptions/i;
const QUOTED_COMMAND_PATTERN = /`[^`]*"[^"]+"[^`]*`/;

const extractSweepBranches = (text: string): string[] => {
  if (!SWEEP_ZERO_PATTERN.test(text)) return [];
  const cmd = text.match(QUOTED_COMMAND_PATTERN);
  return cmd ? extractQuotedBranches(cmd[0]) : [];
};

// Advisory only: accepts false positives by design — a blocking version risks rejecting valid
// plans, and the confirmed instance count is one.
export const findSweepRetainConflicts = (section: string): SweepRetainConflict[] => {
  const tasks = splitTaskBreakdownBullets(section);
  const retainTasks = tasks.filter((t) => RETAIN_PATTERN.test(t.text));
  const conflicts: SweepRetainConflict[] = [];
  for (const sweep of tasks) {
    const branches = extractSweepBranches(sweep.text);
    if (!branches.length) continue;
    for (const retain of retainTasks) {
      if (retain === sweep) continue;
      const token = branches.find((b) => retain.text.includes(b));
      if (token) conflicts.push({ sweepTask: sweep.label, retainTask: retain.label, token });
    }
  }
  return conflicts;
};

// V-INT-02: reuses extractBacktickPaths.
export const findUnscopedSweepACs = (section: string): string[] =>
  splitTaskBreakdownBullets(section)
    .filter((t) => SWEEP_ZERO_PATTERN.test(t.text))
    .filter((t) => !(extractBacktickPaths(t.text).length && EXEMPTION_PATTERN.test(t.text)))
    .map((t) => t.label);

// Issue #769 — advisory: a plan-time facts.ts literal bump drifts stale; require live re-derivation.
const FACTS_LITERAL_BUMP_PATTERN = /\bfrom\s+`?(\d+)`?\s+to\s+`?(\d+)`?\b/i;
const SCREAMING_SNAKE_CASE_PATTERN = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/;

export const findFactsLiteralBumps = (section: string): FactsLiteralBump[] =>
  splitTaskBreakdownBullets(section).flatMap((task) => {
    const bump = task.text.match(FACTS_LITERAL_BUMP_PATTERN);
    const constant = task.text.match(SCREAMING_SNAKE_CASE_PATTERN);
    return bump && constant
      ? [{ task: task.label, constant: constant[1], from: bump[1], to: bump[2] }]
      : [];
  });
