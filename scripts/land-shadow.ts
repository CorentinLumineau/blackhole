#!/usr/bin/env bun
import { randomBytes } from 'crypto';
import * as path from 'path';
import { parseFlags, validateFlagShape, type Flags } from './lib/argv-flags.ts';
import { errorLine } from './lib/error-line.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import { readJsonFile } from './lib/fs.ts';
import type { LandAnswer } from './lib/land/evaluate.ts';
import { appendExplanation, appendRow, AT_VALUES, classifyRow, readShadowLog, report, type ShadowRow } from './lib/land-shadow.ts';
import { runLand, type LandOptions } from './land.ts';

// Runs the read-only `land` dry run beside the merge protocol and logs both answers (ADR-147, implementation step 2).
// `record` only logs: whatever goes wrong after its flags are read, it exits 0.

/** CLI usage string printed on flag errors (exit 2). */
export const USAGE =
  'Usage: bun run scripts/land-shadow.ts record --pr <N> --at <merge or step> --campaign-dir <dir> --repo-root <dir> [--stacked-into <branch>]\n' +
  '       bun run scripts/land-shadow.ts report --campaign-dir <dir>\n' +
  '       bun run scripts/land-shadow.ts explain --row <id> --reason <text> --campaign-dir <dir>\n' +
  `  --at: ${AT_VALUES.join(', ')}\n` +
  '  record exit: 0, 2 bad flags; report exit: 0 exit condition met, 1 not met, 2 bad flags; explain exit: 0, 2 bad flags or row';

/** Injectable engine, clock and output of `main`. */
export type ShadowIo = {
  evaluate: (opts: LandOptions) => Promise<LandAnswer>;
  now: () => Date;
  write: (line: string) => void;
  error: (line: string) => void;
};

const realIo: ShadowIo = {
  evaluate: (opts) => runLand(opts),
  now: () => new Date(),
  write: (line) => console.log(line),
  error: (line) => console.error(line),
};

const FLAGS = {
  record: { required: ['pr', 'at', 'campaign-dir', 'repo-root'], optional: ['stacked-into'] },
  report: { required: ['campaign-dir'], optional: [] },
  explain: { required: ['row', 'reason', 'campaign-dir'], optional: [] },
} as const;
type Command = keyof typeof FLAGS;

const usage = (io: ShadowIo, message: string): 2 => {
  io.error(`${message}\n${USAGE}`);
  return 2;
};

type LandFacts = { mode: string; forge: string };

const landFacts = (campaignDir: string): LandFacts => {
  try {
    const config = readJsonFile(path.join(campaignDir, 'config.json'), 'config.json') as { repo: string; forge?: string; merge_mode?: string };
    return {
      mode: config.merge_mode ?? 'unknown',
      forge: adapterForCampaign(campaignDir, config, { createAdapter: (c) => c.forge ?? 'unknown' }),
    };
  } catch {
    return { mode: 'unknown', forge: 'unknown' };
  }
};

const record = async (flags: Record<string, string>, io: ShadowIo): Promise<number> => {
  const campaignDir = path.resolve(flags['campaign-dir']!);
  const pr = Number(flags.pr);
  const { mode, forge } = landFacts(campaignDir);
  // `leave-open` never merges, so there is no landing to compare.
  if (mode === 'leave-open') return 0;
  let answer: Pick<LandAnswer, 'head' | 'answer' | 'gate' | 'gates'>;
  try {
    answer = await io.evaluate({ pr, campaignDir, repoRoot: path.resolve(flags['repo-root']!), stackedInto: flags['stacked-into'] ?? null });
  } catch (error) {
    const unreadable = { gate: 'pull-request', answer: 'wait', code: 'unreadable', reason: errorLine(error) } as const;
    answer = { head: null, answer: 'wait', gate: 'pull-request', gates: [unreadable] };
  }
  const row: ShadowRow = {
    ts: io.now().toISOString(),
    id: randomBytes(4).toString('hex'),
    pr,
    head: answer.head,
    at: flags.at!,
    answer: answer.answer,
    gate: answer.gate ?? null,
    gates: answer.gates.map((g) => ({ gate: g.gate, answer: g.answer, ...(g.answer === 'pass' ? {} : { code: g.code }) })),
    forge,
    mode,
  };
  try {
    if (appendRow(campaignDir, row)) io.write(JSON.stringify(row));
  } catch (error) {
    io.error(`land-shadow: not logged: ${errorLine(error)}`);
  }
  return 0;
};

const explain = (flags: Record<string, string>, io: ShadowIo): number => {
  const campaignDir = path.resolve(flags['campaign-dir']!);
  const row = readShadowLog(campaignDir).rows.find((r) => r.id === flags.row);
  if (!row) return usage(io, `no row ${flags.row}`);
  const kind = classifyRow(row);
  if (kind !== 'stricter' && kind !== 'dropped' && kind !== 'masked') {
    return usage(io, kind === 'unsafe' ? `row ${row.id} is unsafe: it cannot be explained away` : `row ${row.id} is ${kind}: nothing to explain`);
  }
  appendExplanation(campaignDir, row.id, flags.reason!, io.now().toISOString());
  return 0;
};

/** CLI entry point for `scripts/land-shadow.ts`. */
export const main = async (argv: string[], io: ShadowIo = realIo): Promise<number> => {
  const [command, ...rest] = argv;
  if (command === undefined || !Object.hasOwn(FLAGS, command)) return usage(io, `unknown command: ${command ?? '(none)'}`);
  const { required, optional } = FLAGS[command as Command];
  const shape = validateFlagShape(rest, { valueFlags: [...required, ...optional] });
  if (shape) return usage(io, shape);
  const flags: Flags = parseFlags(rest);
  const missing = required.find((name) => flags[name] === undefined);
  if (missing) return usage(io, `missing required flag --${missing}`);
  const values = flags as Record<string, string>;

  if (command === 'record') {
    if (!/^[1-9]\d*$/.test(values.pr!)) return usage(io, '--pr takes a pull request number');
    if (!AT_VALUES.includes(values.at!)) return usage(io, `unknown --at: ${values.at}`);
    return record(values, io);
  }
  try {
    if (command === 'explain') return explain(values, io);
    const result = report(path.resolve(values['campaign-dir']!));
    io.write(JSON.stringify(result));
    return result.met ? 0 : 1;
  } catch (error) {
    io.error(errorLine(error));
    return 1;
  }
};

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
