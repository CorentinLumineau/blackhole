import * as fs from 'fs';
import * as path from 'path';
import { defaultCampaignDir } from './lib/campaign-status/cli.ts';
import { isSameRepoKey } from './lib/campaign-status/queue.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { booleanFlag, parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { buildWorkerContextReport, collectWorkerRows, WORKER_CONTEXT_FILE, type WorkerContextReport } from './lib/worker-context-report.ts';

// Usage: bun run scripts/worker-context-report.ts --transcripts <dir> [--campaign-dir <dir>] [--since <ISO>] [--record] [--json]
// Measures what each campaign worker spawn cost at runtime, from Claude Code subagent transcripts
// (`<dir>/**/subagents/agent-a<role>-<issue>-<hash>.jsonl`, or the `name` (else the `description`) in the `.meta.json`
// beside an unnamed one, whose first `-<digits>` segment is the issue): median first-turn `cache_creation_input_tokens`, spawns per merged PR
// (merged = `queue.json` status), and fix-round respawns split warm/cold at the cache TTL. The
// static counterpart is worker-context-size.ts. `--transcripts` is required: the report never
// walks the home directory on its own. `--since` defaults to the queue's `campaign_started_at`.
// `--record` writes `<campaign-dir>/worker-context.json`, which campaign-status.ts reads; the forge sync records it daily
// (`lib/daily-signals.ts`).

const USAGE = 'usage: worker-context-report.ts --transcripts <dir> [--campaign-dir <dir>] [--since <ISO>] [--record] [--json]';

export type ReportOptions = { transcripts: string | string[]; campaignDir: string; since?: string | null; record?: boolean };

export const runWorkerContextReport = (opts: ReportOptions): WorkerContextReport => {
  const queuePath = path.join(opts.campaignDir, 'queue.json');
  const queue = (fs.existsSync(queuePath) ? readJsonFile(queuePath, queuePath) : null) as QueueJson | null;
  const since = opts.since ?? queue?.campaign_started_at ?? null;
  const sinceMs = since === null ? Number.NEGATIVE_INFINITY : Date.parse(since);
  if (Number.isNaN(sinceMs)) throw new Error(`worker-context-report: --since "${since}" is not an ISO timestamp`);
  const merged = Object.entries(queue?.issues ?? {})
    .filter(([key, issue]) => isSameRepoKey(key) && issue.status === 'merged')
    .map(([key]) => Number(key));
  const transcripts = [opts.transcripts].flat();
  const report = buildWorkerContextReport(transcripts.flatMap((dir) => collectWorkerRows(dir, sinceMs)), merged);
  if (opts.record) {
    const target = path.join(opts.campaignDir, WORKER_CONTEXT_FILE);
    writeJsonAtomic(target, { recorded_at: new Date().toISOString(), transcripts, ...report });
  }
  return report;
};

export const formatWorkerContextReport = (r: WorkerContextReport): string => {
  const n = (v: number | null): string => (v === null ? 'n/a' : String(Math.round(v)));
  return [
    `Worker context (runtime, ${r.workers} transcripts, ${r.unattributed} without an issue number)`,
    `  median first-turn cache creation   ${n(r.median_first_turn_tokens)} tokens`,
    ...Object.entries(r.roles).map(([role, s]) => `    ${role.padEnd(28)} ${String(s.spawns).padStart(4)} spawns  median ${n(s.median_first_turn_tokens)}`),
    `  spawns per merged PR               ${r.spawns_per_merged_pr === null ? 'n/a' : r.spawns_per_merged_pr.toFixed(2)} (${r.merged_prs} merged issues with workers)`,
    `  fix-round respawns                 ${r.respawns.total} (${r.respawns.warm} cache-warm, ${r.respawns.cold} cold)`,
  ].join('\n');
};

export type CliIo = {
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
};

const KNOWN_FLAGS = ['transcripts', 'campaign-dir', 'since', 'record', 'json'];

const nonEmptyFlag = (flags: Flags, name: string): { ok: true; value: string | undefined } | { ok: false; error: string } => {
  const raw = flags[name];
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: `--${name} requires a non-empty value` };
  return { ok: true, value: raw };
};

export function runCli(argv: string[], io: CliIo = {}): number {
  const out = io.stdout ?? console.log;
  const err = io.stderr ?? console.error;
  const usageError = (message: string): number => {
    err(`worker-context-report: ${message}\n${USAGE}`);
    return 2;
  };

  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) return usageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  let record: boolean;
  let json: boolean;
  try {
    record = booleanFlag(flags, 'record');
    json = booleanFlag(flags, 'json');
  } catch (error) {
    return usageError(error instanceof Error ? error.message : String(error));
  }

  const transcriptsFlag = nonEmptyFlag(flags, 'transcripts');
  if (!transcriptsFlag.ok) return usageError(transcriptsFlag.error);
  if (transcriptsFlag.value === undefined) return usageError('missing --transcripts <dir>');

  const campaignDirFlag = nonEmptyFlag(flags, 'campaign-dir');
  if (!campaignDirFlag.ok) return usageError(campaignDirFlag.error);

  const sinceFlag = nonEmptyFlag(flags, 'since');
  if (!sinceFlag.ok) return usageError(sinceFlag.error);

  const report = runWorkerContextReport({
    transcripts: path.resolve(transcriptsFlag.value),
    campaignDir: path.resolve(campaignDirFlag.value ?? defaultCampaignDir()),
    since: sinceFlag.value,
    record,
  });
  out(json ? JSON.stringify(report, null, 2) : formatWorkerContextReport(report));
  return 0;
}

if (import.meta.main) process.exit(runCli(process.argv.slice(2)));
