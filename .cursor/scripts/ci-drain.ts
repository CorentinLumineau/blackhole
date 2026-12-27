import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { mapWithConcurrency } from './lib/bounded-concurrency.ts';
import type { CiCapacity } from './lib/ci-capacity.ts';
import { CI_CAPACITY_DEADLINE_MS, readCiCapacityAsync, resolveCiCapacityConfig, withDeadlineAsync } from './lib/ci-capacity-reader.ts';
import { drainVerdict, planCiDrain, readCiMode, watchedPrs, withoutCiWatch, type CiRead, type StartedWave } from './lib/ci-watch.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit, runGhApiRestJsonAsync } from './lib/forge-adapter/cli.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import { listCheckRunsSnapshotAsync, listWorkflowRunsForShaAsync } from './lib/forge-adapter/github-rest.ts';
import type { ForgeAdapter, ForgeCheck } from './lib/forge-adapter/types.ts';
import { readJsonFile, readJsonl } from './lib/fs.ts';
import { cancelledClearsOnLaterSkipFromConfig, ignoredChecksFromConfig, readHeadChecksAsync, requiredChecksFromConfig, unconfiguredPendingMessage, type HeadChecksOptions } from './lib/merge-gate/ci-verdict.ts';
import { installStateFile } from './lib/state-write-guard.ts';

// The CI drain of `pipeline.ci_mode: async` (`ci-pipeline.md`): one read of each own open pull request, no wait. It
// records `ci_watch` on the queue entries and prints what it found; `wave-plan.ts plan` turns that into merges and fixes.
// In `blocking` mode it asks the forge nothing and only removes the records `async` left behind.
// Exit 0 done, 1 queue write refused, 2 usage or config error.
const USAGE = 'usage: bun run scripts/ci-drain.ts [--campaign-dir <dir>]';

export type CiDrainDeps = {
  adapter: (campaignDir: string, config: { repo: string; forge?: string }) => ForgeAdapter;
  /** The checks of one exact commit, on a forge that can be asked for them (GitHub). */
  headChecks: (repo: string, sha: string, options: HeadChecksOptions) => ForgeCheck[] | Promise<ForgeCheck[]>;
  capacity: (repo: string, config: Record<string, unknown>) => { capacity: CiCapacity | null; warning: string | null } | Promise<{ capacity: CiCapacity | null; warning: string | null }>;
  now: () => string;
  /** Bounded concurrency for per-PR forge reads (defaults to `Math.min(DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit())`). */
  concurrency?: number;
};

const liveDeps: CiDrainDeps = {
  adapter: adapterForCampaign,
  headChecks: (repo, sha, options) =>
    readHeadChecksAsync(repo, sha, { listCheckRunsSnapshot: listCheckRunsSnapshotAsync, listWorkflowRunsForSha: listWorkflowRunsForShaAsync }, options),
  capacity: async (repo, config) => {
    const lanes = resolveCiCapacityConfig(config);
    if (!lanes.enabled) return { capacity: null, warning: null };
    return readCiCapacityAsync(
      repo,
      lanes,
      withDeadlineAsync((endpoint, left) => runGhApiRestJsonAsync('GET', endpoint, undefined, { timeoutMs: left }), CI_CAPACITY_DEADLINE_MS),
    );
  },
  now: () => new Date().toISOString(),
};

type Result = { code: number; out?: string; err?: string };
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const isWaveLine = (v: unknown): v is { at: string; receipt: { units: string[] } } => {
  const row = v as { at?: unknown; receipt?: { units?: unknown } } | null;
  return typeof row === 'object' && row !== null && typeof row.at === 'string' && Array.isArray(row.receipt?.units);
};

export async function run(argv: string[], deps: CiDrainDeps = liveDeps): Promise<Result> {
  const flags = parseFlags(argv);
  if (unknownFlagKeys(flags, ['campaign-dir']).length || ('campaign-dir' in flags && typeof flags['campaign-dir'] !== 'string')) return { code: 2, err: USAGE };
  const dir = path.resolve(typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  const configPath = path.join(dir, 'config.json');
  const queuePath = path.join(dir, 'queue.json');
  const readQueue = (): QueueJson => readJsonFile(queuePath, queuePath) as QueueJson;
  const writeQueue = (queue: QueueJson): Result | null => {
    const installed = installStateFile({ livePath: queuePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(queue, null, 2)}\n`, entityKey: 'issues' });
    return installed.ok ? null : { code: 1, err: `ci-drain: queue write refused: ${installed.reason}` };
  };

  let config: Record<string, unknown>;
  let options: { requiredChecks: string[]; ignoredChecks: string[]; gateWorkflows: string[]; clearsOnLaterSkip: string[] };
  let watched: Map<number, number[]>;
  try {
    config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Record<string, unknown>) : {};
    const mode = readCiMode(config);
    if (mode === 'blocking') {
      const queue: QueueJson = fs.existsSync(queuePath) ? readQueue() : {};
      const cleared = Object.values(queue.issues ?? {}).filter((i) => i.ci_watch).length;
      const refused = cleared ? writeQueue({ ...queue, issues: withoutCiWatch(queue.issues ?? {}), refreshed_at: deps.now() }) : null;
      return refused ?? { code: 0, out: JSON.stringify({ mode, cleared }) };
    }
    if (typeof config.repo !== 'string') throw new Error('config has no "repo"');
    const owner = ownerGateConfig(config);
    if (owner && 'invalid' in owner) throw new Error(owner.invalid);
    resolveCiCapacityConfig(config);
    options = {
      requiredChecks: requiredChecksFromConfig(config),
      ignoredChecks: ignoredChecksFromConfig(config),
      clearsOnLaterSkip: cancelledClearsOnLaterSkipFromConfig(config),
      gateWorkflows: [...(owner?.gate_workflow ? [owner.gate_workflow] : []), ...(owner?.gate_workflows ?? [])],
    };
    watched = watchedPrs(readQueue().issues ?? {});
  } catch (error) {
    return { code: 2, err: `ci-drain: ${messageOf(error)}` };
  }

  const repo = config.repo as string;
  const adapter = deps.adapter(dir, { repo, forge: typeof config.forge === 'string' ? config.forge : undefined });
  type PrOutcome =
    | { ok: true; pr: number; read: CiRead; unconfiguredWarning?: string }
    | { ok: false; pr: number; reason: string };
  const readPr = async (pr: number): Promise<PrOutcome> => {
    try {
      const view = await adapter.prView(pr);
      if (view.state !== 'OPEN') throw new Error(`the pull request is ${view.state}, forge sync settles it`);
      if (!view.headRefOid) throw new Error('the forge named no head commit');
      const checks = adapter.forge === 'github' ? await deps.headChecks(repo, view.headRefOid, options) : await adapter.prChecks(pr);
      // `prChecks` answers for whatever head is current, so its answer counts for this head only when the head did not move meanwhile.
      const after = adapter.forge === 'github' ? view.headRefOid : (await adapter.prView(pr)).headRefOid;
      if (after !== view.headRefOid) throw new Error(`its head moved from ${view.headRefOid} to ${after ?? 'none'} while its checks were read`);
      const { verdict, failing, pending, missing_config } = drainVerdict(checks, options);
      // Such a head never turns green by itself: say why now, not when it is `stuck`.
      const unconfiguredWarning = missing_config
        ? `ci-drain: #${pr}: ${unconfiguredPendingMessage(checks, options) ?? `${missing_config} is not configured`}`
        : undefined;
      return { ok: true, pr, read: { head: view.headRefOid, verdict, failing, pending }, unconfiguredWarning };
    } catch (error) {
      return { ok: false, pr, reason: messageOf(error) };
    }
  };
  const concurrency = deps.concurrency ?? Math.min(DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit());
  const [outcomes, ci] = await Promise.all([
    mapWithConcurrency([...watched.keys()], concurrency, readPr),
    adapter.forge === 'github'
      ? (async () => deps.capacity(repo, config))()
      : Promise.resolve({ capacity: null, warning: null }),
  ]);
  const reads = new Map<number, CiRead>();
  const unread: Array<{ pr: number; reason: string }> = [];
  const unconfigured: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.ok) {
      if (outcome.unconfiguredWarning) unconfigured.push(outcome.unconfiguredWarning);
      reads.set(outcome.pr, outcome.read);
    } else {
      unread.push({ pr: outcome.pr, reason: outcome.reason });
    }
  }

  const at = deps.now();
  const waves: StartedWave[] = readJsonl(path.join(dir, 'pace-log.jsonl'), isWaveLine).map((l) => ({ at: l.at, units: l.receipt.units }));
  // Read again: the forge reads above took time, and another writer may have changed the queue meanwhile.
  const plan = planCiDrain({ queue: readQueue(), reads, waves, now: at });
  if (plan.written) {
    const refused = writeQueue(plan.queue);
    if (refused) return refused;
  }
  const of = (state: string) => plan.rows.filter((r) => r.state === state);
  const report = { mode: 'async', at, awaiting_ci: of('awaiting-ci'), ready: of('ready'), needs_fix: of('needs-fix'), unread, ci_queue: ci.capacity };
  const warnings = [...unread.map((u) => `ci-drain: #${u.pr} not read, it keeps its last state: ${u.reason}`), ...unconfigured, ...(ci.warning ? [`ci-drain: ${ci.warning}`] : [])];
  return { code: 0, out: JSON.stringify(report), ...(warnings.length ? { err: warnings.join('\n') } : {}) };
}

if (import.meta.main) {
  const { code, out, err } = await run(process.argv.slice(2));
  if (err) console.error(err);
  if (out) console.log(out);
  process.exit(code);
}
