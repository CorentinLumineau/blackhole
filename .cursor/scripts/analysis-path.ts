import * as path from 'path';
import { analysisTargetPath } from './lib/concern-slug.ts';
import { issueTitle } from './lib/stage-document.ts';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';

// Prints the documentation path of an issue's analysis report, one line, no trailing text.
const USAGE = 'usage: analysis-path.ts --issue <n> [--repo-root <path>] [--campaign-dir <path>] [--title <issue title>]\nWithout --title it is read from <campaign-dir>/queue.json (default <repo-root>/.blackhole)';

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  try {
    const issue = Number(requireFlag(flags, 'issue'));
    if (!Number.isInteger(issue) || issue < 1) throw new Error('--issue must be a positive integer');
    const repoRoot = typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd();
    const campaignDir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : path.join(repoRoot, '.blackhole');
    const title = issueTitle(campaignDir, issue, typeof flags.title === 'string' ? flags.title : undefined);
    console.log(analysisTargetPath(repoRoot, title, issue));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
};

main();
