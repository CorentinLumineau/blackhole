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

type PathField = 'campaignDir' | 'outPath' | 'dataDir' | 'dbBatchDir' | 'recordRefreshFile' | 'versionsDir';
type BoolField = 'staleCheck' | 'summary' | 'unattended' | 'includeSecurityText' | 'skipGh' | 'json' | 'html';

type ParsedTokens = {
  campaignDir: string;
  outPath: string | null;
  dataDir: string | null;
  dbBatchDir: string | null;
  recordRefreshFile: string | null;
  versionsDir: string | null;
  staleCheck: boolean;
  summary: boolean;
  unattended: boolean;
  includeSecurityText: boolean;
  skipGh: boolean;
  json: boolean;
  html: boolean;
  mode: StatusMode;
  usage: string | null;
  now: number | null;
  summaryMode: 'run' | 'catchup' | null;
  summaryFlags: Record<string, string>;
  repeated: string[];
  unknown: string[];
};

const PATH_FLAGS = new Map<string, { field: PathField; kind: 'directory' | 'file' }>([
  ['--campaign-dir', { field: 'campaignDir', kind: 'directory' }],
  ['--out', { field: 'outPath', kind: 'file' }],
  ['--data', { field: 'dataDir', kind: 'directory' }],
  ['--db-batch', { field: 'dbBatchDir', kind: 'directory' }],
  ['--record-refresh', { field: 'recordRefreshFile', kind: 'file' }],
  ['--versions', { field: 'versionsDir', kind: 'directory' }],
]);

const BOOL_FLAGS = new Map<string, BoolField>([
  ['--stale-check', 'staleCheck'],
  ['--summary', 'summary'],
  ['--unattended', 'unattended'],
  ['--include-security-text', 'includeSecurityText'],
  ['--no-gh', 'skipGh'],
  ['--json', 'json'],
  ['--html', 'html'],
]);

const VALUE_PARSERS = new Map<string, (tokens: ParsedTokens, value: string | undefined) => void>([
  ['--usage', (t, value) => {
    if (value === undefined) throw new Error(`--usage requires a JSON value. ${USAGE}`);
    t.usage = value;
  }],
  ['--now', (t, value) => {
    if (value === undefined || !/^\d+$/.test(value)) throw new Error(`--now requires epoch seconds. ${USAGE}`);
    const n = Number(value);
    if (!Number.isSafeInteger(n)) throw new Error(`--now requires epoch seconds. ${USAGE}`);
    t.now = n;
  }],
  ['--mode', (t, value) => {
    if (value !== 'run' && value !== 'catchup') throw new Error(`--mode must be run or catchup. ${USAGE}`);
    t.summaryMode = value;
  }],
]);

const CATCHUP_FLAGS = new Set([
  '--usage-file', '--floor', '--weekly-target', '--five-hour-target',
  '--no-spawn-at', '--stop-workers-at', '--lane', '--parallel-max',
]);
const RUN_LAUNCH_FLAGS = new Set([
  '--merge-mode', '--scope-milestone', '--scope-labels',
  '--usage-budget', '--kaizen', '--staging',
]);
const SUMMARY_VALUE_FLAGS = new Set([...CATCHUP_FLAGS, ...RUN_LAUNCH_FLAGS]);
const SHARED_FLAGS = new Set(['--stop-workers-at', '--parallel-max']);

const OUTPUT_MODES: ReadonlyArray<readonly [StatusMode, (t: ParsedTokens) => boolean]> = [
  ['json', (t) => t.json],
  ['html', (t) => t.html],
  ['data', (t) => t.dataDir !== null],
  ['db-batch', (t) => t.dbBatchDir !== null],
  ['stale-check', (t) => t.staleCheck],
  ['record-refresh', (t) => t.recordRefreshFile !== null],
  ['config-summary', (t) => t.mode === 'config-summary'],
];

const LOCAL_SECURITY_MODES = new Set<StatusMode>(['json', 'dashboard']);

const requirePathArg = (argv: string[], index: number, flag: string, kind: 'directory' | 'file'): string => {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a ${kind}. ${USAGE}`);
  return resolveFromRoot(value);
};

const recordSummaryFlag = (tokens: ParsedTokens, flag: string, value: string | undefined): void => {
  if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value. ${USAGE}`);
  if (tokens.summaryFlags[flag] !== undefined) tokens.repeated.push(flag);
  tokens.summaryFlags[flag] = value;
};

const tokenizeStatusArgs = (argv: string[]): ParsedTokens => {
  const tokens: ParsedTokens = {
    campaignDir: defaultCampaignDir(),
    outPath: null,
    dataDir: null,
    dbBatchDir: null,
    recordRefreshFile: null,
    versionsDir: null,
    staleCheck: false,
    summary: false,
    unattended: false,
    includeSecurityText: false,
    skipGh: false,
    json: false,
    html: false,
    mode: 'dashboard',
    usage: null,
    now: null,
    summaryMode: null,
    summaryFlags: {},
    repeated: [],
    unknown: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const pathSpec = PATH_FLAGS.get(arg);
    const boolField = BOOL_FLAGS.get(arg);
    const valueParser = VALUE_PARSERS.get(arg);
    if (pathSpec) {
      tokens[pathSpec.field] = requirePathArg(argv, i, arg, pathSpec.kind);
      i++;
    } else if (boolField) {
      tokens[boolField] = true;
    } else if (valueParser) {
      valueParser(tokens, argv[i + 1]);
      i++;
    } else if (SUMMARY_VALUE_FLAGS.has(arg)) {
      recordSummaryFlag(tokens, arg, argv[i + 1]);
      i++;
    } else if (i === 0 && !arg.startsWith('--')) {
      if (arg !== 'config-summary') throw new Error(`Unknown subcommand "${arg}". ${USAGE}`);
      tokens.mode = 'config-summary';
    } else {
      tokens.unknown.push(arg);
    }
  }
  return tokens;
};

const hasSummaryConflict = (t: ParsedTokens): boolean =>
  [t.html, t.dataDir, t.dbBatchDir, t.versionsDir, t.staleCheck, t.recordRefreshFile, t.outPath, t.mode === 'config-summary'].some(Boolean);

const validateSummaryModeFlags = (t: ParsedTokens): boolean => {
  const summaryMode = t.summaryMode ?? 'run';
  const given = Object.keys(t.summaryFlags);
  const runLaunch = summaryMode === 'run' && t.unattended;
  if (runLaunch && t.repeated.length) throw new Error(`${t.repeated.join(', ')} given more than once. ${USAGE}`);
  if (summaryMode === 'catchup') {
    const strayRun = given.filter((f) => RUN_LAUNCH_FLAGS.has(f));
    if (strayRun.length) throw new Error(`${strayRun.join(', ')} are run-mode flags: they do not apply to --mode catchup. ${USAGE}`);
    if (t.usage !== null) throw new Error(`--usage (inline) is not accepted with --mode catchup: pass --usage-file <path>. ${USAGE}`);
    return false;
  }
  const stray = given.filter((f) => !(runLaunch && (RUN_LAUNCH_FLAGS.has(f) || SHARED_FLAGS.has(f))));
  if (stray.length) {
    const runOnly = stray.filter((f) => RUN_LAUNCH_FLAGS.has(f));
    const detail = runOnly.length
      ? `${runOnly.join(', ')} require --summary --unattended (run mode).`
      : `${stray.join(', ')} require --summary --mode catchup, or --unattended in run mode.`;
    throw new Error(`${detail} ${USAGE}`);
  }
  return runLaunch;
};

const assertSummaryAbsent = (t: ParsedTokens): void => {
  if (t.unattended) throw new Error(`--unattended requires --summary. ${USAGE}`);
  if (t.usage !== null || t.now !== null) throw new Error(`--usage and --now require --summary. ${USAGE}`);
  if (t.summaryMode !== null) throw new Error(`--mode requires --summary. ${USAGE}`);
  validateSummaryModeFlags(t);
};

const validateSummaryArgs = (t: ParsedTokens): StatusArgs | null => {
  if (t.summary && hasSummaryConflict(t)) {
    throw new Error(`--summary cannot be combined with --html, --out, --data, --db-batch, --versions, --stale-check, --record-refresh or config-summary. ${USAGE}`);
  }
  const unknown = t.summary && t.includeSecurityText ? [...t.unknown, '--include-security-text'] : t.unknown;
  if (unknown.length) {
    throw new Error(`Unknown argument ${unknown.map((a) => JSON.stringify(a)).join(', ')}: a flag and its value are two arguments. ${USAGE}`);
  }
  if (!t.summary) {
    assertSummaryAbsent(t);
    return null;
  }
  const runLaunch = validateSummaryModeFlags(t);
  return {
    mode: 'summary',
    campaignDir: t.campaignDir,
    skipGh: t.skipGh,
    includeSecurityText: false,
    outPath: null,
    dataDir: null,
    dbBatchDir: null,
    recordRefreshFile: null,
    versionsDir: null,
    usage: t.usage,
    now: t.now,
    summaryJson: t.json,
    catchup: t.summaryMode === 'catchup' ? catchupArgs(t.summaryFlags) : null,
    unattended: t.unattended,
    launchFlags: runLaunch ? launchFlags(t.summaryFlags) : null,
  };
};

const validateOutputModeArgs = (t: ParsedTokens): StatusArgs => {
  if (t.json && t.html) throw new Error(`Pass either --json or --html, not both. ${USAGE}`);
  if (t.versionsDir && !t.dbBatchDir) throw new Error(`--versions requires --db-batch. ${USAGE}`);
  const activeModes = OUTPUT_MODES.filter(([, active]) => active(t)).map(([name]) => name);
  if (activeModes.length > 1) {
    throw new Error(`Pass only one of --json, --html, --data, --db-batch, --stale-check, --record-refresh or config-summary. ${USAGE}`);
  }
  if (t.outPath && !t.html) throw new Error(`--out requires --html. ${USAGE}`);
  const mode: StatusMode = activeModes[0] ?? t.mode;

  // The flag unlocks the local outputs only; the page, `--data` and `--db-batch` are published surfaces and always withhold.
  const showsSecurityText = t.includeSecurityText && LOCAL_SECURITY_MODES.has(mode);
  return {
    mode,
    campaignDir: t.campaignDir,
    skipGh: t.skipGh,
    includeSecurityText: showsSecurityText,
    outPath: t.outPath,
    dataDir: t.dataDir,
    dbBatchDir: t.dbBatchDir,
    recordRefreshFile: t.recordRefreshFile,
    versionsDir: t.versionsDir,
    usage: null,
    now: null,
    summaryJson: false,
    catchup: null,
    unattended: false,
    launchFlags: null,
  };
};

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
  const tokens = tokenizeStatusArgs(argv);
  return validateSummaryArgs(tokens) ?? validateOutputModeArgs(tokens);
}
