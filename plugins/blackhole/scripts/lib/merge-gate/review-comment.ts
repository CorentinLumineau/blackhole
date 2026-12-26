import type { IssueComment } from '../forge-adapter/types.ts';
import { OWNER_ASSOCIATIONS } from '../forge-sync.ts';

// The pull request comment that shows a recorded review verdict to a session that lacks the campaign
// state. Its first line is a marker built from what `record-review.ts` recorded, never typed by an agent.
// It states that a review was recorded; it proves nothing about who wrote it, since agents share one account.

export type ReviewMark = { head_sha: string; status: string; reviewer: string | null };
type Finding = { severity?: unknown; vcode?: unknown; file?: unknown; line?: unknown; summary?: unknown };

const MARKER = /^<!-- blackhole:review head=([0-9a-f]{40}) status=(approved|changes_requested|rethink) reviewer=([\w:.-]+) -->/;
const AGENT = /^[\w:.-]+$/;

/** One line of text that notifies nobody and opens no HTML comment. */
const inline = (value: unknown): string =>
  String(value ?? '').replace(/\s+/g, ' ').replace(/<!--/g, '&lt;!--').replace(/@(?=\w)/g, '@\u200b').trim();

export const renderReviewComment = (input: { head: string; status: string; reviewerAgent?: string; findings: Finding[] }): string => {
  const head = input.head.toLowerCase();
  const reviewer = input.reviewerAgent !== undefined && AGENT.test(input.reviewerAgent) ? input.reviewerAgent : 'unknown';
  const rows = input.findings.map((f) => {
    const at = inline(f.file) + (f.line === undefined || f.line === null ? '' : `:${inline(f.line)}`);
    return `- **${inline(f.severity)}** ${inline(f.vcode)} \`${at}\`: ${inline(f.summary)}`;
  });
  return [
    `<!-- blackhole:review head=${head} status=${input.status} reviewer=${reviewer} -->`,
    `**Review: ${input.status.replace('_', ' ')}** at \`${head}\``,
    '',
    ...(rows.length ? rows : ['No findings.']),
    '',
  ].join('\n');
};

/** The newest review mark among `comments` (oldest first), or null. Anyone can comment on a public repository, so only an author with a role in it counts. */
export const latestReviewMark = (comments: readonly IssueComment[]): ReviewMark | null => {
  for (const comment of [...comments].reverse()) {
    if (!OWNER_ASSOCIATIONS.has((comment.authorAssociation ?? '').toUpperCase())) continue;
    const match = MARKER.exec(comment.body);
    if (match) return { head_sha: match[1], status: match[2], reviewer: match[3] === 'unknown' ? null : match[3] };
  }
  return null;
};
