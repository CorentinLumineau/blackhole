import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import * as fs from 'fs';
import { readJsonFile } from './lib/fs.ts';
import { cancelledClearsOnLaterSkipFromConfig, ignoredChecksFromConfig } from './lib/merge-gate/ci-verdict.ts';
import { githubReadinessReader, prReadiness, type ReadinessGate, type ReadinessReader } from './lib/merge-gate/pr-readiness.ts';

// PR readiness for the merge gate: one JSON object per PR per line. Exit 0 once every PR is read,
// blocked or not (the object carries `blocking_reasons`); 2 on a usage or config error.

const USAGE = 'Usage: bun run scripts/pr-readiness.ts --json <pr>... [--repo <owner/name>] [--config <path>]\n' +
  '  --json: one or more PR numbers; prints one JSON object per PR (head_sha, gate_run or "absent", labels, mergeable, owner_approved_fresh, blocking_reasons)\n' +
  '  --repo: default config.repo\n' +
  '  --config: campaign config (default .blackhole/config.json); decisions.owner_gate must carry gate_workflow';

const POSITIVE_PR = /^[1-9]\d*$/;

type ParsedArgs = { json: boolean; repo?: string; config?: string; prs: number[] };

// Parse flags and positional PR numbers explicitly: --json is a boolean switch (not a value-taking
// flag), --repo and --config require a non-empty value, unknown --flags are rejected, and every
// positional token must be a positive base-10 integer (no leading zeros, #prefix, negatives, etc.).
const parsePrReadinessArgs = (argv: string[]): ParsedArgs | null => {
  let json = false;
  let repo: string | undefined;
  let config: string | undefined;
  const prs: number[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--repo' || arg === '--config') {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) return null;
      if (arg === '--repo') repo = next;
      else config = next;
      i++;
    } else if (arg.startsWith('--')) {
      return null;
    } else {
      if (!POSITIVE_PR.test(arg)) return null;
      const pr = Number(arg);
      if (!Number.isSafeInteger(pr)) return null;
      prs.push(pr);
    }
  }
  if (!json || prs.length === 0) return null;
  return { json, repo, config, prs };
};

export type PrReadinessDeps = { reader: ReadinessReader; write: (line: string) => void; error: (line: string) => void };

export const run = (argv: string[], deps: PrReadinessDeps): number => {
  const parsed = parsePrReadinessArgs(argv);
  if (!parsed) {
    deps.error(USAGE);
    return 2;
  }
  let repo: string;
  let gate: ReadinessGate;
  try {
    const configPath = parsed.config ?? '.blackhole/config.json';
    const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    const owner = ownerGateConfig(config);
    const primaryWorkflow = owner && !('invalid' in owner) ? (owner.gate_workflow ?? owner.gate_workflows?.[0]) : undefined;
    if (owner === null || 'invalid' in owner || !primaryWorkflow) {
      throw new Error(owner && 'invalid' in owner ? owner.invalid : 'config decisions.owner_gate with gate_workflow is required');
    }
    const ignoredChecks = ignoredChecksFromConfig(config);
    gate = { ...owner, gate_workflow: primaryWorkflow, ignored_checks: ignoredChecks, cancelled_clears_on_later_skip: cancelledClearsOnLaterSkipFromConfig(config) };
    const named = parsed.repo ?? config.repo;
    if (typeof named !== 'string' || !named.includes('/')) throw new Error('no repo: pass --repo <owner/name> or set config.repo');
    repo = named;
  } catch (error) {
    deps.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  for (const pr of parsed.prs) deps.write(JSON.stringify(prReadiness({ repo, pr, gate }, deps.reader)));
  return 0;
};

if (import.meta.main) {
  process.exit(run(process.argv.slice(2), { reader: githubReadinessReader, write: (l) => console.log(l), error: (l) => console.error(l) }));
}
