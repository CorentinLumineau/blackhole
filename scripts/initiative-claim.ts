#!/usr/bin/env bun
import { spawnSync } from 'child_process';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readTrustedAuthors, waitsOnForge } from './lib/author-trust.ts';
import { ownerGateLabelOf, ownerHoldLabelsOf } from './lib/campaign-status/blocked-classes.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { acquireClaims, claimHolder, gitClaimStore, releaseClaims, type ClaimStore } from './lib/claim-ref.ts';
import { claimAdapter, loadClaimConfig, resolveCampaignDir, runClaimCli, UsageError } from './lib/claim-cli.ts';
import { errorLine } from './lib/error-line.ts';
import { claimUser } from './lib/forge-adapter/claim.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { cleanGitEnv } from './lib/git-env-guard.ts';
import { gitFailureText, gitSpawnGuard } from './lib/git-network.ts';
import { hasClaimMarker, otherMarkerHolder, readMarkerAuthors, readMarkerLeaseMs, SESSION_ID, sessionFromEnv } from './lib/claim-marker.ts';
import { renderBrief } from './lib/initiative-brief.ts';
import { applyAnsweredHolds } from './lib/owner-hold.ts';
import { claimHold, readInitiativePlan } from './lib/initiative-plan.ts';
import { applyClaim, claimMilestone, resolveInitiativeLane, reusableArtifacts } from './lib/initiative-claim.ts';
import { releaseMilestone } from './lib/lifecycle-repair.ts';
import { LANE_NAME, readLaneConfig } from './lib/lane.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// Usage: bun run scripts/initiative-claim.ts --initiative <id> --milestone <id> [--campaign-dir <dir>] [--lane <name>] [--user <login>] [--session <id>] [--release]
// Claims one milestone's issues just in time (ADR-085 § Claim timing): re-checks each, wins their claim refs together
// (`lib/claim-ref.ts`; `warning` in the output when the forge takes none), labels the survivors
// `in-progress:<lane>` under the host lane (`--lane`, `catchup.lane`, else `claude`, treating the host lane's
// own `agent:*`/`in-progress:*` labels as own), logs each drop and prints one JSON line
// `{initiative, milestone, claimed, dropped, unsynced, unaccepted?, held?, reuse, brief?}`, `unaccepted` being the issues that wait for the owner to accept them, `held` those that wait for the owner otherwise (a note, an answered owner hold, a label of `ownerHoldLabelsOf`, or `ownerGateLabelOf` on a blocked entry) or for their `not_before` time, and `brief` the text for its workers' prompts. `--release` gives the milestone back: it removes that
// `in-progress:<lane>` label from the entries nobody works on, clears their claim fields and sets the milestone `pending` (`releaseMilestone`);
// an issue with a worker or an open pull request is listed under `kept` and holds the milestone.
// Both read the per-session claim markers (`lib/claim-marker.ts`) as `--session`, else the harness session id from the env:
// a claim drops an issue another session holds (`claimed-elsewhere`), a release keeps its label and lists it under `label_kept`,
// and neither touches its claim ref.
// `--brief --initiative <id>` only prints `{initiative, brief}` (`null` without one):
// it reads the queue alone, so a later round can have the text without a second claim.
// A milestone taken from a plan file is claimed only while that file still leaves it to this campaign.
// Exit 0 on success, 2 on a usage error, 1 on an ineligible milestone, a forge or `ls-remote` failure or a refused write.
const USAGE = 'usage: initiative-claim.ts --initiative <id> --milestone <id> [--campaign-dir <dir>] [--lane <name>] [--user <login>] [--session <id>] [--release]\n       initiative-claim.ts --brief --initiative <id> [--campaign-dir <dir>]';

type Deps = { adapter?: ForgeAdapter; remoteBranches?: () => Promise<string[]>; store?: ClaimStore; env?: Record<string, string | undefined> };

/** Remote branch names on `origin` of `repoRoot`, ignoring inherited `GIT_REPO_ENV_VARS`. */
export async function lsRemoteHeads(repoRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const args = ['-C', repoRoot, 'ls-remote', '--heads', 'origin'];
  const r = spawnSync('git', args, { encoding: 'utf8', ...gitSpawnGuard(args, cleanGitEnv(env)) });
  if (r.error || r.status !== 0) throw new Error(`git ls-remote --heads origin failed: ${gitFailureText(r) || `exit ${r.status}`}`);
  return r.stdout.split('\n').map((l) => l.split('\trefs/heads/')[1]).filter(Boolean);
}

/** Runs one claim or release and returns the line to print; `deps` replace the forge, the remote probe and the claim refs, for a test (an `adapter` alone means no claim refs). */
export async function runInitiativeClaim(argv: string[], deps: Deps = {}): Promise<Record<string, unknown>> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['initiative', 'milestone', 'campaign-dir', 'lane', 'user', 'session', 'release', 'brief']);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  for (const key of ['initiative', 'milestone', 'lane', 'user', 'session'] as const) if (flags[key] === true) throw new UsageError(`--${key} needs a value`);
  if (typeof flags.lane === 'string' && !LANE_NAME.test(flags.lane)) throw new UsageError('--lane must match [a-z0-9][a-z0-9._-]*');
  if (typeof flags.session === 'string' && !SESSION_ID.test(flags.session)) throw new UsageError(`--session must match ${SESSION_ID.source}`);
  const { initiative, milestone } = flags;
  const usageError = (message: string): never => {
    throw new UsageError(message);
  };
  const isBrief = booleanFlag(flags, 'brief', usageError);
  const isRelease = booleanFlag(flags, 'release', usageError);
  if (isBrief) {
    if (typeof initiative !== 'string' || isRelease || milestone !== undefined) throw new UsageError('--brief takes --initiative <id> and no milestone');
    const file = path.join(resolveCampaignDir(flags['campaign-dir']), 'queue.json');
    const known = (readJsonFile(file, file) as QueueJson).initiatives?.[initiative];
    if (!known) throw new UsageError(`unknown initiative: ${initiative}`);
    return { initiative, brief: known.brief ? renderBrief(known.brief) : null };
  }
  if (typeof initiative !== 'string' || typeof milestone !== 'string') throw new UsageError('--initiative and --milestone are required');

  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const repoRoot = path.dirname(campaignDir);
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = readJsonFile(queuePath, queuePath) as QueueJson;
  const ini = queue.initiatives?.[initiative];
  const m = ini?.milestones.find((x) => x.id === milestone);
  if (!ini || !m) throw new UsageError(`unknown initiative or milestone: ${initiative} ${milestone}`);

  const { config, configPath } = loadClaimConfig(campaignDir);
  const adapter = claimAdapter(campaignDir, config, configPath, 'written', deps.adapter);
  const hostLane = typeof flags.lane === 'string' ? flags.lane : readLaneConfig(config).lane;
  const claimLane = resolveInitiativeLane(hostLane);
  const me = claimHolder(campaignDir, claimLane);
  const store = deps.store ?? (deps.adapter ? null : gitClaimStore(repoRoot));
  const session = typeof flags.session === 'string' ? flags.session : sessionFromEnv(deps.env ?? process.env);
  const markerAuthors = readMarkerAuthors(config);
  const markerLeaseMs = readMarkerLeaseMs(config);
  const heldByMarker = async (n: number): Promise<boolean> =>
    adapter.issueComments !== undefined && otherMarkerHolder(await adapter.issueComments(n, hasClaimMarker, true), claimLane, session, Date.now(), markerAuthors, markerLeaseMs) !== null;
  const install = (sections: Pick<QueueJson, 'issues' | 'initiatives'>, at: string): string | null => {
    const written = installStateFile({ livePath: queuePath, archiveDir: path.join(campaignDir, 'archive'), content: `${JSON.stringify({ ...queue, refreshed_at: at, ...sections }, null, 2)}\n`, entityKey: 'issues' });
    return written.ok ? null : written.reason;
  };
  if (isRelease) {
    const { released, kept, ...sections } = releaseMilestone(queue.issues ?? {}, queue.initiatives ?? {}, initiative, milestone);
    // Every marker is read before the first label goes, so a failed read releases nothing.
    const labelKept: number[] = [];
    for (const n of released) if (await heldByMarker(n)) labelKept.push(n);
    const unlabelled = released.filter((n) => !labelKept.includes(n));
    for (const n of unlabelled) await adapter.release(n, claimLane);
    if (store) releaseClaims(store, unlabelled, me, Date.now());
    const refused = install(sections, new Date().toISOString());
    if (refused) throw new Error(`queue write refused: ${refused}; released ${JSON.stringify(unlabelled)}`);
    return { initiative, milestone, released: unlabelled, ...(labelKept.length ? { label_kept: labelKept } : {}), ...(kept.length ? { kept } : {}) };
  }

  if (ini.plan_file !== undefined) {
    const source = readInitiativePlan(repoRoot, initiative);
    const hold = source ? claimHold(source, milestone) : `${ini.plan_file} is gone`;
    if (hold) throw new Error(hold);
  }
  const user = typeof flags.user === 'string' ? flags.user : await claimUser(adapter);
  const args = { issues: queue.issues ?? {}, initiatives: queue.initiatives ?? {}, initiative, milestone };
  const trusted = readTrustedAuthors(config);
  const unread = (n: number) => (what: string, error: unknown) => console.error(`initiative-claim: ${what} was not read, so #${n} waits for the owner: ${errorLine(error)}`);
  const outcome = await claimMilestone(
    { claim: (i, l, u, lease) => adapter.claim(i, l, u, lease), waits: (n, entry) => waitsOnForge(adapter, n, entry, trusted, unread(n)), remoteBranches: deps.remoteBranches ?? (() => lsRemoteHeads(repoRoot)), heldByMarker, ...(store ? { refs: { me, acquire: (issues) => acquireClaims(store, issues, me, Date.now()), release: (issues) => void releaseClaims(store, issues, me, Date.now()) } } : {}) },
    { ...args, user, hostLane, trusted, holdLabels: ownerHoldLabelsOf(config), ownerGateLabel: ownerGateLabelOf(config), judged: applyAnsweredHolds(args.issues, readDecisions(campaignDir, true)) },
  );
  const at = new Date().toISOString();
  const refused = install(applyClaim(args, outcome, at), at);
  if (refused) throw new Error(`queue write refused: ${refused}; claimed ${JSON.stringify(outcome.claimed)}`);
  const reuse = Object.fromEntries(outcome.claimed.map((n) => [String(n), reusableArtifacts(campaignDir, n)]));
  return { initiative, milestone, ...outcome, reuse, ...(ini.brief ? { brief: renderBrief(ini.brief) } : {}) };
}

if (import.meta.main) {
  await runClaimCli('initiative-claim', USAGE, async () => {
    console.log(JSON.stringify(await runInitiativeClaim(process.argv.slice(2))));
  });
}
