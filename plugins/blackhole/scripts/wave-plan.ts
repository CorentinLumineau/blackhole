import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, flagValues, parseFlags, unknownFlagKeys, validateFlagShape } from './lib/argv-flags.ts';
import { ownerHoldLabelsOf } from './lib/campaign-status/blocked-classes.ts';
import { DONE_STATUSES } from './lib/campaign-status/queue.ts';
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
import { readPrSizing, type PrSizing } from './lib/pr-sizing.ts';
import { labelClaims, peerClaims } from './lib/peer-campaigns.ts';
import { claimHolder, gitClaimStore, isClaimAbandoned } from './lib/claim-ref.ts';
import { claimView } from './lib/claim-sync.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { LANE_NAME, ownLanes, readLaneConfig } from './lib/lane.ts';
import { detectForCampaign, ensureHeartbeatForCampaign, ownViewForCampaign, sameCampaignDir } from './peer-campaigns.ts';
import { campaignDispatchEvaluator } from './lib/route-artifacts.ts';
import { countTasks, measurePlan, type PlanMeasure } from './lib/unit-size.ts';
import { extractSection } from './lib/member-criteria.ts';
import type { Proposal, SizeContext } from './lib/wave-plan.ts';

// Prints the next wave as JSON: merge actions, then drain, continuing and new units in Pareto order
// (`planWave`, `queue-dag.md` § Scheduling algorithm). Read-only on queue state; `--write` also saves
// the plan to `wave-plan.json` beside the first campaign's queue, a per-machine scratch signal.
// An active initiative that broke one of its `stop_rules` is planned as `paused`: its issues get no worker. The next forge sync records it.
// `--record-milestones` appends the plan's initiative-milestone drops to each queue's `initiatives` through the
// state write guard; exit 1 when the guard refuses and the queue stays as it was, or when `plan` cannot read
// the queue or the recorded worker cap (`run-context.json`).
// `check-batch` is the drain-first gate for a fan-out built any other way: exit 1 when the batch holds
// new issues while a spawnable drain item (own open PR that needs a worker) is left out (`checkBatch`).
// `check --proposal` is the spawn gate (V-WAVE-01, `checkProposal` R1-R6): exit 0 writes the receipt
// `wave-receipt.json` into every covered campaign dir, exit 1 prints the expected plan, exit 3 means
// the queue, campaign config, recorded worker cap or a gate verdict could not be read (never read as clear), exit 2 is a usage error.

const USAGE =
  'Usage: bun run scripts/wave-plan.ts plan [--write] [--catchup] [--lane <name>] [--campaign-dir <dir>]... [--pace <json|file>] [--usage <json|file>] [--resource <json|file>] [--gh-budget <json|file>] [--parallel-max <n>] [--record-milestones]\n       bun run scripts/wave-plan.ts check-batch <n,n,...> [--light-only] [--lane <name>] [--campaign-dir <dir>]\n       bun run scripts/wave-plan.ts check --proposal <json|file> [--catchup] [--lane <name>] [--campaign-dir <dir>]... --pace <json|file> --usage <json|file> [--resource <json|file>] [--gh-budget <json|file>] [--parallel-max <n>] [--no-pace-log]';

const fail = (code: number, message: string): never => {
  console.error(message);
  return process.exit(code);
};

const usageFail = (message: string): never => fail(2, `${message}\n${USAGE}`);

const jsonFlag = (value: string | true | undefined, name: string, readFailCode: number): unknown => {
  if (value === undefined) return null;
  if (typeof value !== 'string') return fail(2, `--${name} needs a JSON value or a file path\n${USAGE}`);
  if (!value.trimStart().startsWith('{')) {
    try {
      return readJsonFile(value, value);
    } catch (error) {
      return fail(readFailCode, `wave-plan: cannot read --${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    return JSON.parse(value);
  } catch {
    return fail(2, `--${name} is not valid JSON\n${USAGE}`);
  }
};

/** A gate flag's verdict, or null when not given; an unreadable file exits `readFailCode`, and a value that is not that gate's own verdict exits 2. */
const gateFlag = <T>(flags: ReturnType<typeof parseFlags>, name: string, isVerdict: (value: unknown) => boolean, readFailCode: number): T | null => {
  const value = jsonFlag(flags[name], name, readFailCode);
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

type Config = { repo?: string; parallel_max?: number; scaling?: unknown; incident_mode?: unknown; wave_scheduling?: { hot_files_max_one_per_wave?: string[] }; default_touch_paths?: string[]; decisions?: unknown; catchup?: unknown };

function readQueue(dir: string, failCode: number): QueueJson {
  const queuePath = path.join(dir, 'queue.json');
  if (!fs.existsSync(queuePath)) return fail(failCode, `wave-plan: no queue at ${queuePath}`);
  try {
    const parsed = readJsonFile(queuePath, queuePath);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fail(failCode, `wave-plan: cannot read the queue: ${queuePath}: expected a JSON object`);
    }
    return parsed as QueueJson;
  } catch (error) {
    return fail(failCode, `wave-plan: cannot read the queue: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function readConfig(dir: string, failCode: number): Config {
  const configPath = path.join(dir, 'config.json');
  if (!fs.existsSync(configPath)) return {};
  try {
    const parsed = readJsonFile(configPath, configPath);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fail(failCode, `wave-plan: cannot read the config: ${configPath}: expected a JSON object`);
    }
    return parsed as Config;
  } catch (error) {
    return fail(failCode, `wave-plan: cannot read the config: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The issues as this campaign's `pipeline.ci_mode` plans them; a malformed block is a usage error. */
function issuesOf(queue: QueueJson, config: Config): Record<string, QueueIssue> {
  try {
    return readCiMode(config as Record<string, unknown>) === 'async' ? queue.issues ?? {} : withoutCiWatch(queue.issues ?? {});
  } catch (error) {
    return fail(2, `wave-plan: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const PLAN_VALUE_FLAGS = ['campaign-dir', 'lane', 'pace', 'usage', 'resource', 'gh-budget', 'parallel-max'] as const;
const PLAN_BOOLEAN_FLAGS = ['write', 'catchup', 'record-milestones'] as const;
const PLAN_FLAGS = [...PLAN_VALUE_FLAGS, ...PLAN_BOOLEAN_FLAGS];
const CHECK_VALUE_FLAGS = [...PLAN_VALUE_FLAGS, 'proposal'] as const;
const CHECK_BOOLEAN_FLAGS = ['catchup', 'no-pace-log'] as const;
const CHECK_BATCH_VALUE_FLAGS = ['campaign-dir', 'lane'] as const;
const CHECK_BATCH_BOOLEAN_FLAGS = ['light-only'] as const;

function checkBatchMain(argv: string[]): void {
  const list = argv[1] ?? '';
  const flagArgs = argv.slice(2);
  const flags = parseFlags(flagArgs);
  const unknown = unknownFlagKeys(flags, [...CHECK_BATCH_VALUE_FLAGS, ...CHECK_BATCH_BOOLEAN_FLAGS]);
  const proposed = list.split(',').filter(Boolean).map(Number);
  if (unknown.length || list.startsWith('--') || !proposed.length || proposed.some((n) => !Number.isInteger(n) || n < 1)) {
    fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}` : `Invalid batch: ${list}`}\n${USAGE}`);
  }
  const shapeError = validateFlagShape(flagArgs, {
    valueFlags: CHECK_BATCH_VALUE_FLAGS,
    booleanFlags: CHECK_BATCH_BOOLEAN_FLAGS,
  });
  if (shapeError) usageFail(shapeError);
  const lightOnly = booleanFlag(flags, 'light-only', usageFail);
  const dir = path.resolve(process.cwd(), typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  const queue = readQueue(dir, 1);
  const config = readConfig(dir, 1);
  const peer = peerView(dir, queue.issues ?? {}, config, laneOf(flags, config));
  const issues = heldQueue(dir, { ...queue, issues: releaseOwnSessionHolds(issuesOf(queue, config), peer.own) }, 1).issues ?? {};
  const r = checkBatch(issues, proposed, lightOnly, peer.claims);
  if (!r.ok) {
    fail(1, `wave-plan: drain first. The batch holds new issue(s) ${r.offenders.map((n) => `#${n}`).join(', ')} while spawnable drain item(s) ${r.skipped.map((n) => `#${n}`).join(', ')} are left out.`);
  }
  console.log(JSON.stringify(proposed));
}

/** The `pr_sizing` block of a campaign's config; a malformed block is a usage error. The budgets of a wave are the first campaign's. */
function sizingOf(config: Config): PrSizing {
  try {
    return readPrSizing(config as Record<string, unknown>);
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

/** The `planWave` input from the campaign dirs and gate flags; a missing or unreadable queue, config, `run-context.json`, or gate verdict file exits `noQueueCode`. `proposed` are the unit ids of a wave being checked: a log line of that same wave is not an earlier turn of its repos. */
async function loadInput(argv: string[], flags: ReturnType<typeof parseFlags>, noQueueCode: number, proposed: string[] = []) {
  // `check-batch` starts without these three.
  const { incidentArmed, parallelMaxOf } = await import('./lib/campaign-status/budget.ts');
  const { isGhBudgetVerdict, isPaceVerdict, isResourceVerdict, isUsageRecordVerdict, readLastServed, readPreviousScale } = await import('./lib/pace-log.ts');
  const { capWorkersByRoute, readRecordedWorkerCap } = await import('./lib/run-context.ts');
  const catchupFlag = booleanFlag(flags, 'catchup', usageFail);
  let parallelFlag: number | null = null;
  if (flags['parallel-max'] !== undefined) {
    if (typeof flags['parallel-max'] !== 'string' || flags['parallel-max'].trim() === '') {
      usageFail('--parallel-max must be a positive integer');
    }
    parallelFlag = Number(flags['parallel-max']);
    if (!Number.isInteger(parallelFlag) || parallelFlag < 1) {
      usageFail('--parallel-max must be a positive integer');
    }
  }
  const dirs = flagValues(argv, 'campaign-dir').map((d) => path.resolve(process.cwd(), d));
  if (dirs.length === 0) dirs.push(path.resolve(process.cwd(), '.blackhole'));

  const dirOf = new Map<string, string>();
  const configs = dirs.map((dir) => readConfig(dir, noQueueCode));
  const baseOf = (dir: string, config: Config): string => config.repo ?? path.basename(path.dirname(dir));
  const baseCount = new Map<string, number>();
  for (let i = 0; i < dirs.length; i++) {
    const base = baseOf(dirs[i], configs[i]);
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
  const campaigns: WaveInput['campaigns'] = dirs.map((dir, i) => {
    const config = configs[i];
    const queue = readQueue(dir, noQueueCode);
    const base = baseOf(dir, config);
    // Every dir of a shared repo name is qualified, so a bare `repo#N` unit key is never ambiguous between two dirs.
    const repo = (baseCount.get(base) ?? 0) > 1 ? `${base}@${dir}` : base;
    dirOf.set(repo, dir);
    const peer = peerView(dir, queue.issues ?? {}, config, laneOf(flags, config));
    // Released before the holds are added: a hold note behind a session note would keep the session note from being recognised.
    const held = heldQueue(dir, { ...queue, issues: releaseOwnSessionHolds(issuesOf(queue, config), peer.own) }, noQueueCode);
    const issues = held.issues ?? {};
    // The strict read of the decisions already passed in `heldQueue`.
    const isHeld = answeredPrHolds(issues, readDecisions(dir));
    const mergedPrs = new Set(Object.values(issues).flatMap((i) => (i.status === 'merged' && typeof i.pr === 'number' ? [i.pr] : [])));
    const openAgentPrs = Array.isArray(queue.open_agent_prs)
      ? queue.open_agent_prs
          .filter((p) => typeof p?.number === 'number' && !mergedPrs.has(p.number) && !(p.draft === true && isHeld(p.number)))
          .map((p) => p.number)
      : undefined;
    return {
      repo,
      issues,
      ...(Object.keys(peer.claims).length ? { peerClaims: peer.claims } : {}),
      ...(peer.otherHolders.length ? { otherHolders: peer.otherHolders } : {}),
      userQueueOrder: queue.user_queue_order ?? [],
      hotFiles: config.wave_scheduling?.hot_files_max_one_per_wave ?? [],
      ownerGateLabel: ownerHoldLabelsOf(config),
      openPrCap: openPrCapOf(config),
      ...(openAgentPrs !== undefined ? { openAgentPrs } : {}),
      heldPrs: Object.values(issues).flatMap((i) =>
        !DONE_STATUSES.includes(i.status ?? '') && typeof i.pr === 'number' && i.pr_facts?.draft === true && isHeld(i.pr) ? [i.pr] : [],
      ),
      ...(config.default_touch_paths ? { defaultTouchPaths: config.default_touch_paths } : {}),
      soloPaths: sizingOf(config).solo_paths,
      ...(served.has(repo) ? { lastServed: served.get(repo) } : {}),
      ...(held.initiatives ? { initiatives: held.initiatives } : {}),
    };
  });
  const usage = gateFlag<NonNullable<WaveInput['usage']>>(flags, 'usage', isUsageRecordVerdict, noQueueCode);
  const isCatchup = catchupFlag || (usage !== null && typeof (usage as { floor_pct?: unknown }).floor_pct === 'number');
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
  const evaluatorOf = new Map([...dirOf].map(([repo, dir]) => [repo, campaignDispatchEvaluator(dir)]));
  const input: WaveInput = {
    campaigns,
    parallelMax,
    scaling,
    ceiling: ceilings.sort((a, b) => a.workers - b.workers)[0] ?? null,
    previousScale: readPreviousScale(path.join(dirs[0], 'pace-log.jsonl'), Date.now()),
    pace: gateFlag<NonNullable<WaveInput['pace']>>(flags, 'pace', isPaceVerdict, noQueueCode),
    usage,
    resource: gateFlag<NonNullable<WaveInput['resource']>>(flags, 'resource', isResourceVerdict, noQueueCode),
    ghBudget: gateFlag<NonNullable<WaveInput['ghBudget']>>(flags, 'gh-budget', isGhBudgetVerdict, noQueueCode),
    sizing: sizingOf(configs[0]),
    verdictFor: (repo, issue) => evaluatorOf.get(repo)!(issue),
  };
  return { input, dirs, dirOf, configs };
}

/** R6's context: the budgets of the first campaign's config, and the measured plan of each implement (or step-omitted) unit whose plan file exists; `checkUnitSize` gates on the resolved step. */
function sizeContext(proposal: Proposal, dirOf: Map<string, string>, configs: Config[]): SizeContext {
  const sizing = sizingOf(configs[0]);
  const plans: Record<string, PlanMeasure> = {};
  for (const u of proposal.units) {
    if (u.step !== undefined && u.step !== 'implement') continue;
    const sep = u.id.lastIndexOf('#');
    if (sep < 0) continue;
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
  const flagArgs = argv.slice(1);
  const flags = parseFlags(flagArgs);
  const unknown = unknownFlagKeys(flags, [...CHECK_VALUE_FLAGS, ...CHECK_BOOLEAN_FLAGS]);
  if (argv[0] !== 'check' || unknown.length || flags.proposal === undefined) {
    fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}\n` : ''}${USAGE}`);
  }
  const shapeError = validateFlagShape(flagArgs, {
    valueFlags: CHECK_VALUE_FLAGS,
    booleanFlags: CHECK_BOOLEAN_FLAGS,
  });
  if (shapeError) usageFail(shapeError);
  const noPaceLog = booleanFlag(flags, 'no-pace-log', usageFail);
  const proposal = jsonFlag(flags.proposal, 'proposal', 2) as Proposal | null;
  if (!proposal || !Array.isArray(proposal.units)) fail(2, `--proposal needs {"units":[{"id","step","chain"}],"actions":[],"skips":[]}\n${USAGE}`);
  const { input, dirs, dirOf, configs } = await loadInput(argv, flags, 3, proposal!.units.map((u) => u.id));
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
  if (!noPaceLog && isPaceVerdict(input.pace)) {
    const record = buildPaceRecord(
      Math.floor(now.getTime() / 1000),
      receipt.units.length,
      input.pace,
      isResourceVerdict(input.resource) ? input.resource : null,
      isUsageRecordVerdict(input.usage) ? input.usage : null,
      receipt,
      input.ghBudget ?? null,
      result.expected.scale,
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
    const queue = readQueue(dir, 1);
    const next = { ...queue, refreshed_at: at, initiatives: applyMilestoneDrops(queue.initiatives ?? {}, mine, at, queue.issues ?? {}) };
    const result = installStateFile({ livePath, archiveDir: path.join(dir, 'archive'), content: `${JSON.stringify(next, null, 2)}\n`, entityKey: 'issues' });
    if (!result.ok) fail(1, `wave-plan: queue write refused: ${result.reason}`);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === 'check-batch') return checkBatchMain(argv);
  if (argv[0] === 'check') return checkMain(argv);
  const flagArgs = argv.slice(1);
  const flags = parseFlags(flagArgs);
  const unknown = unknownFlagKeys(flags, PLAN_FLAGS);
  if (argv[0] !== 'plan' || unknown.length) fail(2, `${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}\n` : ''}${USAGE}`);
  const shapeError = validateFlagShape(flagArgs, {
    valueFlags: PLAN_VALUE_FLAGS,
    booleanFlags: PLAN_BOOLEAN_FLAGS,
  });
  if (shapeError) usageFail(shapeError);
  const shouldRecordMilestones = booleanFlag(flags, 'record-milestones', usageFail);
  const shouldWrite = booleanFlag(flags, 'write', usageFail);
  const { input, dirs, dirOf } = await loadInput(argv, flags, 1);
  const plan = planWave(input);
  if (plan.missingGates.length) {
    fail(2, `wave-plan: a heavy step is a candidate, so the gate verdicts are required; missing ${plan.missingGates.map((g) => `--${g}`).join(', ')}\n${USAGE}`);
  }
  for (const h of plan.held) console.error(`held ${h.id}: ${h.reason}${h.detail ? ` (${h.detail.join('; ')})` : ''}`);
  if (shouldRecordMilestones) recordMilestones(plan.milestoneDrops ?? [], dirOf);
  if (shouldWrite) writeJsonAtomic(path.join(dirs[0], 'wave-plan.json'), plan);
  console.log(JSON.stringify(plan));
}

if (import.meta.main) await main();
