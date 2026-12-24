import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { isAffirmativeAnswer, readDecisions } from './lib/campaign-status/record.ts';
import { readPendingDecisions, readShownIds } from './lib/campaign-status/pending-decisions.ts';
import { isNotFound, runGh, runGhApi } from './lib/forge-adapter/cli.ts';
import { readJsonFile } from './lib/fs.ts';
import { runOwnerApproval, type OwnerApprovalResult, type Rest } from './lib/owner-approval.ts';

// Usage: bun run scripts/apply-owner-approval.ts --pr <n> --expected-head <40-hex sha> --decision <PD-n>
//        [--repo <owner/name>] [--campaign-dir <dir>] [--label <name>]
// Re-applies the owner-approval label after the PR head, as the owner, and prints one JSON line
// `{pr, head, labeled_at, decision}`. The owner credential is BLACKHOLE_OWNER_GH_TOKEN, else the
// keyring entry of BLACKHOLE_OWNER_LOGIN; the ambient `gh` login is never used. Exit 0 done, 2 bad
// usage, 1 refusal or forge failure (reason on stderr, token scrubbed).
const USAGE =
  'usage: apply-owner-approval.ts --pr <n> --expected-head <40-hex sha> --decision <PD-n> [--repo <owner/name>] [--campaign-dir <dir>] [--label <name>]';

export class UsageError extends Error {}

type Deps = { env: Record<string, string | undefined>; rest?: Rest };

/** The owner token from the environment or the keyring, or null when neither is configured. */
function ownerToken(env: Deps['env']): string | null {
  const direct = env.BLACKHOLE_OWNER_GH_TOKEN?.trim();
  if (direct) return direct;
  const login = env.BLACKHOLE_OWNER_LOGIN?.trim();
  if (!login) return null;
  // Blank the ambient tokens so `gh` reads the keyring entry, not the agent's own credential.
  const result = runGh(['auth', 'token', '--user', login], { env: { GH_TOKEN: '', GITHUB_TOKEN: '' } });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** `rest` over `gh api` with the token in the child environment; HTTP status read from gh's stderr. */
function ghRest(token: string): Rest {
  return (method, endpoint, body) => {
    const result = runGhApi(method, endpoint, body, { env: { GH_TOKEN: token } });
    if (result.status === 0) return { status: 200, body: result.stdout.trim() ? JSON.parse(result.stdout) : null };
    const http = /HTTP (\d{3})/.exec(result.stderr);
    if (isNotFound(result)) return { status: 404, body: null };
    return { status: http ? Number(http[1]) : 500, body: null };
  };
}

export function runApplyOwnerApproval(argv: string[], deps: Deps = { env: process.env }): OwnerApprovalResult {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['pr', 'expected-head', 'decision', 'repo', 'campaign-dir', 'label']);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const text = (key: string): string | undefined => {
    const v = flags[key];
    if (v === true) throw new UsageError(`--${key} needs a value`);
    return v;
  };
  const prText = text('pr');
  if (!prText || !/^[1-9]\d*$/.test(prText)) throw new UsageError('--pr needs a PR number');
  const expectedHead = text('expected-head');
  if (!expectedHead || !/^[0-9a-f]{40}$/.test(expectedHead)) throw new UsageError('--expected-head needs a 40-hex commit sha');
  const decision = text('decision');
  if (!decision || !/^PD-\d+$/.test(decision)) throw new UsageError('--decision needs an id like PD-3');

  const campaignDir = path.resolve(process.cwd(), text('campaign-dir') ?? '.blackhole');
  const configPath = path.join(campaignDir, 'config.json');
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as { repo?: string }) : {};
  const repo = text('repo') ?? config.repo;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UsageError('give --repo <owner/name> or set "repo" in config.json');

  const token = ownerToken(deps.env);
  if (!token) throw new Error('owner credential not configured: set BLACKHOLE_OWNER_GH_TOKEN, or BLACKHOLE_OWNER_LOGIN for a keyring entry.');
  const pr = Number(prText);
  const decisions = readDecisions(campaignDir);
  const meant = readShownIds(campaignDir)[decision];
  const row = [...decisions].reverse().find((d) => d.id === decision);
  if (meant !== undefined && row && row.text !== `${meant} → ${row.answer}`) {
    // A stale note is ignored for a row asked about this PR, unless the noted question is about it too.
    const noted =
      readPendingDecisions(campaignDir).decisions.some((d) => d.question === meant && d.blocks.includes(pr)) ||
      decisions.some((d) => d.id !== decision && d.text.startsWith(`${meant} → `) && d.refs?.includes(pr));
    if (noted || !row.refs?.includes(pr)) {
      throw new Error(`decision ${decision} was printed here for "${meant}" but now records "${row.text}": another slot's state renumbered it.`);
    }
  }
  // The same question asked for another reason, which a state merge moved off this id: an approval of the id does not
  // outlive a refusal of that one, nor go ahead of its answer.
  const question = row?.text.slice(0, -` → ${row.answer}`.length);
  const parked = readPendingDecisions(campaignDir).decisions.find((d) => d.question === question && d.renumbered_from?.includes(decision) && d.blocks.includes(pr));
  if (parked) throw new Error(`decision ${decision} asks "${question}", which is also parked as ${parked.id} for another reason: answer ${parked.id} first.`);
  const isRefusalOfTwin = (d: (typeof decisions)[number]): boolean =>
    d.text === `${question} → ${d.answer}` && !isAffirmativeAnswer(d.answer ?? '') && !!d.renumbered_from?.includes(decision) && !!d.refs?.includes(pr);
  return runOwnerApproval({
    pr,
    expectedHead,
    decision,
    repo,
    label: text('label') ?? 'owner-approved',
    decisions: decisions.map((d) => (isRefusalOfTwin(d) ? { ...d, id: decision } : d)),
    ownerToken: token,
    agentTokens: [deps.env.GH_TOKEN ?? '', deps.env.GITHUB_TOKEN ?? ''],
    rest: deps.rest ?? ghRest(token),
  });
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(runApplyOwnerApproval(process.argv.slice(2))));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError) {
      console.error(`apply-owner-approval: ${message}\n${USAGE}`);
      process.exit(2);
    }
    console.error(`apply-owner-approval: ${message}`);
    process.exit(1);
  }
}
