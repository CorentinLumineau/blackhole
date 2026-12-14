import { readFileSync } from 'node:fs';
import { parseFlags, requireFlag } from './lib/argv-flags.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './lib/build/content.ts';
import { markdownHeadings, sectionEnd } from './lib/markdown-headings.ts';

// Exit check for the implementer's PR body (`implementer.md` § Bugfix Gate): a plan carrying
// `task_type: bugfix` needs a non-empty Root-Cause Decision Record section, or the reviewer
// blocks the PR on V-FIX-01. Pure functions below; the CLI reads two files and sets the exit code.

export const planIsBugfix = (planText: string): boolean => {
  const fields = parseFrontmatterFields(parseMdFrontmatter(planText).frontmatter);
  return fields.task_type?.replace(/^["']|["']$/g, '') === 'bugfix';
};

export const rootCauseRecordErrors = (prBody: string, planText: string): string[] => {
  if (!planIsBugfix(planText)) return [];
  const lines = prBody.split('\n');
  const headings = markdownHeadings(lines);
  const record = headings.find((h) => /^Root-Cause Decision Record\b/i.test(h.text));
  if (record === undefined) {
    return ['V-FIX-01: plan has task_type: bugfix but the PR body has no "## Root-Cause Decision Record" section'];
  }
  const content = lines.slice(record.line + 1, sectionEnd(headings, record, lines.length)).join('\n');
  return content.trim() === ''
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
  let errors: string[];
  try {
    errors = rootCauseRecordErrors(readFileSync(bodyFile, 'utf-8'), readFileSync(planFile, 'utf-8'));
  } catch (error) {
    console.error(`check-pr-body: cannot read input file: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  for (const error of errors) console.error(error);
  return errors.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
