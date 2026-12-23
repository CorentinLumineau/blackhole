import { findRelatedDocs, DEFAULT_RELATED_LIMIT } from './lib/doc-related.ts';
import * as path from 'path';
import { parseFlags } from './lib/argv-flags.ts';
import { issueTitle } from './lib/stage-document.ts';

// CLI for the advisory documentation lookup: prints one JSON object, never writes a file. Exit 0
// whenever it can run (an empty corpus is a valid result), exit 2 on bad flags.
const USAGE = 'usage: doc-related.ts --issue <n> [--repo-root <path>] [--campaign-dir <path>] [--limit <n>] [--title <issue title>]\nWithout --title it is read from <campaign-dir>/queue.json (default <repo-root>/.blackhole)';

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  const issue = Number(typeof flags.issue === 'string' ? flags.issue : 0);
  const limit = Number(typeof flags.limit === 'string' ? flags.limit : DEFAULT_RELATED_LIMIT);
  if (!Number.isInteger(issue) || !Number.isInteger(limit) || limit < 1) {
    console.error(USAGE);
    process.exit(2);
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd();
  const campaignDir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : path.join(repoRoot, '.blackhole');
  let title: string;
  try {
    title = issueTitle(campaignDir, issue, typeof flags.title === 'string' ? flags.title : undefined);
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  console.log(JSON.stringify(findRelatedDocs({ repoRoot, title, issue, limit }), null, 2));
};

main();
