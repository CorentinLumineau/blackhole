import * as fs from 'fs';
import * as path from 'path';
import { assertBoundary } from './lib/boundary.ts';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { ownerGateHoldLabelOf } from './lib/campaign-status/blocked-classes.ts';
import type { QueueIssue, QueueJson } from './lib/campaign-status/types.ts';
import { readDecisions, writeJsonAtomic } from './lib/campaign-status/record.ts';
import { answeredPrHolds, withAnsweredHolds } from './lib/owner-hold.ts';
import { currentPauses } from './lib/initiative-pauses.ts';
import { readJsonFile } from './lib/fs.ts';
import { withApprovedDesigns } from './lib/design-approval.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { applyMilestoneDrops } from './lib/wave-group.ts';
import { readScaling, type ScaleInput } from './lib/scale.ts';
import { checkBatch, planWave, releaseOwnSessionHolds, type WaveInput } from './lib/pareto-order.ts';
import { readMaxOpenAgentPrs } from './lib/open-pr-cap.ts';
import { readCiMode, withoutCiWatch } from './lib/ci-watch.ts';
import { readOrchestratorSession, type OrchestratorSession } from './lib/orchestrator-session.ts';
import { readPrSizing, type PrSizing } from './lib/pr-sizing.ts';
import { labelClaims, peerClaims } from './lib/peer-campaigns.ts';
import { claimHolder, gitClaimStore, isClaimAbandoned } from './lib/claim-ref.ts';
import { claimView } from './lib/claim-sync.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { LANE_NAME, ownLanes, readLaneConfig } from './lib/lane.ts';
import { detectForCampaign, ensureHeartbeatForCampaign, ownViewForCampaign, sameCampaignDir } from './peer-campaigns.ts';
import { evaluateCampaignDispatch } from './lib/route-artifacts.ts';
import { countTasks, measurePlan, type PlanMeasure } from './lib/unit-size.ts';
import { extractSection } from './lib/member-criteria.ts';
import type { Basis } from './lib/optimizer.ts';
import type { Proposal, SizeContext } from './lib/wave-plan.ts';

// Prints the next wave as JSON: merge actions, then drain, continuing and new units in Pareto order
// (`planWave`, `queue-dag.md` § Scheduling algorithm). Read-only on queue state; `--write` also saves
// the plan to `wave-plan.json` beside the first campaign's queue, a per-machine scratch signal.
// An active initiative that broke one of its `stop_rules` is planned as `paused`: its issues get no worker. The next forge sync records it.
// `--record-milestones` appends the plan's initiative-milestone drops to each queue's `initiatives` through the
// state write guard; exit 1 when the guard refuses and the queue stays as it was, or when `plan` cannot read
// the queue or the recorded worker cap (`run-context.json`).
// With `optimizer.enabled` both `plan` and `check` plan from a tightened input (`tightenWave`), and the plan carries `optimizer`: why
// these lots, this many and of this size (`optimizer.md`).
// `check-batch` is the drain-first gate for a fan-out built any other way: exit 1 when the batch holds
// new issues while a spawnable drain item (own open PR that needs a worker) is left out (`checkBatch`).
// `check --proposal` is the spawn gate (V-WAVE-01, `checkProposal` R1-R6): exit 0 writes the receipt
// `wave-receipt.json` into every covered campaign dir, exit 1 prints the expected plan, exit 3 means
// the queue, the recorded worker cap or a gate verdict could not be read (never read as clear), exit 2 is a usage error.

const USAGE =
  'Usage: bun run scripts/wave-plan.ts plan [--write] [--catchup] [--lane <name>] [--campaign-dir <dir>]... [--pace <json|file>] [--usage <json|file>] [--resource <json|file>] [--gh-budget <json|file>] [--parallel-max <n>] [--record-milestones]\n       bun run scripts/wave-plan.ts check-batch <n,n,...> [--light-only] [--lane <name>] [--campaign-dir <dir>]\n       bun run scripts/wave-plan.ts check --proposal <json|file> [--catchup] [--lane <name>] [--campaign-dir <dir>]... --pace <json|file> --usage <json|file> [--resource <json|file>] [--gh-budget <json|file>] [--parallel-max <n>] [--no-pace-log]';

const fail = (code: number, message: string): never => {
  console.error(message);
  return process.exit(code);
};

const jsonFlag = (value: string | true | undefined, name: string): unknown => {
  if (value === undefined) return null;
  if (typeof value !== 'string') return fail(2, `--${name} needs a JSON value or a file path\n${USAGE}`);
  if (!value.trimStart().startsWith('{')) return readJsonFile(value, value);
  try {
    return JSON.parse(value);
  } catch {
    return fail(2, `--${name} is not valid JSON\n${USAGE}`);
  }
};

/** A gate flag's verdict, or null when not given; a value that is not that gate's own verdict exits 2. */
const gateFlag = <T>(flags: ReturnType<typeof parseFlags>, name: string, isVerdict: (value: unknown) => boolean): T | null => {
  const value = jsonFlag(flags[name], name);
  if (value !== null && !isVerdict(value)) return fail(2, `--${name} needs the ${name} verdict JSON\n${USAGE}`);
  return value as T | null;
};

/**
 * The queue with answered owner holds and paused initiatives overlaid. A present-but-unreadable `owner-decisions.json`
 * fails closed here (strict read): scheduling past a hold the file may carry is the worse error, while
 * other `readDecisions` callers keep the lenient read. `failCode` is the caller's "input unreadable" exit (1 for plan and check-batch, 3 for check).
 */
function heldQueue(dir: string, queue: QueueJson, failCode: number): QueueJson {
  const { initiatives, paused, loops } = currentPauses(dir, queue);
  for (const id of paused) console.error(`paused initiative ${id}: ${initiatives[id].pause_reason}`);
  try {
    return withApprovedDesigns(dir, withAnsweredHolds(queue.initiatives ? { ...queue, initiatives } : queue, readDecisions(dir, true), loops));
  } catch (error) {
    return fail(failCode, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type Config = { [key: string]: unknown; repo?: string; parallel_max?: number; scaling?: unknown; incident_mode?: unknown; wave_scheduling?: { hot_files_max_one_per_wave?: string[] }; default_touch_paths?: string[]; decisions?: unknown; catchup?: unknown };

/** The issues as this campaign's `pipeline.ci_mode` plans them; a malformed block is a usage error. */
function issuesOf(queue: QueueJson, config: Config): Record<string, QueueIssue> {
  try {
    return readCiMode(config as Record<string, unknown>) === 'async' ? queue.issues ?? {} : withoutCiWatch(queue.issues ?? {});
  } catch (error) {
    return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Exits 2 when the boundary refuses the campaigns. Call it before a queue, a peer record or a claim ref is read. */
function requireBoundary(dirs: string[]): void {
  try {
    assertBoundary(dirs);
  } catch (error) {
    fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function checkBatchMain(argv: string[]): void {
  const lightOnly = argv.includes('--light-only');
  const rest = argv.filter((a) => a !== '--light-only');
  const flags = parseFlags(rest);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'lane']);
  const list = rest[1] ?? '';
  const proposed = list.split(',').filter(Boolean).map(Number);
  if (unknown.length || list.startsWith('--') || !proposed.length || proposed.some((n) => !Number.isInteger(n) || n < 1)) {
    fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}` : `Invalid batch: ${list}`}\n${USAGE}`);
  }
  const dir = path.resolve(process.cwd(), typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  requireBoundary([dir]);
  const queuePath = path.join(dir, 'queue.json');
  if (!fs.existsSync(queuePath)) fail(1, `wave-plan: no queue at ${queuePath}`);
  const queue = readJsonFile(queuePath, queuePath) as QueueJson;
  const configPath = path.join(dir, 'config.json');
  const config = (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as Config;
  const peer = peerView(dir, queue.issues ?? {}, config, laneOf(flags, config));
  const issues = heldQueue(dir, { ...queue, issues: releaseOwnSessionHolds(issuesOf(queue, config), peer.own) }, 1).issues ?? {};
  const r = checkBatch(issues, proposed, lightOnly, peer.claims);
  if (!r.ok) {
    fail(1, `wave-plan: drain first. The batch holds new issue(s) ${r.offenders.map((n) => `#${n}`).join(', ')} while spawnable drain item(s) ${r.skipped.map((n) => `#${n}`).join(', ')} are left out.`);
  }
  console.log(JSON.stringify(proposed));
}

const PLAN_FLAGS = ['campaign-dir', 'lane', 'write', 'pace', 'usage', 'resource', 'gh-budget', 'parallel-max', 'catchup', 'record-milestones'];

/** The `pr_sizing` block of a campaign's config; a malformed block is a usage error. The budgets of a wave are the first campaign's. */
function sizingOf(config: Config): PrSizing {
  try {
    return readPrSizing(config as Record<string, unknown>);
  } catch (error) {
    return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The `orchestrator_session` block; a malformed block is a usage error. */
function sessionOf(config: Config): OrchestratorSession {
  try {
    return readOrchestratorSession(config as Record<string, unknown>);
  } catch (error) {
    return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The lane this run works under, resolved as `claim.ts` and `forge-sync.ts` do: `--lane`, else the config's. */
function laneOf(flags: ReturnType<typeof parseFlags>, config: Config): string | null {
  if (flags.lane === undefined) return readLaneConfig(config).lane;
  if (typeof flags.lane !== 'string' || !LANE_NAME.test(flags.lane)) return fail(2, `--lane must match [a-z0-9][a-z0-9._-]*\n${USAGE}`);
  return flags.lane;
}

/**
 * What the claim refs say, in one read: the issues another holder holds, and those whose claim was left behind
 * (`isClaimAbandoned`), as by a session that stopped: the lane label it left holds nothing. Refs that cannot be read say
 * neither, so every label holds, and `claim.ts` still refuses the dispatch. A claim of this holder is its own whatever
 * lane it was taken under.
 */
function refClaims(dir: string, lane: string | null): { claims: Record<string, string>; abandoned: ReadonlySet<string>; shared: boolean } {
  const none = { claims: {}, abandoned: new Set<string>(), shared: false };
  try {
    const store = gitClaimStore(path.dirname(dir));
    if (!store) return none;
    const me = claimHolder(dir, resolveInitiativeLane(lane));
    const now = Date.now();
    const tips = [...store.read()];
    const view = claimView(new Map(tips.filter(([, tip]) => tip.record.holder !== me.holder)), me, now);
    const abandoned = new Set(tips.filter(([, tip]) => isClaimAbandoned(tip.record, me, now)).map(([n]) => String(n)));
    return { claims: view.held, abandoned, shared: view.shared };
  } catch (error) {
    console.error(`wave-plan: claim refs unreadable, every label holds: ${error instanceof Error ? error.message : String(error)}`);
    return none;
  }
}

/**
 * The claim refs other holders hold, the live peers' claims on this campaign dir, then the same-lane labels no own record claims
 * (`labelClaims`, less the abandoned ones of `refClaims`), and this session's own ids. A peer record with no `campaign_dir`
 * (an older plugin) publishes the queue-wide set, own units included, so it is not read. The registry never fails the
 * plan: an unreadable one adds no record claim and says so on stderr, and this session's own labels count as another's.
 */
function peerView(dir: string, issues: Record<string, QueueIssue>, config: Config, lane: string | null): { claims: Record<string, string>; own: string[]; otherHolders: string[] } {
  const lanes = ownLanes(lane);
  const refs = refClaims(dir, lane);
  const otherHolders = refs.shared ? Object.keys(refs.claims) : [];
  const labelHolds = (own: readonly number[]): Record<string, string> =>
    Object.fromEntries(Object.entries(labelClaims(issues, lanes, own)).filter(([n]) => !refs.abandoned.has(n)));
  try {
    const peers = (detectForCampaign(dir)?.peers ?? []).filter((p) => sameCampaignDir(p, dir));
    const own = ownViewForCampaign(dir);
    return { claims: { ...labelHolds(own.claims), ...refs.claims, ...peerClaims(peers) }, own: own.sessions, otherHolders };
  } catch (error) {
    console.error(`wave-plan: peer registry unreadable, planning without peer claims: ${error instanceof Error ? error.message : String(error)}`);
    return { claims: { ...labelHolds([]), ...refs.claims }, own: [], otherHolders };
  }
}

/** The `planWave` input from the campaign dirs and gate flags; a missing or unreadable queue, or an unreadable `run-context.json`, exits `noQueueCode`. `proposed` are the unit ids of a wave being checked: a log line of that same wave is not an earlier turn of its repos. */
async function loadInput(argv: string[], flags: ReturnType<typeof parseFlags>, noQueueCode: number, proposed: string[] = []) {
  // `check-batch` starts without these three.
  const { incidentArmed, parallelMaxOf } = await import('./lib/campaign-status/budget.ts');
  const { isGhBudgetVerdict, isPaceVerdict, isResourceVerdict, isUsageRecordVerdict, readLastServed, readPreviousScale } = await import('./lib/pace-log.ts');
  const { capWorkersByRoute, readRecordedWorkerCap } = await import('./lib/run-context.ts');
  if (flags.catchup !== undefined && flags.catchup !== true) fail(2, `--catchup takes no value\n${USAGE}`);
  const parallelFlag = flags['parallel-max'] === undefined ? null : Number(flags['parallel-max']);
  if (parallelFlag !== null && (!Number.isInteger(parallelFlag) || parallelFlag < 1)) fail(2, `--parallel-max must be a positive integer\n${USAGE}`);
  const dirs = flagValues(argv, 'campaign-dir').map((d) => path.resolve(process.cwd(), d));
  if (dirs.length === 0) dirs.push(path.resolve(process.cwd(), '.blackhole'));
  requireBoundary(dirs);

  const dirOf = new Map<string, string>();
  const configs: Config[] = [];
  const baseOf = (dir: string, config: Config): string => config.repo ?? path.basename(path.dirname(dir));
  const baseCount = new Map<string, number>();
  for (const dir of dirs) {
    const configPath = path.join(dir, 'config.json');
    const base = baseOf(dir, (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as Config);
    baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
  }
  const served = readLastServed(dirs.map((dir) => path.join(dir, 'pace-log.jsonl')), proposed);
  const openPrCapOf = (config: Config): number => {
    try {
      return readMaxOpenAgentPrs(config);
    } catch (error) {
      return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const campaigns: WaveInput['campaigns'] = dirs.map((dir) => {
    const queuePath = path.join(dir, 'queue.json');
    if (!fs.existsSync(queuePath)) fail(noQueueCode, `wave-plan: no queue at ${queuePath}`);
    const configPath = path.join(dir, 'config.json');
    const config = (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as Config;
    let queue: QueueJson;
    try {
      queue = readJsonFile(queuePath, queuePath) as QueueJson;
    } catch (error) {
      return fail(noQueueCode, `wave-plan: cannot read the queue: ${error instanceof Error ? error.message : String(error)}`);
    }
    const base = baseOf(dir, config);
    // Every dir of a shared repo name is qualified, so a bare `repo#N` unit key is never ambiguous between two dirs.
    const repo = (baseCount.get(base) ?? 0) > 1 ? `${base}@${dir}` : base;
    dirOf.set(repo, dir);
    configs.push(config);
    const peer = peerView(dir, queue.issues ?? {}, config, laneOf(flags, config));
    // Released before the holds are added: a hold note behind a session note would keep the session note from being recognised.
    const held = heldQueue(dir, { ...queue, issues: releaseOwnSessionHolds(issuesOf(queue, config), peer.own) }, noQueueCode);
    const issues = held.issues ?? {};
    // The strict read of the decisions already passed in `heldQueue`.
    const isHeld = answeredPrHolds(issues, readDecisions(dir));
    return {
      repo,
      issues,
      ...(Object.keys(peer.claims).length ? { peerClaims: peer.claims } : {}),
      ...(peer.otherHolders.length ? { otherHolders: peer.otherHolders } : {}),
      userQueueOrder: queue.user_queue_order ?? [],
      hotFiles: config.wave_scheduling?.hot_files_max_one_per_wave ?? [],
      ownerGateLabel: ownerGateHoldLabelOf(config),
      openPrCap: openPrCapOf(config),
      heldPrs: Object.values(issues).flatMap(({ pr, pr_facts }) => (typeof pr === 'number' && pr_facts?.draft === true && isHeld(pr) ? [pr] : [])),
      ...(config.default_touch_paths ? { defaultTouchPaths: config.default_touch_paths } : {}),
      soloPaths: sizingOf(config).solo_paths,
      ...(served.has(repo) ? { lastServed: served.get(repo) } : {}),
      ...(held.initiatives ? { initiatives: held.initiatives } : {}),
    };
  });
  const usage = gateFlag<NonNullable<WaveInput['usage']>>(flags, 'usage', isUsageRecordVerdict);
  const isCatchup = flags.catchup === true || (usage !== null && typeof (usage as { floor_pct?: unknown }).floor_pct === 'number');
  const requested =
    parallelFlag !== null
      ? parallelFlag
      : isCatchup && usage && typeof usage.workers === 'number'
        ? usage.workers
        : parallelMaxOf({ parallel_max: configs[0].parallel_max });
  // A checkout that cannot add worktrees (run-context.json `worker_cap`) bounds the wave whatever was requested.
  let recorded: Array<number | null>;
  try {
    recorded = dirs.map(readRecordedWorkerCap);
  } catch (error) {
    return fail(noQueueCode, `wave-plan: cannot read the recorded worker cap: ${error instanceof Error ? error.message : String(error)}`);
  }
  const caps = recorded.filter((cap): cap is number => cap !== null);
  const route = capWorkersByRoute(requested, caps.length ? Math.min(...caps) : null);
  const parallelMax = route.workers;
  let scaling: WaveInput['scaling'];
  try {
    scaling = readScaling(configs[0], requested);
  } catch (error) {
    return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Each of these bounds the wave whatever `scaling.cap` allows; the lowest is the one worth naming.
  const ceilings: NonNullable<ScaleInput['ceiling']>[] = [
    ...configs.filter(incidentArmed).map((c) => ({ workers: parallelMaxOf(c), reason: 'incident mode' })),
    ...(parallelFlag !== null ? [{ workers: parallelFlag, reason: `--parallel-max ${parallelFlag}` }] : []),
    ...(caps.length ? [{ workers: Math.min(...caps), reason: 'worktrees cannot be added in this checkout' }] : []),
  ];
  const read: WaveInput = {
    campaigns,
    parallelMax,
    scaling,
    ceiling: ceilings.sort((a, b) => a.workers - b.workers)[0] ?? null,
    previousScale: readPreviousScale(path.join(dirs[0], 'pace-log.jsonl'), Date.now()),
    pace: gateFlag<NonNullable<WaveInput['pace']>>(flags, 'pace', isPaceVerdict),
    usage,
    resource: gateFlag<NonNullable<WaveInput['resource']>>(flags, 'resource', isResourceVerdict),
    ghBudget: gateFlag<NonNullable<WaveInput['ghBudget']>>(flags, 'gh-budget', isGhBudgetVerdict),
    sizing: sizingOf(configs[0]),
    session: sessionOf(configs[0]),
    verdictFor: (repo, issue) => evaluateCampaignDispatch(dirOf.get(repo)!, issue),
  };
  let basis: Basis | null = null;
  let input = read;
  try {
    const { readOptimizer, tightenWave } = await import('./lib/optimizer.ts');
    if (readOptimizer(configs[0])) ({ input, basis } = tightenWave(read, configs.some((c) => readCiMode(c) === 'async')));
  } catch (error) {
    return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
  const own = parallelMaxOf(configs[0]);
  const configuredCap = parallelFlag === null && isCatchup && usage !== null ? (readScaling(configs[0], own)?.cap ?? own) : null;
  return { input, dirs, dirOf, configs, basis, configuredCap };
}

/** The optimizer's explanation of a plan; null while it is off. `units` are the approved ones of a checked wave. */
async function explain({ input, dirs, configs, basis, configuredCap }: Awaited<ReturnType<typeof loadInput>>, plan: ReturnType<typeof planWave>, now: Date, units = plan.units) {
  if (!basis) return null;
  const { allowedAccounts, explainWave } = await import('./lib/optimizer.ts');
  const { resolveUsageBudget } = await import('./lib/usage-budget.ts');
  const { readUsageHistory, USAGE_HISTORY_FILE } = await import('./lib/usage-history.ts');
  const { resolveStore } = await import('./lib/worker-slots.ts');
  try {
    const { account, host } = resolveStore();
    return explainWave({
      input, basis, plan, units, configuredCap,
      session: { account, host },
      accounts: allowedAccounts(configs),
      history: dirs.flatMap((dir) => readUsageHistory(path.join(dir, USAGE_HISTORY_FILE))),
      budget: resolveUsageBudget(configs[0]),
      now: Math.floor(now.getTime() / 1000),
    });
  } catch (error) {
    // The wave is planned and gated without it.
    console.error(`wave-plan: no optimizer report: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** R6's context: the budgets of the first campaign's config, and the measured plan of each implement unit whose plan file exists. */
function sizeContext(proposal: Proposal, dirOf: Map<string, string>, configs: Config[]): SizeContext {
  const sizing = sizingOf(configs[0]);
  const plans: Record<string, PlanMeasure> = {};
  for (const u of proposal.units) {
    if (u.step !== 'implement') continue;
    const sep = u.id.lastIndexOf('#');
    const dir = dirOf.get(u.id.slice(0, sep));
    const planPath = dir && path.join(dir, 'plans', `issue-${u.id.slice(sep + 1)}.md`);
    if (!planPath || !fs.existsSync(planPath)) continue;
    const text = fs.readFileSync(planPath, 'utf-8');
    plans[u.id] = measurePlan(extractSection(text, 'Touch-Paths'), countTasks(text));
  }
  return { sizing, plans };
}

async function checkMain(argv: string[]): Promise<void> {
  const { buildReceipt, checkProposal } = await import('./lib/wave-plan.ts');
  const { appendPaceLog, buildPaceRecord, isPaceVerdict, isResourceVerdict, isUsageRecordVerdict } = await import('./lib/pace-log.ts');
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, [...PLAN_FLAGS.filter((f) => f !== 'write'), 'proposal', 'no-pace-log']);
  if (argv[0] !== 'check' || unknown.length || flags.proposal === undefined) {
    fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}\n` : ''}${USAGE}`);
  }
  if (flags['no-pace-log'] !== undefined && flags['no-pace-log'] !== true) {
    fail(2, `--no-pace-log takes no value\n${USAGE}`);
  }
  const proposal = jsonFlag(flags.proposal, 'proposal') as Proposal | null;
  if (!proposal || !Array.isArray(proposal.units)) fail(2, `--proposal needs {"units":[{"id","step","chain"}],"actions":[],"skips":[]}\n${USAGE}`);
  const loaded = await loadInput(argv, flags, 3, proposal!.units.map((u) => u.id));
  const { input, dirs, dirOf, configs } = loaded;
  const result = checkProposal(input, proposal!, sizeContext(proposal!, dirOf, configs));
  if (result.expected.missingGates.length) {
    fail(3, `wave-plan: cannot check, a heavy step is a candidate and ${result.expected.missingGates.map((g) => `--${g}`).join(', ')} is missing`);
  }
  if (!result.ok) {
    for (const v of result.violations) console.error(`${v.rule}: ${v.message}`);
    console.error(`expected plan: ${JSON.stringify(result.expected)}`);
    process.exit(1);
  }
  const now = new Date();
  const receipt = buildReceipt(input, proposal!, result.expected, now.toISOString());
  for (const dir of dirs) writeJsonAtomic(path.join(dir, 'wave-receipt.json'), receipt);
  // Capture point: an accepted unit is this session's, so a peer's `wave-plan` holds it. Best effort, after the receipt.
  for (const u of receipt.units) {
    const dir = dirOf.get(u.id.slice(0, u.id.lastIndexOf('#')));
    if (dir) for (const n of u.members ?? [Number(u.id.slice(u.id.lastIndexOf('#') + 1))]) ensureHeartbeatForCampaign(dir, undefined, { claim: n });
  }
  if (flags['no-pace-log'] !== true && isPaceVerdict(input.pace)) {
    const record = buildPaceRecord(
      Math.floor(now.getTime() / 1000),
      receipt.units.length,
      input.pace,
      isResourceVerdict(input.resource) ? input.resource : null,
      isUsageRecordVerdict(input.usage) ? input.usage : null,
      receipt,
      input.ghBudget ?? null,
      result.expected.scale,
      // What the proposal skipped waits for its reason on every account.
      await explain({ ...loaded, input: { ...input, skip: [...(input.skip ?? []), ...(proposal!.skips ?? []).map((s) => s.id)] } }, result.expected, now, result.expected.units.filter((u) => receipt.units.some((r) => r.id === u.id))),
    );
    // The receipt above already approves the wave; a diagnostic log must not turn that into a refusal.
    for (const dir of dirs) {
      try {
        appendPaceLog(path.join(dir, 'pace-log.jsonl'), record);
      } catch (error) {
        console.error(`wave-plan: pace log not written in ${dir}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  console.log(JSON.stringify(receipt));
}

/** Appends the drops to the `initiatives` of each campaign's queue through the write protocol; a refusal exits 1 with the queue untouched. */
function recordMilestones(drops: NonNullable<ReturnType<typeof planWave>['milestoneDrops']>, dirOf: Map<string, string>): void {
  const at = new Date().toISOString();
  for (const [repo, dir] of dirOf) {
    const mine = drops.filter((d) => d.repo === repo);
    if (!mine.length) continue;
    const livePath = path.join(dir, 'queue.json');
    const queue = readJsonFile(livePath, livePath) as QueueJson;
    const next = { ...queue, refreshed_at: at, initiatives: applyMilestoneDrops(queue.initiatives ?? {}, mine, at, queue.issues ?? {}) };
    const result = installStateFile({ livePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(next, null, 2)}\n`, entityKey: 'issues' });
    if (!result.ok) fail(1, `wave-plan: queue write refused: ${result.reason}`);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === 'check-batch') return checkBatchMain(argv);
  if (argv[0] === 'check') return checkMain(argv);
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, PLAN_FLAGS);
  if (argv[0] !== 'plan' || unknown.length) fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}\n` : ''}${USAGE}`);
  const loaded = await loadInput(argv, flags, 1);
  const { input, dirs, dirOf } = loaded;
  const plan = planWave(input);
  if (plan.missingGates.length) {
    fail(2, `wave-plan: a heavy step is a candidate, so the gate verdicts are required; missing ${plan.missingGates.map((g) => `--${g}`).join(', ')}\n${USAGE}`);
  }
  for (const h of plan.held) console.error(`held ${h.id}: ${h.reason}${h.detail ? ` (${h.detail.join('; ')})` : ''}`);
  if (flags['record-milestones']) recordMilestones(plan.milestoneDrops ?? [], dirOf);
  const optimizer = await explain(loaded, plan, new Date());
  const printed = optimizer ? { ...plan, optimizer } : plan;
  if (flags.write) writeJsonAtomic(path.join(dirs[0], 'wave-plan.json'), printed);
  console.log(JSON.stringify(printed));
}

if (import.meta.main) await main();
