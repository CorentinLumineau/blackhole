import * as path from 'path';
import { readScope } from '../forge-scope.ts';
import { AGENT_WAIT_SOURCE, readAgentWait, summarizeAgentWait, type AgentWaitReading } from './agent-wait.ts';
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';
import { TITLE_SEARCH_LIMIT, issueLabels, type PromotionAdapter, type PromotionConfig } from './finding-promotion.ts';
import { adapterForCampaign } from './forge-adapter/for-campaign.ts';
import { readJsonFile } from './fs.ts';
import { formatParetoLine } from './pareto.ts';

// Compares the median CI wait of the last window with the window before it, and files one P1 issue
// when it rose by more than the campaign allows.

export type RegressionRule = { regression_pct: number; window_days: number };
export const DEFAULT_RULE: RegressionRule = { regression_pct: 25, window_days: 7 };
/** Fewer pull requests than this in a window and one slow run moves the median. */
export const MIN_PULL_REQUESTS = 5;

const SCORE = { gain: 8, effort: 2 };
const DAY_MS = 24 * 60 * 60 * 1000;
const SLOWEST = 5;
/** Open at the end: a person may add the cause to the title. */
const TITLE = /^\[Kaizen\] agent wait regressed, seen (\d{4}-\d{2}-\d{2})/;

export const regressionTitle = (now: string): string => `[Kaizen] agent wait regressed, seen ${now.slice(0, 10)}`;

/** The rule of the optional `agent_wait` config block. Throws on a value it cannot use, so that a typo does not switch the rule off. */
export function readRule(config: Record<string, unknown>): RegressionRule {
  const block = config.agent_wait ?? {};
  if (typeof block !== 'object' || Array.isArray(block)) throw new Error('agent_wait: expected an object');
  const rule = { ...DEFAULT_RULE };
  for (const [key, value] of Object.entries(block)) {
    if (!Object.hasOwn(DEFAULT_RULE, key)) throw new Error(`agent_wait.${key}: unknown key`);
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`agent_wait.${key}: expected a positive number, got ${JSON.stringify(value)}`);
    rule[key as keyof RegressionRule] = value;
  }
  return rule;
}

type Window = { median_ms: number; numbers: number };
export type Comparison = { verdict: 'too_few' | 'steady' | 'regressed'; recent: Window; before: Window };

/** Readings of one source only: a second source would look like a change of the wait. */
const comparable = (readings: AgentWaitReading[]): AgentWaitReading[] => readings.filter((r) => r.source === AGENT_WAIT_SOURCE);

export function compareWait(readings: AgentWaitReading[], now: string, rule: RegressionRule): Comparison {
  const length = rule.window_days * DAY_MS;
  const boundary = Date.parse(now) - length;
  const windowOf = (rows: AgentWaitReading[], end: string): Window => {
    const { median_ms, pull_requests, without_reading } = summarizeAgentWait(rows, end, length);
    return { median_ms: median_ms ?? 0, numbers: pull_requests - without_reading };
  };
  const rows = comparable(readings);
  const recent = windowOf(rows, now);
  const before = windowOf(rows.filter((r) => Date.parse(r.merged_at) < boundary), new Date(boundary).toISOString());
  if (recent.numbers < MIN_PULL_REQUESTS || before.numbers < MIN_PULL_REQUESTS) return { verdict: 'too_few', recent, before };
  return { verdict: recent.median_ms > before.median_ms * (1 + rule.regression_pct / 100) ? 'regressed' : 'steady', recent, before };
}

const minutes = (ms: number): string => `${(ms / 60_000).toFixed(1)} min`;

const sentence = ({ recent, before }: Comparison, { window_days: days }: RegressionRule): string =>
  `median CI wait ${minutes(recent.median_ms)} over ${recent.numbers} pull requests of the last ${days} days, ${minutes(before.median_ms)} over ${before.numbers} of the ${days} days before`;

const issueBody = (comparison: Comparison, rule: RegressionRule, readings: AgentWaitReading[], now: string): string => {
  const since = Date.parse(now) - rule.window_days * DAY_MS;
  const waits = new Map(comparable(readings).flatMap((r): [number, number][] => (r.agent_wait_ms !== null && Date.parse(r.merged_at) >= since ? [[r.pr, r.agent_wait_ms]] : [])));
  const slowest = [...waits].sort((a, b) => b[1] - a[1]).slice(0, SLOWEST);
  return [
    `The ${sentence(comparison, rule)}. That is more than ${rule.regression_pct} % up.`,
    '',
    'The wait is the time a pull request had CI runs queued or running. Builds and tests on the machine of a worker are not in it.',
    '',
    '## Slowest pull requests of the last window',
    '',
    ...slowest.map(([pr, ms]) => `- PR #${pr}: ${minutes(ms)}`),
    '',
    '## Acceptance',
    '',
    '- [ ] The cause is named: a longer queue, a slower job, more pushes for each pull request, or a new workflow',
    '- [ ] The median is back under the limit, or the higher wait is accepted here with its reason',
    '',
    formatParetoLine(SCORE),
  ].join('\n');
};

/**
 * One step up in the wait stays visible for two windows, until the older window holds only slow pull
 * requests. The day in the title is what tells that step from a new one, open or closed.
 */
const alreadyFiled = (issues: Awaited<ReturnType<PromotionAdapter['issueList']>>, now: string, rule: RegressionRule): number | null => {
  const covered = Date.parse(now) - 2 * rule.window_days * DAY_MS;
  const known = issues.find(({ title, state }) => {
    const day = TITLE.exec(title)?.[1];
    return day !== undefined && (state === 'OPEN' || Date.parse(day) > covered);
  });
  return known?.number ?? null;
};

/** Compares, files when it must, and returns the line that says what happened. */
export async function fileRegression(
  readings: AgentWaitReading[],
  { now, config, openAdapter }: { now: string; config: PromotionConfig; openAdapter: () => PromotionAdapter },
): Promise<string> {
  const rule = readRule(config as Record<string, unknown>);
  const comparison = compareWait(readings, now, rule);
  const { verdict, recent, before } = comparison;
  if (verdict === 'too_few') {
    return `Agent wait not compared: ${recent.numbers} pull requests with a number in the last ${rule.window_days} days and ${before.numbers} in the ${rule.window_days} days before, ${MIN_PULL_REQUESTS} needed in each.`;
  }
  const facts = sentence(comparison, rule);
  const { milestone } = readScope(config);
  // The adapter cannot set a milestone, and outside it the campaign never queues the issue.
  const reminder = (issue: number): string => (milestone ? ` Set milestone ${milestone} on #${issue}.` : '');
  if (verdict === 'steady') return `No agent wait regression: ${facts}.`;
  const adapter = openAdapter();
  const known = alreadyFiled(await adapter.issueList({ state: 'all', limit: TITLE_SEARCH_LIMIT }), now, rule);
  if (known !== null) return `Agent wait regression already filed as #${known}: ${facts}.${reminder(known)}`;
  const { number } = await adapter.issueCreate({ title: regressionTitle(now), body: issueBody(comparison, rule, readings, now), labels: issueLabels(config, SCORE) });
  return `Agent wait regression filed as #${number}: ${facts}.${reminder(number)}`;
}

const USAGE = 'Usage: bun run scripts/lib/agent-wait-regression.ts --campaign-dir <abs repo-root>/.blackhole';

const main = async (argv: string[]): Promise<number> => {
  const flags = parseFlags(argv);
  const campaignDir = flags['campaign-dir'];
  if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir) || unknownFlagKeys(flags, ['campaign-dir']).length > 0) {
    console.error(USAGE);
    return 2;
  }
  try {
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as PromotionConfig & { repo?: unknown; forge?: string };
    const { repo, forge } = config;
    if (typeof repo !== 'string' || repo === '') throw new Error(`${configPath} has no repo`);
    const readings = readAgentWait(campaignDir) ?? [];
    console.log(await fileRegression(readings, { now: new Date().toISOString(), config, openAdapter: () => adapterForCampaign(campaignDir, { repo, forge }) }));
    return 0;
  } catch (error) {
    console.error(`agent-wait-regression: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
