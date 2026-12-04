import * as fs from 'fs';
import { parseFlags } from './argv-flags.ts';

// A group PR's body `Closes` set must equal the set of issues its commits name (one commit per
// issue). The commit messages are the independent source: CI has no queue, and the body and a
// `Group:` line would come from the same author. Pure helpers plus a CLI for scripts/pr-lint.sh.

const CLOSING = /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):? +#(\d+)/gi;
const PART_OF = /\bpart of +#(\d+)/gi;

const numbers = (text: string, pattern: RegExp): number[] => [...text.matchAll(pattern)].map((m) => Number(m[1]));

const sorted = (ids: Iterable<number>): number[] => [...new Set(ids)].sort((a, b) => a - b);

const fmt = (ids: number[]): string => `{${ids.map((n) => `#${n}`).join(' ')}}`;

/** Issues a text names with a closing keyword (`Closes #N`) or `Part of #N`. */
export const namedIssues = (text: string): number[] => sorted([...numbers(text, CLOSING), ...numbers(text, PART_OF)]);

/**
 * `null` when the body's Closes set equals what the commits name, or when no commit names an
 * issue (today's single-issue PRs); otherwise the failure message.
 */
export function closesMismatch(closes: number[], commitMessages: string[]): string | null {
  const named = namedIssues(commitMessages.join('\n'));
  if (named.length === 0) return null;
  const body = sorted(closes);
  const missing = named.filter((n) => !body.includes(n));
  const extra = body.filter((n) => !named.includes(n));
  if (missing.length === 0 && extra.length === 0) return null;
  return `PR body Closes ${fmt(body)} differs from the issues its commits name ${fmt(named)}: missing ${fmt(missing)}, extra ${fmt(extra)}.`;
}

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const closes = typeof flags.closes === 'string' ? flags.closes : null;
  const commitsFile = typeof flags['commits-file'] === 'string' ? flags['commits-file'] : null;
  if (closes === null || commitsFile === null) {
    console.error('Usage: bun run scripts/lib/group-closes.ts --closes "<n n ...>" --commits-file <path>');
    process.exit(2);
  }
  const ids = closes!.split(/\s+/).filter(Boolean).map(Number);
  const message = closesMismatch(ids, [fs.readFileSync(commitsFile!, 'utf-8')]);
  if (message) {
    console.error(message);
    process.exit(1);
  }
}
