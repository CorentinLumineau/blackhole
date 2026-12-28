import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';
import {
  CONFIGURED_HOSTS,
  HOST_ADAPTERS,
  HOST_CHOICES_LIST,
  HOST_CHOICES_PIPE,
  detectHostFromAdapters,
  detectSurfaceFromAdapters,
  getHostAdapter,
  isConfiguredHost,
  type ConfiguredHost,
  type Host,
  type HostAdapter,
  type Surface,
} from './host-adapter.ts';
import type { StackApiStatus } from './native-stack.ts';

// Run context (ADR-046): what the current run can actually do, and the one routing table that
// turns it into a campaign shape. Detection reads what the environment shows; the agent adds what
// only it can see (its own tool list). Every field records which of the two it came from, so a
// resolved route can always be traced back to evidence.

export {
  CONFIGURED_HOSTS,
  HOST_ADAPTERS,
  HOST_CHOICES_LIST,
  HOST_CHOICES_PIPE,
  getHostAdapter,
  isConfiguredHost,
  type ConfiguredHost,
  type Host,
  type HostAdapter,
  type Surface,
};
export type Source = 'env' | 'probe' | 'agent' | 'derived';
export type Fact<T> = { value: T; source: Source };

/** Tools the agent reports from its own tool list. Nothing else can see them. */
export const AGENT_TOOLS = [
  'workflow', // Claude Code Workflow tool (deterministic fan-out)
  'agent', // Agent / Task subagent spawning
  'background-agents', // completion notifications for background subagents
  'ask-user-question', // Claude Code AskUserQuestion
  'ask-question', // Cursor AskQuestion / cursor/ask_question
  'ask-decision', // Claude Project decision card
  'github-mcp', // GitHub MCP tools (mcp__github__*)
  'pr-subscriptions', // PR activity events delivered into the session
  'routines', // scheduled triggers the session can create
  'usage-probe', // harness usage tool (e.g. get_usage) the agent can call for rate-limit usage
] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

export type ForgeChannel = 'gh' | 'rest' | 'mcp';
export type QuestionChannel = 'ask-decision' | 'ask-user-question' | 'ask-question' | 'chat' | 'none';

export type RunContext = {
  host: Fact<Host>;
  surface: Fact<Surface>;
  persistent_disk: Fact<boolean>;
  forge_channels: Fact<ForgeChannel[]>;
  question_channel: Fact<QuestionChannel>;
  fan_out: Fact<'workflow' | 'agent' | 'none'>;
  completion_events: Fact<boolean>;
  pr_events: Fact<boolean>;
  scheduler: Fact<'routines' | 'none'>;
  usage_probe: Fact<boolean>;
  /** Whether GitHub's REST stacked-PR API answers on this repo (ADR-078); `unknown` when no probe ran. */
  stack_api: Fact<StackApiStatus>;
  /** Whether the current checkout is a linked git worktree (`git worktree add`). */
  linked_worktree?: Fact<boolean>;
  /** Whether `git worktree add` can register a worktree from this checkout; absent when not probed. */
  worktree_add?: Fact<boolean>;
  /** Whether the reported Agent tool can give each worker its own worktree (`HostSpawnCapabilities.agentWorktreeIsolation`). */
  agent_isolation?: Fact<boolean>;
};

export type StateStore = 'local' | 'branch';
export type Pattern = 'B' | 'C' | 'C-lite' | 'P';
export type RunRoute = {
  pattern: Pattern;
  forge_channel: ForgeChannel | null;
  question_channel: QuestionChannel;
  ci_wait: 'pr-events' | 'poll';
  state_store: StateStore;
  /** Where recurring work (kaizen waves, CI re-checks) is scheduled: a host routine, or the next turn. */
  schedule: 'routine' | 'turn';
  /** Capabilities the campaign cannot start without; bootstrap refuses while non-empty. */
  missing: string[];
  /** Degradations that do not block a start, each stated once. */
  warnings: string[];
  /** The most workers this checkout can host at once; absent when only `parallel_max` and the usage gates bound them. */
  worker_cap?: number;
  /** Set when `git worktree add` is blocked but the Agent tool isolates workers: each implementer gets an Agent worktree. */
  worker_isolation?: 'agent-worktree';
};

/** `restReachable`: `gh api` reaches GitHub although `gh auth status` fails. */
export type Probes = { ghAuthenticated: boolean; restReachable?: boolean; stackApi?: StackApiStatus; linkedWorktree?: boolean; worktreeAdd?: boolean };
export type Overrides = Partial<{ host: Host; surface: Surface; persistentDisk: boolean }>;

/** True when `cwd` is inside a linked git worktree (its git-dir differs from git-common-dir). */
export const detectLinkedWorktree = (cwd: string): boolean => {
  const result = spawnSync('git', ['rev-parse', '--git-dir', '--git-common-dir'], {
    cwd,
    encoding: 'utf-8',
  });
  if (result.error || result.status !== 0) return false;
  const lines = result.stdout.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  return path.resolve(cwd, lines[0]) !== path.resolve(cwd, lines[1]);
};

/**
 * True when `git worktree add` could register a worktree from `cwd`: a directory can be created
 * under `<git-common-dir>/worktrees`. Claude Code's native sandbox write-protects the checkout's
 * `.git` admin paths, so there every per-issue worktree fails and workers can only take turns on
 * branches in one checkout. False outside a repository. The probe removes what it created.
 */
export const detectWorktreeAdd = (cwd: string): boolean => {
  const result = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf-8' });
  if (result.error || result.status !== 0) return false;
  const admin = path.join(path.resolve(cwd, result.stdout.trim()), 'worktrees');
  const existed = fs.existsSync(admin);
  const probe = path.join(admin, `.blackhole-probe-${process.pid}`);
  try {
    fs.mkdirSync(probe, { recursive: true });
    return true;
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(probe, { recursive: true, force: true });
      if (!existed) fs.rmdirSync(admin);
    } catch {
      // Nothing was created, or another process registered a worktree meanwhile: leave it.
    }
  }
};

/** `route.worker_cap` of a parsed `run-context.json` record; null when absent or not a positive integer. */
export const workerCapOf = (record: unknown): number | null => {
  const route = record !== null && typeof record === 'object' ? (record as { route?: unknown }).route : undefined;
  const cap = route !== null && typeof route === 'object' ? (route as { worker_cap?: unknown }).worker_cap : undefined;
  return typeof cap === 'number' && Number.isInteger(cap) && cap >= 1 ? cap : null;
};

/** `workerCapOf` for `run-context.json` in `campaignDir`; null when the file is absent. Throws when it cannot be read: "no cap" would start more workers than the checkout may hold. */
export const readRecordedWorkerCap = (campaignDir: string): number | null => {
  const file = path.join(campaignDir, 'run-context.json');
  return fs.existsSync(file) ? workerCapOf(readJsonFile(file, file)) : null;
};

/** Lowers `workers` to the route's `worker_cap`, never raises them; `reason` is set only when it lowered them. */
export const capWorkersByRoute = (workers: number, cap: number | null): { workers: number; reason: string | null } =>
  cap !== null && workers > cap
    ? { workers: cap, reason: `worker cap ${cap}: git worktree add is blocked in this checkout (run-context.json), so workers take turns on its branches` }
    : { workers, reason: null };

const fact = <T>(value: T, source: Source): Fact<T> => ({ value, source });

export const detectHost = (env: Record<string, string | undefined>): Host => detectHostFromAdapters(env);

const detectSurface = (env: Record<string, string | undefined>, host: Host): Surface =>
  detectSurfaceFromAdapters(env, host);

const pickQuestionChannel = (tools: Set<AgentTool>, surface: Surface): QuestionChannel => {
  if (tools.has('ask-decision')) return 'ask-decision';
  if (tools.has('ask-user-question')) return 'ask-user-question';
  if (tools.has('ask-question')) return 'ask-question';
  // Nobody reads a headless run's chat, so a question there could only stall the campaign.
  return surface === 'headless' ? 'none' : 'chat';
};

/** Builds the run context from the environment, local probes and the agent's reported tools. */
export const detectRunContext = (
  env: Record<string, string | undefined>,
  probes: Probes,
  tools: AgentTool[],
  overrides: Overrides = {},
): RunContext => {
  const host = overrides.host ? fact(overrides.host, 'agent') : fact(detectHost(env), 'env');
  // Host built-ins (e.g. Unharnessed's headless child sessions) count as reported tools; a fact
  // that only a built-in supplies is recorded as `derived`, so the route still traces to evidence.
  const reported = new Set(tools);
  const builtIn = new Set<AgentTool>(getHostAdapter(host.value)?.spawn.builtInTools ?? []);
  const toolSet = new Set<AgentTool>([...reported, ...builtIn]);
  const sourceOf = (...names: AgentTool[]): Source =>
    names.some((n) => reported.has(n)) || !names.some((n) => builtIn.has(n)) ? 'agent' : 'derived';
  const surface = overrides.surface ? fact(overrides.surface, 'agent') : fact(detectSurface(env, host.value), 'env');
  // Cloud and Project containers, and CI runners, are reclaimed after the run.
  const persistentDisk = overrides.persistentDisk !== undefined
    ? fact(overrides.persistentDisk, 'agent')
    : fact(surface.value === 'local' || (surface.value === 'headless' && env.CI !== 'true'), 'derived');

  const channels: ForgeChannel[] = [];
  if (probes.ghAuthenticated) channels.push('gh');
  if (env.GH_TOKEN || env.GITHUB_TOKEN || probes.restReachable) channels.push('rest');
  if (toolSet.has('github-mcp')) channels.push('mcp');
  const fanOut = toolSet.has('workflow') ? 'workflow' : toolSet.has('agent') ? 'agent' : 'none';

  return {
    host,
    surface,
    persistent_disk: persistentDisk,
    forge_channels: fact(channels, toolSet.has('github-mcp') ? 'agent' : 'probe'),
    question_channel: fact(pickQuestionChannel(toolSet, surface.value), 'agent'),
    fan_out: fact(fanOut, sourceOf('workflow', 'agent')),
    completion_events: fact(toolSet.has('background-agents'), sourceOf('background-agents')),
    pr_events: fact(toolSet.has('pr-subscriptions'), 'agent'),
    scheduler: fact(toolSet.has('routines') ? 'routines' : 'none', 'agent'),
    usage_probe: fact(toolSet.has('usage-probe'), 'agent'),
    stack_api: fact(probes.stackApi ?? 'unknown', 'probe'),
    agent_isolation: fact(toolSet.has('agent') && getHostAdapter(host.value)?.spawn.agentWorktreeIsolation === true, 'derived'),
    linked_worktree: fact(probes.linkedWorktree ?? false, 'probe'),
    ...(probes.worktreeAdd === undefined ? {} : { worktree_add: fact(probes.worktreeAdd, 'probe') }),
  };
};

/**
 * The routing table (ADR-046, run-context.md). A Claude Project thread with fan-out and a question
 * channel is Pattern P (ADR-050): the thread session orchestrates and events wake it, so it needs
 * no completion notifications. Elsewhere Pattern C needs fan-out, completion events and a
 * question channel (C1-C3 in claude-code-native.md); Cursor's version of that is C-lite;
 * anything less is Pattern B.
 */
export const routeRunContext = (
  ctx: RunContext,
  options: { usageBudgetEnabled?: boolean; stateStore?: StateStore; nonGithubForge?: string } = {},
): RunRoute => {
  const missing: string[] = [];
  const warnings: string[] = [];
  if (ctx.host.value === 'unknown') missing.push(`host: pass --host ${HOST_CHOICES_PIPE}`);
  if (ctx.fan_out.value === 'none') missing.push('fan-out: an Agent/Task or Workflow tool to spawn workers');
  // GitHub's MCP tools are no channel to another forge.
  const usable = options.nonGithubForge ? (['gh', 'rest'] as const) : (['gh', 'rest', 'mcp'] as const);
  const forge = usable.find((c) => ctx.forge_channels.value.includes(c)) ?? null;
  if (!forge && options.nonGithubForge) {
    warnings.push(`forge: ${options.nonGithubForge} repo; gh porcelain commands cannot reach it, use the ${options.nonGithubForge} adapter and its forge-channels.md rows`);
  } else if (!forge) missing.push('forge: an authenticated gh or a GitHub token');
  if (forge === 'mcp') {
    missing.push('forge: GitHub MCP tools alone; the sync, the claim and the issue read are scripts and cannot use them, so give the session an authenticated gh or a GitHub token');
  }
  if (forge === 'rest') warnings.push('forge: gh porcelain commands are unavailable; run each forge step through its rest row in forge-channels.md');

  // C3 (a foreground question channel) is the third precondition; chat counts, nobody does not.
  const adapter = getHostAdapter(ctx.host.value);
  const nativeFanOut = ctx.fan_out.value !== 'none' && ctx.completion_events.value && ctx.question_channel.value !== 'none';
  const projectThread =
    Boolean(adapter?.spawn.supportsProjectThread) &&
    ctx.surface.value === 'project-thread' &&
    ctx.fan_out.value !== 'none' &&
    ctx.question_channel.value !== 'none';
  const pattern: Pattern = projectThread ? 'P' : !nativeFanOut ? 'B' : (adapter?.spawn.patternWhenNativeFanOut ?? 'C');

  if (ctx.question_channel.value === 'none') {
    warnings.push('questions: no channel reaches a person; clarify gates leave the issue blocked');
  }
  // A missing usage probe degrades pacing to parallel_max; it never blocks a start.
  if (options.usageBudgetEnabled && !ctx.usage_probe.value) {
    warnings.push('usage: no usage-probe tool; usage-aware pacing falls back to parallel_max');
  }
  // Without per-issue worktrees, parallel workers would share one checkout's working tree, unless the
  // Agent tool gives each one its own.
  const worktreesBlocked = ctx.worktree_add?.value === false;
  const agentWorktrees = worktreesBlocked && ctx.agent_isolation?.value === true;
  if (agentWorktrees) {
    warnings.push(
      "worktrees: git worktree add is blocked (the checkout's .git is read-only, as under Claude Code's native sandbox); " +
        'each implementer gets an Agent isolation worktree instead of wt-<issue> (phase-implement.md § Blocked worktrees)',
    );
  } else if (worktreesBlocked) {
    warnings.push(
      "worktrees: git worktree add is blocked (the checkout's .git is read-only, as under Claude Code's native sandbox); " +
        'workers run one at a time on branches in this checkout, a V-BRANCH-02 deviation',
    );
  }
  const linkedWorktree = ctx.linked_worktree?.value === true;
  const stateStore: StateStore = options.stateStore ?? (ctx.persistent_disk.value && !linkedWorktree ? 'local' : 'branch');
  if (stateStore === 'branch') {
    if (!ctx.persistent_disk.value) {
      warnings.push('state: the disk does not persist; campaign state travels on the blackhole/state branch (state-branch.md)');
    } else if (linkedWorktree) {
      warnings.push('state: linked git worktree; campaign state travels on the blackhole/state branch (state-branch.md)');
    } else {
      warnings.push('state: state_store overridden to branch; campaign state travels on the blackhole/state branch (state-branch.md)');
    }
  }
  return {
    pattern,
    forge_channel: forge,
    question_channel: ctx.question_channel.value,
    ci_wait: ctx.pr_events.value ? 'pr-events' : 'poll',
    state_store: stateStore,
    schedule: ctx.scheduler.value === 'routines' ? 'routine' : 'turn',
    missing,
    warnings,
    ...(agentWorktrees ? { worker_isolation: 'agent-worktree' as const } : worktreesBlocked ? { worker_cap: 1 } : {}),
  };
};
