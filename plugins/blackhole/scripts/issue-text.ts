#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { mayReadText, readTrustedAuthors, withAssociations } from './lib/author-trust.ts';
import { fenceForgeData } from './lib/backlog-hygiene.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';

// The one way an agent reads the title and body of an issue it works on (`trusted-authors.md`): it judges the text it
// just read, so the text it prints is the text that was judged. Exit 0 the text, 1 no text (stderr says why), 2 bad usage.
// `--json` leaves the fence off, for a script that takes the issue as JSON; an agent reads the fenced form.
const USAGE = 'usage: bun run --cwd <plugin root> scripts/issue-text.ts --campaign-dir <abs .blackhole> --issue <N> [--json]';

export type IssueTextResult = { exit: 0; text: string } | { exit: 1 | 2; error: string };

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `adapter` replaces the configured forge, for a test. */
export async function readIssueText(argv: string[], adapter?: ForgeAdapter): Promise<IssueTextResult> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'issue', 'json']);
  if (unknown.length > 0) return { exit: 2, error: `unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${USAGE}` };
  if (flags.json !== undefined && flags.json !== true) return { exit: 2, error: `--json takes no value\n${USAGE}` };
  const issue = typeof flags.issue === 'string' && /^[1-9]\d*$/.test(flags.issue) ? Number(flags.issue) : 0;
  if (!issue) return { exit: 2, error: `--issue needs a positive issue number\n${USAGE}` };
  const campaignDir = flags['campaign-dir'];
  if (typeof campaignDir !== 'string' || !path.isAbsolute(campaignDir)) return { exit: 2, error: `--campaign-dir needs an absolute directory\n${USAGE}` };

  try {
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as { repo?: string; forge?: string; trusted_authors?: unknown };
    if (!config.repo) return { exit: 1, error: `${configPath} has no "repo"` };
    const trusted = readTrustedAuthors(config);
    const queuePath = path.join(campaignDir, 'queue.json');
    const entry = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as QueueJson).issues?.[String(issue)] : undefined;
    const forge = adapter ?? adapterForCampaign(campaignDir, { repo: config.repo, forge: config.forge });
    const row = await forge.issueView(issue);
    if (!row) return { exit: 1, error: `issue #${issue} not found` };
    const unread: string[] = [];
    const [read] = await withAssociations([row], forge.associationReader?.(), trusted, (_login, error) => unread.push(errorText(error)));
    if (!(await mayReadText(forge, entry, read, trusted))) {
      return { exit: 1, error: `issue #${issue} waits for the owner to accept its text (trusted-authors.md)${unread.length ? `; the access of its author was not read: ${unread[0]}` : ''}` };
    }
    const data = { number: issue, state: read.state, title: read.title, body: read.body ?? '', labels: read.labels.map(({ name }) => ({ name })) };
    return { exit: 0, text: flags.json ? JSON.stringify(data) : fenceForgeData(data) };
  } catch (error) {
    return { exit: 1, error: `issue #${issue} not read: ${errorText(error)}` };
  }
}

if (import.meta.main) {
  const result = await readIssueText(process.argv.slice(2));
  if (result.exit === 0) console.log(result.text);
  else console.error(`issue-text: ${result.error}`);
  process.exit(result.exit);
}
