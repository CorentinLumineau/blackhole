#!/usr/bin/env bun
import * as path from 'path';
import { campaignConfig, mixIssue } from './lib/boundary.ts';
import { flagValues, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { fetchMergedPrs } from './lib/campaign-status/forge.ts';
import { issuesPerPr, ratioTable, type IssuesPerPr } from './lib/campaign-status/issues-per-pr.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';

// Issues closed per merged pull request, by UTC day and over the last 7 days, for the repository of each
// campaign directory. Read-only. Exit 0; 1 when a repository could not be read whole (the others still
// print); 2 on bad usage. A consumer-repo caller pins Bun's `--cwd` to the plugin root.
const USAGE = 'usage: bun run scripts/issues-per-pr.ts [--campaign-dir <dir>]... [--json]';

export type RepoRatio = { repo: string } & IssuesPerPr;

export async function readRatio(campaignDir: string, now: number, adapter?: ForgeAdapter): Promise<RepoRatio> {
  const file = path.join(campaignDir, 'config.json');
  const config = readJsonFile(file, file) as { repo?: unknown; forge?: string };
  if (typeof config.repo !== 'string' || config.repo === '') throw new Error(`${file} has no repo`);
  const source = adapter ?? adapterForCampaign(campaignDir, { repo: config.repo, forge: config.forge });
  return { repo: config.repo, ...issuesPerPr(await fetchMergedPrs(source, now), now) };
}

export async function main(argv: string[], read: typeof readRatio = readRatio): Promise<number> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'json']);
  if (unknown.length || flags['campaign-dir'] === true || (flags.json !== undefined && flags.json !== true)) {
    console.error(`issues-per-pr: ${unknown.length ? `unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}` : 'bad flag value'}\n${USAGE}`);
    return 2;
  }
  const dirs = flagValues(argv, 'campaign-dir');
  // A config that cannot be read takes no part here: its own read below reports it and adds no row.
  const readable = dirs.flatMap((dir) => {
    try {
      return [campaignConfig(path.resolve(dir))];
    } catch {
      return [];
    }
  });
  let mixed: string | null;
  try {
    mixed = mixIssue(readable);
  } catch (error) {
    mixed = error instanceof Error ? error.message : String(error);
  }
  if (mixed) {
    console.error(`issues-per-pr: ${mixed}`);
    return 2;
  }
  const results: RepoRatio[] = [];
  let failed = false;
  for (const dir of dirs.length ? dirs : ['.blackhole']) {
    try {
      const result = await read(path.resolve(dir), Date.now());
      results.push(result);
      if (!result.week) failed = true;
    } catch (error) {
      console.error(`issues-per-pr: ${error instanceof Error ? error.message : String(error)}`);
      failed = true;
    }
  }
  console.log(flags.json === true ? JSON.stringify(results, null, 2) : results.map((r) => ratioTable(r.repo, r)).join('\n\n'));
  return failed ? 1 : 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
