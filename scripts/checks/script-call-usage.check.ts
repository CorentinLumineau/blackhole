import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { extractScriptCalls, parseScriptUsage, scanScriptCalls, type UsageForm } from '../lib/script-usage-parse.ts';

// V-SCRIPTCALL-01: a `bun run scripts/<name>.ts ...` call quoted in src/**/*.md must name a subcommand and
// flags the script's own usage text declares, and carry every flag that usage marks required. A
// trailing `...` is the sanctioned elision for an intentionally partial call (a call that shows
// only part of its arguments, or continues in prose); it exempts that call from the required-flag
// check, so never use it to silence a call that is meant to be runnable as written.
const walkMarkdown = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkMarkdown(full);
    return entry.name.endsWith('.md') ? [full] : [];
  });

// A regression floor, not a target: a parser or walker regression that skips every call would
// otherwise pass with no drift. Raise it only deliberately; normal call-site churn stays above it.
export const MIN_CHECKED_CALLS = 100;

export type ScriptCallPaths = { src: string; scripts: string };
const LIVE_PATHS: ScriptCallPaths = { src: path.join(root, 'src'), scripts: path.join(root, 'scripts') };

export const scanTree = ({ src, scripts }: ScriptCallPaths = LIVE_PATHS): { drifts: string[]; checked: number; partial: number; skipped: number } => {
  const usageByScript: Record<string, UsageForm[]> = {};
  const total = { drifts: [] as string[], checked: 0, partial: 0, skipped: 0 };
  for (const file of walkMarkdown(src)) {
    const md = fs.readFileSync(file, 'utf-8');
    for (const { script } of extractScriptCalls(md)) {
      if (script in usageByScript) continue;
      const source = path.join(scripts, `${script}.ts`);
      usageByScript[script] = fs.existsSync(source) ? parseScriptUsage(fs.readFileSync(source, 'utf-8')) : [];
    }
    const scan = scanScriptCalls(md, usageByScript, path.relative(path.dirname(src), file));
    total.drifts.push(...scan.drifts);
    total.checked += scan.checked;
    total.partial += scan.partial;
    total.skipped += scan.skipped;
  }
  return total;
};

const checkScriptCallUsage = (paths: ScriptCallPaths): CheckResult => {
  const { drifts, checked, partial, skipped } = scanTree(paths);
  const problems = [...drifts];
  if (checked < MIN_CHECKED_CALLS) {
    problems.push(`checked ${checked} calls in full, below the floor of ${MIN_CHECKED_CALLS} (partial ${partial}, skipped ${skipped})`);
  }
  if (problems.length) return { id: 'V-SCRIPTCALL-01', ok: false, detail: problems.join('; ') };
  return { id: 'V-SCRIPTCALL-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared contract.
export const runChecks = (paths: ScriptCallPaths = LIVE_PATHS): CheckResult[] => [checkScriptCallUsage(paths)];
