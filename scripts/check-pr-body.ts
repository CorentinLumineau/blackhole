import { readFileSync } from 'node:fs';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';

// Exit check for the implementer's PR body (`implementer.md` § Bugfix Gate): a plan carrying
// `task_type: bugfix` needs a non-empty Root-Cause Decision Record section, or the reviewer
// blocks the PR on V-FIX-01. Pure functions below; the CLI reads two files and sets the exit code.

const RECORD_HEADING = /^#{1,6}[ \t]+Root-Cause Decision Record\b.*$/im;
const ANY_HEADING = /^#{1,6}[ \t]+\S/m;

export const planIsBugfix = (planText: string): boolean => {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(planText);
  return frontmatter !== null && /^task_type:[ \t]*["']?bugfix["']?[ \t]*$/m.test(frontmatter[1]);
};

export const rootCauseRecordErrors = (prBody: string, planText: string): string[] => {
  if (!planIsBugfix(planText)) return [];
  const heading = RECORD_HEADING.exec(prBody);
  if (heading === null) {
    return ['V-FIX-01: plan has task_type: bugfix but the PR body has no "## Root-Cause Decision Record" section'];
  }
  const afterHeading = prBody.slice(heading.index + heading[0].length);
  const next = ANY_HEADING.exec(afterHeading);
  const section = next === null ? afterHeading : afterHeading.slice(0, next.index);
  return section.trim() === ''
    ? ['V-FIX-01: the "Root-Cause Decision Record" section in the PR body is empty (root cause, alternatives considered, why this fix)']
    : [];
};

export function main(argv: string[]): number {
  let bodyFile: string;
  let planFile: string;
  try {
    const flags = parseFlags(argv);
    bodyFile = requireFlag(flags, 'body-file');
    planFile = requireFlag(flags, 'plan');
  } catch (error) {
    console.error(`check-pr-body: ${error instanceof Error ? error.message : String(error)}`);
    console.error('usage: bun run scripts/check-pr-body.ts --body-file <pr-body.md> --plan <plan.md>');
    return 2;
  }
  const errors = rootCauseRecordErrors(readFileSync(bodyFile, 'utf-8'), readFileSync(planFile, 'utf-8'));
  for (const error of errors) console.error(error);
  return errors.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
