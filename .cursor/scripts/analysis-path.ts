import { analysisTargetPath } from './lib/concern-slug.ts';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';

// Prints the documentation path of an issue's analysis report, one line, no trailing text.
const USAGE = 'usage: analysis-path.ts --title <issue title> --issue <n> [--repo-root <path>]';

const main = (): void => {
  const flags = parseFlags(process.argv.slice(2));
  try {
    const title = requireFlag(flags, 'title');
    const issue = Number(requireFlag(flags, 'issue'));
    if (!Number.isInteger(issue) || issue < 1) throw new Error('--issue must be a positive integer');
    const repoRoot = typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd();
    console.log(analysisTargetPath(repoRoot, title, issue));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
};

main();
