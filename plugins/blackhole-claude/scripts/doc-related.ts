import { findRelatedDocs, DEFAULT_RELATED_LIMIT } from './lib/doc-related.ts';
import * as path from 'path';
import { parseFlags, unknownFlagKeys, type Flags } from './lib/argv-flags.ts';
import { issueTitle } from './lib/stage-document.ts';

// CLI for the advisory documentation lookup: prints one JSON object, never writes a file. Exit 0
// whenever it can run (an empty corpus is a valid result), exit 2 on bad flags.
const USAGE =
  'usage: doc-related.ts [--issue <n>] [--repo-root <path>] [--campaign-dir <path>] [--limit <n>] [--title <issue title>]\nWithout --title, --issue is required and the title is read from <campaign-dir>/queue.json (default <repo-root>/.blackhole)';

const KNOWN_FLAGS = ['issue', 'repo-root', 'campaign-dir', 'limit', 'title'];

function fail(message: string): never {
  console.error(`doc-related: ${message}\n${USAGE}`);
  process.exit(2);
}

const optionalNonEmptyString = (flags: Flags, name: string): string | undefined => {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') fail(`--${name} requires a non-empty value`);
  return value;
};

const parsePositiveInt = (raw: string, name: string): number => {
  if (!/^[1-9]\d*$/.test(raw)) fail(`--${name} must be a positive integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) fail(`--${name} must be a positive integer`);
  return parsed;
};

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);

  const rawIssue = optionalNonEmptyString(flags, 'issue');
  const givenTitle = optionalNonEmptyString(flags, 'title');
  if (rawIssue === undefined && givenTitle === undefined) fail('missing required flag --issue');
  const issue = rawIssue === undefined ? 0 : parsePositiveInt(rawIssue, 'issue');

  const rawLimit = optionalNonEmptyString(flags, 'limit');
  const limit = rawLimit === undefined ? DEFAULT_RELATED_LIMIT : parsePositiveInt(rawLimit, 'limit');

  const repoRoot = optionalNonEmptyString(flags, 'repo-root') ?? process.cwd();
  const campaignDir = optionalNonEmptyString(flags, 'campaign-dir') ?? path.join(repoRoot, '.blackhole');

  let title: string;
  try {
    title = issueTitle(campaignDir, issue, givenTitle);
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  console.log(JSON.stringify(findRelatedDocs({ repoRoot, title, issue, limit }), null, 2));
};

if (import.meta.main) {
  main();
}
