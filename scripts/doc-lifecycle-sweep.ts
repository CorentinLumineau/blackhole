#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { guardCheckout } from './lib/boundary.ts';
import { applyLifecycle, makeGhClosedIssuePager } from './lib/doc-lifecycle-apply.ts';
import { sweepDocLifecycle } from './lib/doc-lifecycle-sweep.ts';
import { readJsonFile } from './lib/fs.ts';

const KNOWN_KEYS = ['repo-root', 'queue', 'apply', 'repo'];

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('Usage: bun run scripts/doc-lifecycle-sweep.ts --repo-root <abs> [--queue <path>] [--apply [--repo <owner/name>]]');
  process.exit(2);
}

function fail(message: string): never {
  console.error(`doc-lifecycle-sweep: ${message}`);
  process.exit(1);
}

type CampaignConfig = { repo?: string; forge?: string };

function readConfig(repoRoot: string): CampaignConfig {
  const configPath = path.join(repoRoot, '.blackhole', 'config.json');
  return fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as CampaignConfig) : {};
}

// Resolves the forge repo for `--apply`: an explicit --repo wins, else `.blackhole/config.json`.
// Only GitHub exposes a close reason, so any other configured forge is refused before any write.
function resolveApplyRepo(repoRoot: string, flagRepo: string | undefined): string {
  const config = readConfig(repoRoot);
  if (config.forge !== undefined && config.forge !== 'github') {
    fail(`--apply needs a GitHub repo (close reason is not exposed by forge "${config.forge}"); nothing written`);
  }
  const repo = flagRepo ?? config.repo;
  if (!repo) fail('--apply needs --repo <owner/name> or a "repo" in .blackhole/config.json; nothing written');
  return repo;
}

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();

  let repoRootRaw: string;
  try {
    repoRootRaw = requireFlag(flags, 'repo-root');
  } catch (error) {
    return usage(`doc-lifecycle-sweep: ${(error as Error).message}`);
  }

  if ('queue' in flags && typeof flags.queue !== 'string') usage();
  const apply = booleanFlag(flags, 'apply', (message) => usage(`doc-lifecycle-sweep: ${message}`));
  if ('repo' in flags && typeof flags.repo !== 'string') usage();
  if ('repo' in flags && !apply) usage('doc-lifecycle-sweep: --repo only applies with --apply');

  const repoRoot = path.resolve(repoRootRaw);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    usage(`doc-lifecycle-sweep: --repo-root is not an existing directory: ${repoRoot}`);
  }

  const queuePath = typeof flags.queue === 'string' ? path.resolve(flags.queue) : undefined;
  const report = sweepDocLifecycle(repoRoot, { queuePath });
  if (!apply) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exit(0);
  }

  try {
    const repo = resolveApplyRepo(repoRoot, typeof flags.repo === 'string' ? flags.repo : undefined);
    guardCheckout(repoRoot, { queue: queuePath, repo, forge: 'github' });
    const applied = applyLifecycle(repoRoot, { pager: makeGhClosedIssuePager(repo), queuePath });
    process.stdout.write(`${JSON.stringify({ ...report, apply: applied })}\n`);
    process.exit(0);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

if (import.meta.main) {
  main();
}
