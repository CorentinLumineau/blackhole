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
const USAGE = `usage: bun run --cwd <plugin root> scripts/plan-critic.ts due --campaign-dir <abs .blackhole> --issue <N>
       bun run --cwd <plugin root> scripts/plan-critic.ts record --campaign-dir <abs .blackhole> --issue <N> --critic-file <path>`;

const usage = (message: string): never => {
  console.error(`plan-critic: ${message}\n${USAGE}`);
  return process.exit(2);
};
const fail = (message: string): never => {
  console.error(`plan-critic: ${message}`);
  return process.exit(1);
};

const [mode, ...rest] = process.argv.slice(2);
if (mode !== 'due' && mode !== 'record') usage('the first argument is due or record');
const flags = parseFlags(rest);
const unknown = unknownFlagKeys(flags, ['campaign-dir', 'issue', ...(mode === 'record' ? ['critic-file'] : [])]);
if (unknown.length > 0) usage(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const dir = flags['campaign-dir'] as string;
const criticFile = flags['critic-file'] as string;
if (typeof dir !== 'string' || !path.isAbsolute(dir)) usage('--campaign-dir needs an absolute directory');
if (typeof flags.issue !== 'string' || !/^[1-9]\d*$/.test(flags.issue)) usage('--issue needs a positive issue number');
if (mode === 'record' && typeof criticFile !== 'string') usage('--critic-file needs a path');
const issue = Number(flags.issue);

try {
  const planPath = path.join(dir, 'plans', `issue-${issue}.md`);
  if (!fs.existsSync(planPath)) fail(`no plan at ${planPath}`);
  const planText = fs.readFileSync(planPath, 'utf-8');
  const optional = (file: string) => (fs.existsSync(file) ? (readJsonFile(file, file) as Record<string, unknown>) : null);
  if (mode === 'due') {
    console.log(JSON.stringify(planCriticDue(planText, optional(path.join(dir, 'config.json')))));
  } else {
    const audits = (readJsonFile(criticFile, criticFile) as { audits?: unknown } | null)?.audits;
    const problem = auditsProblem(audits);
    if (problem) fail(problem);
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const planWithResults = withCriticResults(planText, audits as PlanCriticAudit[]);
    const { ledger, appended, closed } = withCriticRows(optional(ledgerPath), audits as PlanCriticAudit[], issue, new Date().toISOString());
    if (appended + closed > 0) {
      const installed = installStateFile({ livePath: ledgerPath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(ledger, null, 2)}\n`, entityKey: 'findings' });
      if (!installed.ok) fail(`ledger write refused: ${installed.reason}`);
    }
    fs.writeFileSync(`${planPath}.tmp`, planWithResults, 'utf-8');
    fs.renameSync(`${planPath}.tmp`, planPath);
    console.log(JSON.stringify({ issue, audits: (audits as PlanCriticAudit[]).map((a) => a.critic_status), appended, closed }));
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
