import * as path from 'path';
import { readJsonFile } from './lib/fs.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { campaignConfig, reachesHost } from './lib/boundary.ts';
import { createForgeAdapter, type ForgeAdapter } from './lib/forge-adapter/index.ts';
import { REVIEWED_MERCURE } from './lib/mercure-compat.ts';
import { mercureMinor, type MercureCompanion } from './lib/mercure-drift.ts';
import { formatParetoLine } from './lib/pareto.ts';
import { projectIdentity } from './project-identity.ts';

// Upserts the one upstream issue a run-context `companions.mercure.unreviewed` calls for, on the
// blackhole plugin repo, so the maintainer learns a newer mercure shipped. Advisory: every failure
// prints one line and exits 0, so it can never block a launch.

const USAGE = 'Usage: bun run scripts/mercure-drift-issue.ts [--campaign-dir <dir>]';
const PARETO = { gain: 4, effort: 3 };
const LIST_LIMIT = 500;

/** `owner/name` of a GitHub repository URL. */
export const pluginRepoSlug = (url: string): string => url.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '').replace(/\/+$/, '');

/** The dedup key: every title for one mercure `major.minor` starts with this. */
export const driftIssueTitlePrefix = (installedMinor: string): string => `[Upstream] mercure ${installedMinor} `;

export type FileResult = { action: 'created' | 'exists'; number: number } | { action: 'skipped' };

/** The issue body names the versions, the host and the fix only: no consumer repository, path or user data. */
const issueBody = (companion: MercureCompanion, host: string | null): string =>
  [
    `mercure ${companion.installed} is installed on a machine running a blackhole campaign, newer than the ${companion.reviewed} blackhole was last reviewed against (${REVIEWED_MERCURE.reviewed_at}).`,
    '',
    `Host: ${host ?? 'unknown'}`,
    '',
    'Framework changes may surface as `V-INT-01` ambiguous fallbacks until the review catches up.',
    '',
    'Fix: run `prj-mercure-sync` in the blackhole repo, which reviews the new releases and bumps the reviewed version.',
    '',
    formatParetoLine(PARETO),
  ].join('\n');

/** Files the drift issue unless one with the same title prefix exists in any state; nothing is called when not unreviewed. */
export const fileMercureDriftIssue = async ({ adapter, companion, host }: { adapter: ForgeAdapter; companion: MercureCompanion; host: string | null }): Promise<FileResult> => {
  const minor = mercureMinor(companion.installed);
  const reviewedMinor = mercureMinor(companion.reviewed);
  if (!companion.unreviewed || minor === null || reviewedMinor === null) return { action: 'skipped' };
  const prefix = driftIssueTitlePrefix(minor);
  const existing = (await adapter.issueList({ state: 'all', limit: LIST_LIMIT })).find((i) => i.title.startsWith(prefix));
  if (existing) return { action: 'exists', number: existing.number };
  const created = await adapter.issueCreate({ title: `${prefix}is newer than the reviewed ${reviewedMinor}, run prj-mercure-sync`, body: issueBody(companion, host) });
  return { action: 'created', number: created.number };
};

const asCompanion = (v: unknown): MercureCompanion | null => {
  const c = v as Partial<MercureCompanion> | null;
  return c && typeof c.installed === 'string' && typeof c.reviewed === 'string' && c.unreviewed === true ? { installed: c.installed, reviewed: c.reviewed, unreviewed: true } : null;
};

type Deps = { campaignDir: string; adapter?: () => ForgeAdapter; log?: (line: string) => void };

/** Reads the run-context record and files the issue. Always returns 0. */
export const runMercureDriftIssue = async ({ campaignDir, adapter = () => createForgeAdapter({ repo: pluginRepoSlug(projectIdentity.repository), forge: 'github' }), log = console.log }: Deps): Promise<number> => {
  try {
    const file = path.join(campaignDir, 'run-context.json');
    const record = readJsonFile(file, file) as { context?: { host?: { value?: unknown } }; companions?: { mercure?: unknown } };
    const companion = asCompanion(record.companions?.mercure);
    if (!companion) return 0;
    if (!reachesHost(campaignConfig(campaignDir), new URL(projectIdentity.repository).host)) {
      log('mercure drift issue not filed: the plugin repository is outside boundary.forge_hosts, or GH_HOST or GH_REPO names another host');
      return 0;
    }
    const host = typeof record.context?.host?.value === 'string' ? record.context.host.value : null;
    const result = await fileMercureDriftIssue({ adapter: adapter(), companion, host });
    if (result.action !== 'skipped') log(`mercure drift issue ${result.action === 'created' ? 'filed' : 'already exists'}: #${result.number}`);
  } catch (err) {
    log(`mercure drift issue not filed: ${(err as Error).message.split('\n')[0]}`);
  }
  return 0;
};

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['campaign-dir']);
  if (unknown.length) {
    console.error(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${USAGE}`);
    process.exit(2);
  }
  const campaignDir = path.resolve(typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  process.exit(await runMercureDriftIssue({ campaignDir }));
}
