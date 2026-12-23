import * as fs from 'fs';
import { flagValues } from './argv-flags.ts';
import { reviewTargetPath } from './concern-slug.ts';

// Whether a pull request shows that it was reviewed: it adds or changes the review document of an issue it links, or its body says
// why there is none. Presence only: what the document says is checked against the ledger, which CI does not have
// (`check-review-artifact.ts`).

export type LinkedIssue = { number: number; title: string };

/** A reason holds a letter or digit; the `<reason>` placeholder is none. */
const SKIPPED = /^Review: skipped,[^<\n]*[\p{L}\p{N}]/mu;
/** What a reader of the rendered body does not see as its text: HTML comments and code fences, an unclosed one up to the end. */
const NOT_SHOWN = /<!--[\s\S]*?(?:-->|$)|(?<![^\n]) {0,3}(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\r?\n|$)|$)/g;

/** Why the pull request shows no review, or null when it does. */
export const missingReviewTrace = (files: string[], body: string, issues: LinkedIssue[]): string | null => {
  if (SKIPPED.test(body.replace(NOT_SHOWN, ''))) return null;
  const expected = issues.map(({ number, title }) => reviewTargetPath(title, number));
  if (!expected.length || expected.some((file) => files.includes(file))) return null;
  return `no review document (${expected.join(' or ')}). It is added after the review, before the merge; if none is wanted, say so in the body with 'Review: skipped, <reason>'`;
};

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const read = (name: string): string => {
    const [file] = flagValues(argv, name);
    if (!file) throw new Error(`review-trace: --${name} <path> is required`);
    return fs.readFileSync(file, 'utf8');
  };
  const lines = (name: string): string[] => read(name).split('\n').filter(Boolean);
  const issues = lines('issues-file').map((line) => {
    const [number = '', ...title] = line.split('\t');
    return { number: Number(number), title: title.join('\t') };
  });
  const missing = missingReviewTrace(lines('files-file'), read('body-file'), issues);
  if (missing) {
    console.error(missing);
    process.exit(1);
  }
}
