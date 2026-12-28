#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './lib/build/content.ts';
import { errorLine } from './lib/error-line.ts';
import { viewIssue } from './lib/forge-adapter/github-rest.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';
import { isForgeType } from './lib/forge-detection.ts';
import { readJsonFile } from './lib/fs.ts';
import { detectCitations, evaluatePriorVerdicts, type AdrInfo, type IssueInfo } from './lib/prior-verdict.ts';

// Prior-verdict check (phase-handle.md § Prior-verdict check). Prints the `evaluatePriorVerdicts`
// JSON for one issue; `park` is the payload for `campaign-record.ts park --json-in -`. Read-only:
// it never closes, labels or comments. ADRs resolve from `<repo-root>/documentation/decisions/`;
// issue and PR citations resolve through `gh api` on a GitHub campaign, and stay `unresolved` on
// another forge. Exit 0 checked, 1 failed, 2 bad usage.
const USAGE = 'usage: bun run scripts/prior-verdict.ts --issue-file <issue.json> --repo <owner/name> --repo-root <abs checkout> [--forge github|gitea|gitlab]';
const KNOWN_FLAGS = ['issue-file', 'repo', 'repo-root', 'forge'];
const REPO_SLUG_RE = /^[\w.-]+\/[\w.-]+$/;

export class UsageError extends Error {}

export type PriorVerdictCliArgs = {
  issueFile: string;
  repo: string;
  repoRoot: string;
  forge: ForgeType;
};

export const parseCliArgs = (argv: string[]): PriorVerdictCliArgs => {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--' || !arg.startsWith('--')) throw new UsageError(`unexpected argument: ${arg}`);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) i += 1;
  }

  const required = (name: string): string => {
    try {
      return requireFlag(flags, name);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
  };

  const issueFile = required('issue-file');
  if (issueFile.trim() === '') throw new UsageError('--issue-file requires a non-empty path');

  const repo = required('repo');
  if (!REPO_SLUG_RE.test(repo)) throw new UsageError('--repo needs owner/name');

  const repoRoot = required('repo-root');
  if (repoRoot.trim() === '' || !path.isAbsolute(repoRoot)) {
    throw new UsageError('--repo-root requires an absolute path');
  }

  const rawForge = flags.forge;
  let forge: ForgeType = 'github';
  if (rawForge !== undefined) {
    if (rawForge === true || rawForge.trim() === '') {
      throw new UsageError('--forge requires a value (github, gitea, or gitlab)');
    }
    if (!isForgeType(rawForge)) {
      throw new UsageError(`invalid --forge "${rawForge}" (expected github, gitea, or gitlab)`);
    }
    forge = rawForge;
  }

  return { issueFile, repo, repoRoot, forge };
};

export const readAdrFile = (repoRoot: string, adr: string): AdrInfo | null => {
  const dir = path.join(repoRoot, 'documentation', 'decisions');
  if (!fs.existsSync(dir)) return null;
  const file = fs.readdirSync(dir).find((f) => f.startsWith(`${adr}-`) && f.endsWith('.md'));
  if (!file) return null;
  const fm = parseFrontmatterFields(parseMdFrontmatter(fs.readFileSync(path.join(dir, file), 'utf-8')).frontmatter);
  return { status: fm.status ?? '', reviewTrigger: fm.review_trigger ?? '' };
};

export const githubLookup = (repo: string, number: number): IssueInfo | null => {
  try {
    return { state: viewIssue(repo, number).state.toUpperCase() };
  } catch (error) {
    console.error(`prior-verdict: ${repo}#${number} not read: ${errorLine(error)}`);
    return null;
  }
};

export const main = (argv: string[] = process.argv.slice(2)): void => {
  try {
    const { issueFile, repo, repoRoot, forge } = parseCliArgs(argv);
    const issue = readJsonFile(issueFile, 'issue file') as { number: number; body?: string };
    const result = evaluatePriorVerdicts(detectCitations(issue.body ?? '', repo, issue.number), {
      campaignRepo: repo,
      selfIssue: issue.number,
      readAdr: (adr) => readAdrFile(repoRoot, adr),
      lookupIssue: forge === 'github' ? githubLookup : () => null,
    });
    console.log(JSON.stringify(result));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`prior-verdict: ${message}`);
    if (e instanceof UsageError) {
      console.error(USAGE);
      process.exit(2);
    }
    process.exit(1);
  }
};

if (import.meta.main) main();
