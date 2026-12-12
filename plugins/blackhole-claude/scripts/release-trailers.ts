import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { FIRST_PARENT_LOG_FORMAT, parseFirstParentLog } from './lib/release-policy.ts';
import { discoverTrailers, proposeVersionBump, readReleaseContract } from './lib/version-bump-model.ts';

// Reads the last 50 first-parent commit messages and prints the PR trailers found in them and the
// version bump they call for, as one JSON object on stdout.

const COMMIT_LIMIT = 50;

export function main(argv: string[]): void {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['repo-root']);
  if (unknown.length > 0) throw new Error(`Unknown argument: --${unknown[0]}`);
  const repoRoot = path.resolve(typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());
  const configPath = path.join(repoRoot, '.blackhole', 'config.json');
  const contract = readReleaseContract(fs.existsSync(configPath) ? readJsonFile(configPath) : {});
  const raw = execFileSync('git', ['log', '--first-parent', `-n${COMMIT_LIMIT}`, `--format=${FIRST_PARENT_LOG_FORMAT}`], { cwd: repoRoot, encoding: 'utf-8' });
  const messages = parseFirstParentLog(raw).map((commit) => (commit.body === '' ? commit.subject : `${commit.subject}\n\n${commit.body}`));
  const result = {
    commits: messages.length,
    trailers: discoverTrailers(messages),
    proposal: proposeVersionBump({ messages, model: contract.versionBump.model }),
  };
  console.log(JSON.stringify(result));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
