import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import * as fs from 'fs';
import * as path from 'path';
import { guardForge } from './lib/boundary.ts';
import { readJsonFile } from './lib/fs.ts';
import { ignoredChecksFromConfig } from './lib/merge-gate/ci-verdict.ts';
import { githubReadinessReader, prReadiness, type ReadinessGate, type ReadinessReader } from './lib/merge-gate/pr-readiness.ts';

// PR readiness for the merge gate: one JSON object per PR per line. Exit 0 once every PR is read,
// blocked or not (the object carries `blocking_reasons`); 2 on a usage or config error.

const USAGE = 'Usage: bun run scripts/pr-readiness.ts --json <pr>... [--repo <owner/name>] [--config <path>]\n' +
  '  --json: one or more PR numbers; prints one JSON object per PR (head_sha, gate_run or "absent", labels, mergeable, owner_approved_fresh, blocking_reasons)\n' +
  '  --repo: default config.repo\n' +
  '  --config: campaign config (default .blackhole/config.json); decisions.owner_gate must carry gate_workflow';

// parseFlags binds the token after --json as its value, so the PR numbers are collected here:
// every all-digit token.
const prNumbers = (argv: string[]): number[] => argv.filter((a) => /^\d+$/.test(a)).map(Number);

export type PrReadinessDeps = { reader: ReadinessReader; write: (line: string) => void; error: (line: string) => void };

export const run = (argv: string[], deps: PrReadinessDeps): number => {
  const flags = parseFlags(argv);
  const prs = prNumbers(argv);
  const numericJson = flags.json === undefined || flags.json === true || /^\d+$/.test(flags.json);
  if (unknownFlagKeys(flags, ['json', 'repo', 'config']).length || !('json' in flags) || !numericJson || prs.length === 0 ||
    ('repo' in flags && typeof flags.repo !== 'string') || ('config' in flags && typeof flags.config !== 'string')) {
    deps.error(USAGE);
    return 2;
  }
  let repo: string;
  let gate: ReadinessGate;
  try {
    const configPath = typeof flags.config === 'string' ? flags.config : '.blackhole/config.json';
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    guardForge(path.dirname(path.resolve(configPath)), config);
    const owner = ownerGateConfig(config);
    const primaryWorkflow = owner && !('invalid' in owner) ? (owner.gate_workflow ?? owner.gate_workflows?.[0]) : undefined;
    if (owner === null || 'invalid' in owner || !primaryWorkflow) {
      throw new Error(owner && 'invalid' in owner ? owner.invalid : 'config decisions.owner_gate with gate_workflow is required');
    }
    const ignoredChecks = ignoredChecksFromConfig(config);
    gate = { ...owner, gate_workflow: primaryWorkflow, ignored_checks: ignoredChecks };
    const named = typeof flags.repo === 'string' ? flags.repo : config.repo;
    if (typeof named !== 'string' || !named.includes('/')) throw new Error('no repo: pass --repo <owner/name> or set config.repo');
    repo = named;
  } catch (error) {
    deps.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  for (const pr of prs) deps.write(JSON.stringify(prReadiness({ repo, pr, gate }, deps.reader)));
  return 0;
};

if (import.meta.main) {
  process.exit(run(process.argv.slice(2), { reader: githubReadinessReader, write: (l) => console.log(l), error: (l) => console.error(l) }));
}
