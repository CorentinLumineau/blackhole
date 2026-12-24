#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { campaignDirOf, guardForge } from './lib/boundary.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './lib/build/content.ts';
import { errorLine } from './lib/error-line.ts';
import { viewIssue } from './lib/forge-adapter/github-rest.ts';
import { readJsonFile } from './lib/fs.ts';
import { detectCitations, evaluatePriorVerdicts, type AdrInfo, type IssueInfo } from './lib/prior-verdict.ts';

// Prior-verdict check (phase-handle.md § Prior-verdict check). Prints the `evaluatePriorVerdicts`
// JSON for one issue; `park` is the payload for `campaign-record.ts park --json-in -`. Read-only:
// it never closes, labels or comments. ADRs resolve from `<repo-root>/documentation/decisions/`;
// issue and PR citations resolve through `gh api` on a GitHub campaign, and stay `unresolved` on
// another forge. Exit 0 checked, 1 failed, 2 bad usage.
const USAGE = 'usage: bun run scripts/prior-verdict.ts --issue-file <issue.json> --repo <owner/name> --repo-root <abs checkout> [--forge github|gitea|gitlab]';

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

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['issue-file', 'repo', 'repo-root', 'forge']);
  try {
    if (unknown.length > 0) throw new Error(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
    const issueFile = requireFlag(flags, 'issue-file');
    const repo = requireFlag(flags, 'repo');
    const repoRoot = requireFlag(flags, 'repo-root');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('--repo needs owner/name');
    const forge = typeof flags.forge === 'string' ? flags.forge : 'github';
    if (forge === 'github') guardForge(campaignDirOf(repoRoot));
    const issue = readJsonFile(issueFile, 'issue file') as { number: number; body?: string };
    const result = evaluatePriorVerdicts(detectCitations(issue.body ?? '', repo, issue.number), {
      campaignRepo: repo,
      selfIssue: issue.number,
      readAdr: (adr) => readAdrFile(repoRoot, adr),
      lookupIssue: forge === 'github' ? githubLookup : () => null,
    });
    console.log(JSON.stringify(result));
  } catch (e) {
    const message = (e as Error).message;
    console.error(`prior-verdict: ${message}`);
    process.exit(message.startsWith('missing required flag') || message.startsWith('unknown flag') ? (console.error(USAGE), 2) : 1);
  }
}
