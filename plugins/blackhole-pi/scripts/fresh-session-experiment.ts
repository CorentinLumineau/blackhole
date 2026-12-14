import * as fs from 'fs';
import * as path from 'path';
import { defaultCampaignDir } from './lib/campaign-status/cli.ts';
import {
  acknowledgeFreshSessionResume,
  buildComparisonRows,
  readWorkerContextReport,
  recordFreshSessionTurnEnd,
  renderComparisonMarkdown,
} from './lib/fresh-session-experiment.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';

const USAGE = `usage: fresh-session-experiment.ts [--campaign-dir <dir>]
  --turn-end --orchestrator-turn-id <n>   record a turn; exit 10 when handoff is required
  --session-resumed --orchestrator-turn-id <n>   clear pending_handoff after a fresh session starts
  --comparison-table [--json]             render baseline vs experiment table
  --write-comparison-table <path>         write markdown table to <path>`;

const HANDOFF_EXIT = 10;

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  const known = [
    'campaign-dir',
    'turn-end',
    'session-resumed',
    'orchestrator-turn-id',
    'comparison-table',
    'write-comparison-table',
    'json',
  ];
  const unknown = unknownFlagKeys(flags, known);
  if (unknown.length) {
    console.error(`fresh-session-experiment: unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${USAGE}`);
    process.exit(2);
  }

  const campaignDir = path.resolve(typeof flags['campaign-dir'] === 'string' ? (flags['campaign-dir'] as string) : defaultCampaignDir());
  const configPath = path.join(campaignDir, 'config.json');
  const config = (fs.existsSync(configPath) ? readJsonFile(configPath, configPath) : {}) as Record<string, unknown>;

  const turnIdRaw = flags['orchestrator-turn-id'];
  const turnId = typeof turnIdRaw === 'string' ? Number(turnIdRaw) : typeof turnIdRaw === 'number' ? turnIdRaw : NaN;

  if (flags['turn-end'] === true) {
    if (!Number.isInteger(turnId) || turnId < 0) {
      console.error(`fresh-session-experiment: --turn-end requires --orchestrator-turn-id <non-negative integer>\n${USAGE}`);
      process.exit(2);
    }
    try {
      const result = recordFreshSessionTurnEnd(campaignDir, config, turnId);
      const payload = { verdict: result.verdict, segment: result.segment };
      console.log(JSON.stringify(payload, null, 2));
      if (result.verdict.handoff) process.exit(HANDOFF_EXIT);
      return;
    } catch (e) {
      console.error(`fresh-session-experiment: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(2);
    }
  }

  if (flags['session-resumed'] === true) {
    if (!Number.isInteger(turnId) || turnId < 0) {
      console.error(`fresh-session-experiment: --session-resumed requires --orchestrator-turn-id <non-negative integer>\n${USAGE}`);
      process.exit(2);
    }
    const state = acknowledgeFreshSessionResume(campaignDir, turnId);
    console.log(JSON.stringify({ pending_handoff: state.pending_handoff, session_epoch: state.session_epoch }, null, 2));
    return;
  }

  if (flags['comparison-table'] === true || typeof flags['write-comparison-table'] === 'string') {
    const rows = buildComparisonRows(campaignDir, readWorkerContextReport(campaignDir));
    const md = renderComparisonMarkdown(rows);
    const outPath = typeof flags['write-comparison-table'] === 'string' ? path.resolve(flags['write-comparison-table'] as string) : null;
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, md);
      console.log(outPath);
    }
    if (flags.json === true) {
      console.log(JSON.stringify({ rows }, null, 2));
    } else if (!outPath) {
      console.log(md);
    }
    return;
  }

  console.error(`fresh-session-experiment: missing subcommand\n${USAGE}`);
  process.exit(2);
};

if (import.meta.main) main();