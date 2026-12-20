import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { extractScriptCalls, findScriptCallDrifts, parseScriptUsage, type UsageForm } from '../lib/script-usage-parse.ts';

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

const checkScriptCallUsage = (): CheckResult => {
  const usageByScript: Record<string, UsageForm[]> = {};
  const drifts: string[] = [];
  for (const file of walkMarkdown(path.join(root, 'src'))) {
    const md = fs.readFileSync(file, 'utf-8');
    for (const { script } of extractScriptCalls(md)) {
      if (script in usageByScript) continue;
      const source = path.join(root, 'scripts', `${script}.ts`);
      usageByScript[script] = fs.existsSync(source) ? parseScriptUsage(fs.readFileSync(source, 'utf-8')) : [];
    }
    drifts.push(...findScriptCallDrifts(md, usageByScript, path.relative(root, file)));
  }
  if (drifts.length) return { id: 'V-SCRIPTCALL-01', ok: false, detail: drifts.join('; ') };
  return { id: 'V-SCRIPTCALL-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared contract.
export const runChecks = (): CheckResult[] => [checkScriptCallUsage()];
