#!/usr/bin/env bun
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { ownsBuildOutput } from './lib/build/paths.ts';
import { ownerGateConfig } from './lib/campaign-status/owner-gate.ts';
import { DONE_STATUSES, isSameRepoKey, openIssuesOfPr } from './lib/campaign-status/queue.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { claimHolder, gitClaimStore, type ClaimHolder, type ClaimStore } from './lib/claim-ref.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import { listCheckRunsSnapshot, listWorkflowRunsForSha, listWorkflowRunsForShaAsync, viewBranchHeadSha, viewCommitSummary, type RestWorkflowRunRow } from './lib/forge-adapter/github-rest.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { readRepoMergeSettings } from './lib/forge-adapter/merge-settings.ts';
import type { ForgeAdapter, ForgeCheck, ForgePr, ForgeType, RepoMergeSettings } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { gitFailureText, gitSpawnGuard } from './lib/git-network.ts';
import { readLoops } from './lib/improvement-loop/read-loops.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { readLaneConfig } from './lib/lane.ts';
import { evaluateLand, type LandAnswer } from './lib/land/evaluate.ts';
import { forgeGates } from './lib/land/gates-forge.ts';
import { localGates, type LocalGateConfig } from './lib/land/gates-local.ts';
import { headChecks } from './lib/merge-gate/ci-verdict.ts';
import { cancelledClearsOnLaterSkipFromConfig, ignoredChecksFromConfig, requiredChecksFromConfig } from './lib/merge-gate/merge-ready-config.ts';
import type { TargetHealthReader } from './lib/merge-gate/merge-train-target.ts';
import { githubReadinessReader, prReadiness, type PrReadiness, type ReadinessGate } from './lib/merge-gate/pr-readiness.ts';
import { promotionGap } from './lib/merge-gate/review-independence.ts';
import { MERGE_MODES, type StackMergeMode } from './lib/merge-modes.ts';
import { readRecordedStackApi, type StackApiStatus } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot, MAX_OPEN_PRS, type GitResult, type OpenPrSnapshot, type SnapshotIo } from './lib/open-pr-snapshot.ts';
import { loadStagedInput } from './lib/staged-promotion-sweep.ts';
import { createGitTargetReader } from './staged-promotion-sweep.ts';

// Read-only dry run of all 13 gates of ADR-147 § 3 (`land.ts --pr <N>`).
// Merges nothing and writes no campaign state (`queue.json`, ledger, labels, comments); the
// fallback file-list reader may refresh `<campaign-dir>/pr-files-cache.json` as allowed by M1.
// Exit codes: 0 merge, 1 any other answer (wait/hold/delegate/refuse), 2 bad flags or config.

/** CLI usage string printed on flag/config errors (exit 2). */
export const USAGE =
  'Usage: bun run scripts/land.ts --pr <N> [--campaign-dir <dir>] [--repo-root <dir>] [--stacked-into <branch>]\n' +
  '  runs every gate of ADR-147 § 3 on one PR and prints one JSON answer; merges nothing and writes no campaign state\n' +
  '  exit: 0 merge, 1 wait/hold/delegate/refuse, 2 bad flags or config';

type LandConfig = LocalGateConfig & {
  repo?: unknown;
  forge?: unknown;
  target_branch?: unknown;
  merge_mode?: unknown;
  catchup?: unknown;
  decisions?: unknown;
  merge_ready?: unknown;
  release?: unknown;
};

/** Inputs to `runLand`: PR number, campaign and repository paths, and optional `--stacked-into` parent branch. */
export type LandOptions = {
  pr: number;
  campaignDir: string;
  repoRoot: string;
  stackedInto?: string | null;
};

/** Injectable I/O and forge dependencies for `runLand` (real defaults in `defaultDeps`, stubbed in tests). */
export type LandDeps = {
  now: () => number;
  adapter: ForgeAdapter;
  git: (args: string[]) => GitResult;
  diff: (targetBranch: string, head: string) => { nameStatus: string; patches: string };
  headGap: (reviewed: string, head: string) => string | null;
  claims: () => Pick<ClaimStore, 'read'> | null;
  me: ClaimHolder;
  buildOutput: boolean;
  stackApi: StackApiStatus;
  mergeSettings: () => RepoMergeSettings | null;
  readiness?: ((gate: ReadinessGate) => PrReadiness | Promise<PrReadiness>) | null;
  listWorkflowRuns?: ((sha: string) => RestWorkflowRunRow[] | Promise<RestWorkflowRunRow[]>) | null;
  targetHealthReader?: TargetHealthReader | null;
  snapshotIo?: (listOpenPrs: (limit: number) => Promise<ForgePr[]>) => SnapshotIo;
};

const runGit = (repoRoot: string, args: string[]): GitResult => {
  const r = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, ...gitSpawnGuard(args) });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: gitFailureText(r) };
};

const ensureRefsFetched = (
  git: (args: string[]) => GitResult,
  pr: number,
  targetBranch: string,
  head: string,
): void => {
  const hasHead = git(['cat-file', '-e', `${head}^{commit}`]).code === 0;
  const hasBase = git(['rev-parse', '--verify', '--quiet', `origin/${targetBranch}^{commit}`]).code === 0;
  if (hasHead && hasBase) return;
  git([
    'fetch',
    '--no-tags',
    '--quiet',
    'origin',
    `+refs/pull/${pr}/head:refs/blackhole/pr/${pr}`,
    `+refs/heads/${targetBranch}:refs/remotes/origin/${targetBranch}`,
  ]);
};

const readDiff = (repoRoot: string, targetBranch: string, head: string): { nameStatus: string; patches: string } => {
  const baseRef = `origin/${targetBranch}`;
  const ns = runGit(repoRoot, ['diff', '--name-status', `${baseRef}...${head}`]);
  if (ns.code !== 0) throw new Error(`git diff --name-status failed: ${ns.stderr || `exit ${ns.code}`}`);
  const patches = runGit(repoRoot, ['diff', `${baseRef}...${head}`]);
  if (patches.code !== 0) throw new Error(`git diff failed: ${patches.stderr || `exit ${patches.code}`}`);
  return { nameStatus: ns.stdout, patches: patches.stdout };
};

const parseConfig = (campaignDir: string): { config: LandConfig; repo: string; configuredForge?: ForgeType; targetBranch: string; mode: StackMergeMode } => {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error(`missing config: ${configPath}`);
  const config = readJsonFile(configPath, configPath) as LandConfig;
  if (typeof config.repo !== 'string' || !config.repo.includes('/')) throw new Error('config.repo <owner/name> is required');
  if (typeof config.merge_mode !== 'string' || !(MERGE_MODES as readonly string[]).includes(config.merge_mode)) {
    throw new Error(`config.merge_mode must be one of ${MERGE_MODES.join(', ')}`);
  }
  const configuredForge: ForgeType | undefined =
    config.forge === 'github' || config.forge === 'gitea' || config.forge === 'gitlab' ? config.forge : undefined;
  const targetBranch = typeof config.target_branch === 'string' && config.target_branch.trim() !== '' ? config.target_branch.trim() : 'main';
  return { config, repo: config.repo, configuredForge, targetBranch, mode: config.merge_mode as StackMergeMode };
};

const defaultDeps = (opts: LandOptions, parsed: ReturnType<typeof parseConfig>): LandDeps => {
  const { config, repo, configuredForge } = parsed;
  const { lane } = readLaneConfig(config);
  const adapter = adapterForCampaign(opts.campaignDir, { repo, ...(configuredForge ? { forge: configuredForge } : {}) }, {
    createAdapter: (cfg) => createForgeAdapter({ ...cfg, checkout: opts.repoRoot }),
  });
  const forge: ForgeType = adapter.forge;
  const stackApi = readRecordedStackApi(opts.campaignDir);
  const git = (args: string[]) => runGit(opts.repoRoot, args);
  let fetched = false;
  const ensureFetched = (targetBranch: string, head: string): void => {
    if (fetched) return;
    fetched = true;
    ensureRefsFetched(git, opts.pr, targetBranch, head);
  };
  return {
    now: () => Date.now(),
    adapter,
    git,
    diff: (targetBranch, head) => {
      ensureFetched(targetBranch, head);
      return readDiff(opts.repoRoot, targetBranch, head);
    },
    headGap: (reviewed, head) => {
      ensureFetched(parsed.targetBranch, head);
      return promotionGap(opts.repoRoot, reviewed, head);
    },
    claims: () => gitClaimStore(opts.repoRoot),
    me: claimHolder(opts.campaignDir, resolveInitiativeLane(lane)),
    buildOutput: ownsBuildOutput(opts.repoRoot),
    stackApi,
    mergeSettings: () => readRepoMergeSettings(forge, repo, opts.repoRoot),
    readiness:
      forge === 'github'
        ? (gate) => prReadiness({ repo, pr: opts.pr, gate }, githubReadinessReader)
        : null,
    listWorkflowRuns: forge === 'github' ? (sha) => listWorkflowRunsForShaAsync(repo, sha) : null,
    targetHealthReader:
      forge === 'github'
        ? { viewBranchHeadSha, listCheckRunsSnapshot, listWorkflowRunsForSha, viewCommitSummary }
        : null,
  };
};

/** Default production dependencies for `runLand` (exported for wiring tests without network I/O). */
export const defaultLandDeps = (opts: LandOptions): LandDeps => {
  const campaignDir = path.resolve(opts.campaignDir);
  const repoRoot = path.resolve(opts.repoRoot);
  return defaultDeps({ ...opts, campaignDir, repoRoot }, parseConfig(campaignDir));
};

/** Runs every gate of ADR-147 § 3 on one PR and returns the JSON answer. Read-only. */
export async function runLand(opts: LandOptions, depsOverride?: Partial<LandDeps>): Promise<LandAnswer> {
  const campaignDir = path.resolve(opts.campaignDir);
  const repoRoot = path.resolve(opts.repoRoot);
  const parsed = parseConfig(campaignDir);
  const deps: LandDeps = { ...defaultDeps({ ...opts, campaignDir, repoRoot }, parsed), ...depsOverride };
  const { config, repo, targetBranch, mode } = parsed;
  const forge: ForgeType = deps.adapter.forge;
  const { lane } = readLaneConfig(config);

  const queuePath = path.join(campaignDir, 'queue.json');
  const readQueue = (): QueueJson => readJsonFile(queuePath, 'queue.json') as QueueJson;
  let cachedQueue: QueueJson | undefined;
  const queue = (): QueueJson => (cachedQueue ??= readQueue());

  let issues: number[] = [];
  try {
    const map = queue().issues ?? {};
    const members = openIssuesOfPr(map, opts.pr);
    const folded = Object.keys(map)
      .filter((key) => isSameRepoKey(key) && map[key]!.folded_into === opts.pr && !DONE_STATUSES.includes(map[key]!.status ?? ''))
      .map(Number)
      .filter((n) => !members.includes(n));
    issues = [...members, ...folded].sort((a, b) => a - b);
  } catch {
    issues = [];
  }

  // Share one open-PR list call across local gate 1 and the open-PR snapshot (gates 4 and 7).
  let openPromise: Promise<ForgePr[]> | undefined;
  const openPrs = (): Promise<ForgePr[]> => (openPromise ??= deps.adapter.prList({ state: 'open', limit: MAX_OPEN_PRS + 1 }));

  let snapshotPromise: Promise<OpenPrSnapshot> | undefined;
  const snapshot = (): Promise<OpenPrSnapshot> => {
    if (!snapshotPromise) {
      const baseIo = deps.snapshotIo
        ? deps.snapshotIo(() => openPrs())
        : {
            ...adapterSnapshotIo(deps.adapter, repoRoot, path.join(campaignDir, 'pr-files-cache.json'), deps.stackApi),
            listOpenPrs: () => openPrs(),
            git: deps.git,
          };
      snapshotPromise = buildOpenPrSnapshot(baseIo);
    }
    return snapshotPromise;
  };

  const owner = ownerGateConfig(config);
  const validOwner = owner && !('invalid' in owner) ? owner : null;
  const gateWorkflows = validOwner
    ? [...(validOwner.gate_workflow ? [validOwner.gate_workflow] : []), ...(validOwner.gate_workflows ?? [])]
    : [];
  const hasReadinessGate = Boolean(validOwner && (validOwner.gate_workflow || validOwner.gate_workflows?.[0]));

  return evaluateLand({
    pr: opts.pr,
    mode,
    issues,
    readPr: () => deps.adapter.prView(opts.pr),
    gatesOf: (pr, head) => {
      const targetReader = createGitTargetReader(repoRoot, head, (args) => {
        const r = deps.git(args);
        return { status: r.code, stdout: r.stdout };
      });
      const local = localGates({
        pr,
        head,
        mode,
        lane,
        stackedInto: opts.stackedInto,
        now: deps.now(),
        config,
        queue,
        decisions: () => readDecisions(campaignDir, true),
        loops: () => readLoops(repoRoot).loops,
        ledger: () => readJsonFile(path.join(campaignDir, 'findings-ledger.json'), 'findings-ledger.json'),
        open: () => openPrs(),
        diff: () => deps.diff(targetBranch, head),
        headGap: (reviewed, h) => deps.headGap(reviewed, h),
        staged: (issue) => ({ ...loadStagedInput(campaignDir, String(issue)), ...targetReader, repoRoot }),
        claims: () => deps.claims(),
        me: deps.me,
      });
      const forgeList = forgeGates({
        pr,
        head,
        mode,
        targetBranch,
        stackedInto: opts.stackedInto,
        repo,
        forge,
        repoRoot,
        queuePath,
        buildOutput: deps.buildOutput,
        stackApi: deps.stackApi,
        config,
        queue,
        snapshot,
        git: deps.git,
        mergeSettings: () => deps.mergeSettings(),
        readChecks: async (): Promise<ForgeCheck[]> => {
          const checks = await deps.adapter.prChecks(opts.pr);
          if (forge !== 'github' || !deps.listWorkflowRuns || !checks.some((c) => c.conclusion === 'CANCELLED')) {
            return checks;
          }
          const requiredChecks = requiredChecksFromConfig(config);
          const clearsOnLaterSkip = cancelledClearsOnLaterSkipFromConfig(config);
          let runs: RestWorkflowRunRow[];
          try {
            runs = await deps.listWorkflowRuns(head);
          } catch (error) {
            console.error(
              `land: workflow-runs read failed (${error instanceof Error ? error.message : String(error)}); every check run is judged on its own`,
            );
            return checks;
          }
          return headChecks(checks, { workflow_runs: runs }, { requiredChecks, gateWorkflows, clearsOnLaterSkip });
        },
        recheckPrHead: async () => (await deps.adapter.prView(opts.pr)).headRefOid,
        readiness:
          hasReadinessGate && deps.readiness
            ? () =>
                deps.readiness!({
                  ...validOwner!,
                  gate_workflow: (validOwner!.gate_workflow ?? validOwner!.gate_workflows![0])!,
                  ignored_checks: ignoredChecksFromConfig(config),
                  cancelled_clears_on_later_skip: cancelledClearsOnLaterSkipFromConfig(config),
                })
            : null,
        targetHealthReader: deps.targetHealthReader,
      });
      return [...local, ...forgeList];
    },
  });
}

/** Injectable I/O hooks for `main` (stdout, stderr, and `runLand` invocation). */
export type MainIo = {
  runLand: (opts: LandOptions) => Promise<LandAnswer>;
  write: (line: string) => void;
  error: (line: string) => void;
};

const realIo: MainIo = {
  runLand: (opts) => runLand(opts),
  write: (line) => console.log(line),
  error: (line) => console.error(line),
};

/** CLI entry point for `scripts/land.ts`; returns 0 on `merge`, 1 on any other answer, 2 on usage/config errors. */
export const main = async (argv: string[], io: MainIo = realIo): Promise<number> => {
  const flags = parseFlags(argv);
  if (unknownFlagKeys(flags, ['pr', 'campaign-dir', 'repo-root', 'stacked-into']).length > 0) {
    io.error(USAGE);
    return 2;
  }
  const { pr, 'campaign-dir': rawCampaignDir, 'repo-root': rawRepoRoot, 'stacked-into': rawStackedInto } = flags;
  if (typeof pr !== 'string' || !/^[1-9]\d*$/.test(pr)) {
    io.error(USAGE);
    return 2;
  }
  if (rawCampaignDir !== undefined && (typeof rawCampaignDir !== 'string' || rawCampaignDir.trim() === '')) {
    io.error(USAGE);
    return 2;
  }
  if (rawRepoRoot !== undefined && (typeof rawRepoRoot !== 'string' || rawRepoRoot.trim() === '')) {
    io.error(USAGE);
    return 2;
  }
  if (rawStackedInto !== undefined && (typeof rawStackedInto !== 'string' || rawStackedInto.trim() === '')) {
    io.error(USAGE);
    return 2;
  }

  const repoRoot = rawRepoRoot ?? process.cwd();
  const campaignDir = rawCampaignDir ?? path.join(repoRoot, '.blackhole');
  try {
    const answer = await io.runLand({
      pr: Number(pr),
      campaignDir,
      repoRoot,
      stackedInto: rawStackedInto ?? null,
    });
    io.write(JSON.stringify(answer));
    return answer.answer === 'merge' ? 0 : 1;
  } catch (error) {
    io.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
};

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
