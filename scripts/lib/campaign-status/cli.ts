import * as path from 'path';
import { scriptCommand } from '../script-command.ts';
import { MERGE_MODES } from '../merge-modes.ts';
import type { CatchupArgs, LaunchFlags, StatusArgs, StatusMode } from './types.ts';

// Campaign state belongs to the project the command runs in, not to wherever this script is
// installed (a plugin cache or vendor/blackhole) — resolve it from the working directory.
const projectRoot = (): string => process.cwd();

/** `<project root>/.blackhole`, the campaign directory every subcommand defaults to. */
export const defaultCampaignDir = (): string => path.join(projectRoot(), '.blackhole');

const resolveFromRoot = (p: string): string => (path.isAbsolute(p) ? p : path.join(projectRoot(), p));

/** The status command by absolute path: it resolves from any cwd, inside or outside a checkout (ADR-056). */
export const STATUS_COMMAND = scriptCommand('campaign-status.ts');

const USAGE =
  `Usage: ${STATUS_COMMAND} [config-summary | activity [--window <days>d] [--json] | target [--stated <repo>] [--json] | usage-caps --enabled <true|false> [--stop-workers-at <6-100>] [--target-at-reset <1-100|none>] | release-contract --answer <confirm|edit|keep> [--release-json <json>]] [--json | --html [--out <path>] | --data <dir> | --db-batch <dir> [--versions <dir>] | --stale-check | --record-refresh <file> | --summary [--mode run|catchup] [--usage <json>] [--now <epoch s>] [--json] [--unattended] [catchup only: --usage-file <path> --floor <pct> --weekly-target <pct> --five-hour-target <pct> --no-spawn-at <pct> --lane <name>] [catchup, or run with --unattended: --stop-workers-at <pct> --parallel-max <n>] [run with --unattended only: --merge-mode <immediate|gated-batch|leave-open> --scope-milestone <name> --scope-labels <a,b> --usage-budget <on|off> --kaizen <on|off> --staging <on|off>]] [--campaign-dir <dir>] [--no-gh] [--include-security-text]`;

const pctFlag = (flags: Record<string, string>, name: string): number | null => {
  if (flags[name] === undefined) return null;
  const value = Number(flags[name]);
  if (!Number.isFinite(value) || value <= 0 || value > 100) throw new Error(`${name} must be a number in (0, 100]. ${USAGE}`);
  return value;
};

const capFlag = (flags: Record<string, string>, name: string): number | null => {
  if (flags[name] === undefined) return null;
  const value = Number(flags[name]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer. ${USAGE}`);
  return value;
};

const onOffFlag = (flags: Record<string, string>, name: string): boolean | undefined => {
  if (flags[name] === undefined) return undefined;
  if (flags[name] !== 'on' && flags[name] !== 'off') throw new Error(`${name} must be on or off. ${USAGE}`);
  return flags[name] === 'on';
};

/** The run-mode launch flags: only those given are keys, so an absent one is never compared. */
const launchFlags = (flags: Record<string, string>): LaunchFlags => {
  const stopWorkersAt = pctFlag(flags, '--stop-workers-at');
  if (stopWorkersAt !== null && stopWorkersAt < 6) throw new Error(`--stop-workers-at must be a number in [6, 100]. ${USAGE}`);
  if (flags['--merge-mode'] !== undefined && !(MERGE_MODES as readonly string[]).includes(flags['--merge-mode'])) {
    throw new Error(`--merge-mode must be one of ${MERGE_MODES.join(', ')}. ${USAGE}`);
  }
  const scopeLabels = flags['--scope-labels']?.split(',').map((l) => l.trim()).filter(Boolean);
  if (scopeLabels !== undefined && scopeLabels.length === 0) throw new Error(`--scope-labels requires at least one label. ${USAGE}`);
  if (flags['--scope-milestone']?.trim() === '') throw new Error(`--scope-milestone requires a name. ${USAGE}`);
  const parallelMax = capFlag(flags, '--parallel-max');
  const candidates: LaunchFlags = {
    mergeMode: flags['--merge-mode'],
    scopeMilestone: flags['--scope-milestone'],
    scopeLabels,
    parallelMax: parallelMax ?? undefined,
    stopWorkersAt: stopWorkersAt ?? undefined,
    usageBudget: onOffFlag(flags, '--usage-budget'),
    kaizen: onOffFlag(flags, '--kaizen'),
    staging: onOffFlag(flags, '--staging'),
  };
  return Object.fromEntries(Object.entries(candidates).filter(([, v]) => v !== undefined));
};

const catchupArgs = (flags: Record<string, string>): CatchupArgs => ({
  usageFile: flags['--usage-file'] === undefined ? null : resolveFromRoot(flags['--usage-file']),
  floorPct: pctFlag(flags, '--floor'),
  weeklyTarget: pctFlag(flags, '--weekly-target'),
  fiveHourTarget: pctFlag(flags, '--five-hour-target'),
  noSpawnAt: pctFlag(flags, '--no-spawn-at'),
  stopWorkersAt: pctFlag(flags, '--stop-workers-at'),
  lane: flags['--lane'] ?? null,
  parallelMax: capFlag(flags, '--parallel-max'),
});

/**
 * Parses CLI args into a mode + options. Subcommand dispatch on argv[2] follows the convention
 * forge-scope.ts already uses (`list-args` / `create-args`) to expose a pure helper to
 * prompt-driven agents; omitting the subcommand keeps every existing `bun run status`
 * invocation rendering the dashboard exactly as before.
 * Throws on an argument it does not know or a contradictory flag set rather than silently dropping
 * it: a typo must not print the wrong thing and exit 0, and a dropped launch flag is one the run
 * does not follow (`launch-flags.ts`).
 */
export function parseStatusArgs(argv: string[]): StatusArgs {
  let campaignDir = defaultCampaignDir();
  let skipGh = false;
  let mode: StatusMode = 'dashboard';
  let json = false;
  let html = false;
  let outPath: string | null = null;
  let dataDir: string | null = null;
  let dbBatchDir: string | null = null;
  let versionsDir: string | null = null;
  let staleCheck = false;
  let recordRefreshFile: string | null = null;
  let summary = false;
  let includeSecurityText = false;
  let unattended = false;
  let usage: string | null = null;
  let now: number | null = null;
  let summaryMode = 'run';
  const catchupFlags: Record<string, string> = {};
  const unknown: string[] = [];
  const repeated: string[] = [];
  const CATCHUP_FLAGS = ['--usage-file', '--floor', '--weekly-target', '--five-hour-target', '--no-spawn-at', '--stop-workers-at', '--lane', '--parallel-max'];
  const RUN_LAUNCH_FLAGS = ['--merge-mode', '--scope-milestone', '--scope-labels', '--usage-budget', '--kaizen', '--staging'];
  const SHARED_FLAGS = ['--stop-workers-at', '--parallel-max'];

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--campaign-dir') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--campaign-dir requires a directory. ${USAGE}`);
      campaignDir = resolveFromRoot(argv[i + 1]);
      i++;
    } else if (argv[i] === '--out') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--out requires a file. ${USAGE}`);
      outPath = resolveFromRoot(argv[i + 1]);
      i++;
    } else if (argv[i] === '--data') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--data requires a directory. ${USAGE}`);
      dataDir = resolveFromRoot(argv[i + 1]);
      i++;
    } else if (argv[i] === '--db-batch') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--db-batch requires a directory. ${USAGE}`);
      dbBatchDir = resolveFromRoot(argv[i + 1]);
      i++;
    } else if (argv[i] === '--record-refresh') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--record-refresh requires a file. ${USAGE}`);
      recordRefreshFile = resolveFromRoot(argv[i + 1]);
      i++;
    } else if (argv[i] === '--stale-check') {
      staleCheck = true;
    } else if (argv[i] === '--versions') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`--versions requires a directory. ${USAGE}`);
      versionsDir = resolveFromRoot(argv[i + 1]);
      i++;
    } else if (argv[i] === '--usage') {
      if (argv[i + 1] === undefined) throw new Error(`--usage requires a JSON value. ${USAGE}`);
      usage = argv[i + 1];
      i++;
    } else if (argv[i] === '--now') {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value < 0) throw new Error(`--now requires epoch seconds. ${USAGE}`);
      now = value;
      i++;
    } else if (argv[i] === '--mode') {
      if (argv[i + 1] !== 'run' && argv[i + 1] !== 'catchup') throw new Error(`--mode must be run or catchup. ${USAGE}`);
      summaryMode = argv[i + 1];
      i++;
    } else if (CATCHUP_FLAGS.includes(argv[i]) || RUN_LAUNCH_FLAGS.includes(argv[i])) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${argv[i]} requires a value. ${USAGE}`);
      if (catchupFlags[argv[i]] !== undefined) repeated.push(argv[i]);
      catchupFlags[argv[i]] = argv[i + 1];
      i++;
    } else if (argv[i] === '--summary') {
      summary = true;
    } else if (argv[i] === '--unattended') {
      unattended = true;
    } else if (argv[i] === '--include-security-text') {
      includeSecurityText = true;
    } else if (argv[i] === '--no-gh') {
      skipGh = true;
    } else if (argv[i] === '--json') {
      json = true;
    } else if (argv[i] === '--html') {
      html = true;
    } else if (i === 0 && !argv[i].startsWith('--')) {
      if (argv[i] !== 'config-summary') {
        throw new Error(`Unknown subcommand "${argv[i]}". ${USAGE}`);
      }
      mode = 'config-summary';
    } else {
      unknown.push(argv[i]);
    }
  }

  if (summary && (html || dataDir || dbBatchDir || staleCheck || recordRefreshFile || outPath || mode === 'config-summary')) {
    throw new Error(`--summary cannot be combined with --html, --out, --data, --db-batch, --stale-check, --record-refresh or config-summary. ${USAGE}`);
  }
  if (summary && includeSecurityText) unknown.push('--include-security-text');
  if (unknown.length) throw new Error(`Unknown argument ${unknown.map((a) => JSON.stringify(a)).join(', ')}: a flag and its value are two arguments. ${USAGE}`);
  if (!summary && unattended) throw new Error(`--unattended requires --summary. ${USAGE}`);
  if (!summary && (usage !== null || now !== null)) throw new Error(`--usage and --now require --summary. ${USAGE}`);
  if (!summary && summaryMode !== 'run') throw new Error(`--mode requires --summary. ${USAGE}`);
  const given = Object.keys(catchupFlags);
  const runLaunch = summaryMode === 'run' && unattended;
  if (runLaunch && repeated.length) throw new Error(`${repeated.join(', ')} given more than once. ${USAGE}`);
  const stray = given.filter((f) => !(runLaunch && (RUN_LAUNCH_FLAGS.includes(f) || SHARED_FLAGS.includes(f))));
  if (summaryMode !== 'catchup' && stray.length) {
    const runOnly = stray.filter((f) => RUN_LAUNCH_FLAGS.includes(f));
    throw new Error(runOnly.length ? `${runOnly.join(', ')} require --summary --unattended (run mode). ${USAGE}` : `${stray.join(', ')} require --summary --mode catchup, or --unattended in run mode. ${USAGE}`);
  }
  const strayRun = summaryMode === 'catchup' ? given.filter((f) => RUN_LAUNCH_FLAGS.includes(f)) : [];
  if (strayRun.length) throw new Error(`${strayRun.join(', ')} are run-mode flags: they do not apply to --mode catchup. ${USAGE}`);
  if (summaryMode === 'catchup' && usage !== null) throw new Error(`--usage (inline) is not accepted with --mode catchup: pass --usage-file <path>. ${USAGE}`);
  if (summary) {
    const catchup = summaryMode === 'catchup' ? catchupArgs(catchupFlags) : null;
    return { mode: 'summary', campaignDir, skipGh, includeSecurityText: false, outPath: null, dataDir: null, dbBatchDir: null, recordRefreshFile: null, versionsDir: null, usage, now, summaryJson: json, catchup, unattended, launchFlags: runLaunch ? launchFlags(catchupFlags) : null };
  }
  if (json && html) throw new Error(`Pass either --json or --html, not both. ${USAGE}`);
  if (versionsDir && !dbBatchDir) throw new Error(`--versions requires --db-batch. ${USAGE}`);
  if ([json, html, dataDir !== null, dbBatchDir !== null, staleCheck, recordRefreshFile !== null].filter(Boolean).length > 1) throw new Error(`Pass only one of --json, --html, --data, --db-batch, --stale-check or --record-refresh. ${USAGE}`);
  if (outPath && !html) throw new Error(`--out requires --html. ${USAGE}`);
  if (json) mode = 'json';
  if (html) mode = 'html';
  if (dataDir) mode = 'data';
  if (dbBatchDir) mode = 'db-batch';
  if (staleCheck) mode = 'stale-check';
  if (recordRefreshFile) mode = 'record-refresh';

  // The flag unlocks the local outputs only; the page, `--data` and `--db-batch` are published surfaces and always withhold.
  const showsSecurityText = includeSecurityText && (mode === 'json' || mode === 'dashboard');
  return { mode, campaignDir, skipGh, includeSecurityText: showsSecurityText, outPath, dataDir, dbBatchDir, recordRefreshFile, versionsDir, usage: null, now: null, summaryJson: false, catchup: null, unattended: false, launchFlags: null };
}
