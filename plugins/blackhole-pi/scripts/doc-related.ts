import { findRelatedDocs, DEFAULT_RELATED_LIMIT } from './lib/doc-related.ts';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';

// CLI for the advisory documentation lookup: prints one JSON object, never writes a file. Exit 0
// whenever it can run (an empty corpus is a valid result), exit 2 on bad flags.
const USAGE = 'usage: doc-related.ts --title <issue title> [--issue <n>] [--repo-root <path>] [--limit <n>]';

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  let title: string;
  try {
    title = requireFlag(flags, 'title');
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  const issue = Number(typeof flags.issue === 'string' ? flags.issue : 0);
  const limit = Number(typeof flags.limit === 'string' ? flags.limit : DEFAULT_RELATED_LIMIT);
  if (!Number.isInteger(issue) || !Number.isInteger(limit) || limit < 1) {
    console.error(USAGE);
    process.exit(2);
  }
  const repoRoot = typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd();
  console.log(JSON.stringify(findRelatedDocs({ repoRoot, title, issue, limit }), null, 2));
};

main();
