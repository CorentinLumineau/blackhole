#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { auditsProblem, planCriticDue, withCriticResults, withCriticRows, type PlanCriticAudit } from './lib/plan-critic.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// The two script steps around the plan critic (orchestrator-dispatch.md § Plan Critic).
// `due` prints {due, reason} and writes nothing. `record` writes the audits to the plan and the findings ledger; only the
// orchestrator runs it, because the ledger has one writer. Exit 0 done, 1 refused with nothing written, 2 bad usage.
export const USAGE = `usage: bun run --cwd <plugin root> scripts/plan-critic.ts due --campaign-dir <abs .blackhole> --issue <N>
       bun run --cwd <plugin root> scripts/plan-critic.ts record --campaign-dir <abs .blackhole> --issue <N> --critic-file <path>`;

const usage = (message: string): number => {
  console.error(`plan-critic: ${message}\n${USAGE}`);
  return 2;
};
const fail = (message: string): number => {
  console.error(`plan-critic: ${message}`);
  return 1;
};

export const main = (argv: string[] = process.argv.slice(2)): number => {
  const [mode, ...rest] = argv;
  if (mode !== 'due' && mode !== 'record') return usage('the first argument is due or record');
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'issue', ...(mode === 'record' ? ['critic-file'] : [])]);
  if (unknown.length > 0) return usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const dir = flags['campaign-dir'];
  if (typeof dir !== 'string' || dir.trim() === '' || !path.isAbsolute(dir)) {
    return usage('--campaign-dir needs an absolute directory');
  }
  const rawIssue = flags.issue;
  if (typeof rawIssue !== 'string' || !/^[1-9]\d*$/.test(rawIssue)) return usage('--issue needs a positive issue number');
  const issue = Number(rawIssue);
  if (!Number.isSafeInteger(issue)) return usage('--issue needs a positive issue number');
  let criticFile = '';
  if (mode === 'record') {
    const rawCriticFile = flags['critic-file'];
    if (typeof rawCriticFile !== 'string' || rawCriticFile.trim() === '') return usage('--critic-file needs a path');
    criticFile = rawCriticFile;
  }

  try {
    const planPath = path.join(dir, 'plans', `issue-${issue}.md`);
    if (!fs.existsSync(planPath)) return fail(`no plan at ${planPath}`);
    const planText = fs.readFileSync(planPath, 'utf-8');
    const optional = (file: string) => (fs.existsSync(file) ? (readJsonFile(file, file) as Record<string, unknown>) : null);
    if (mode === 'due') {
      console.log(JSON.stringify(planCriticDue(planText, optional(path.join(dir, 'config.json')))));
    } else {
      const audits = (readJsonFile(criticFile, criticFile) as { audits?: unknown } | null)?.audits;
      const problem = auditsProblem(audits);
      if (problem) return fail(problem);
      const ledgerPath = path.join(dir, 'findings-ledger.json');
      const planWithResults = withCriticResults(planText, audits as PlanCriticAudit[]);
      const { ledger, appended, closed } = withCriticRows(optional(ledgerPath), audits as PlanCriticAudit[], issue, new Date().toISOString());
      if (appended + closed > 0) {
        const installed = installStateFile({ livePath: ledgerPath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(ledger, null, 2)}\n`, entityKey: 'findings' });
        if (!installed.ok) return fail(`ledger write refused: ${installed.reason}`);
      }
      fs.writeFileSync(`${planPath}.tmp`, planWithResults, 'utf-8');
      fs.renameSync(`${planPath}.tmp`, planPath);
      console.log(JSON.stringify({ issue, audits: (audits as PlanCriticAudit[]).map((a) => a.critic_status), appended, closed }));
    }
    return 0;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
