import type { SquashCommit } from '../attribution.ts';
import { runGhApiRestJson } from '../forge-adapter/cli.ts';

/** What a squash commit body is built from: the pull request's commits, description and author. */
export type SquashSource = { commits: SquashCommit[]; prBody: string; prAuthorLogin?: string };

type RestCommitRow = {
  commit: { message: string; author: { name: string; email: string } | null };
  author: { login?: string } | null;
};
type RestPrSource = { body: string | null; user: { login?: string } | null; commits: number };

const PAGE_SIZE = 100;

/**
 * Reads the squash source over GitHub REST. Throws on a failed read and on a commit list shorter than the pull
 * request's own count (the endpoint stops at 250), so an unseen author is never read as a clean one.
 */
export const readSquashSource = (repo: string, pr: number): SquashSource => {
  const row = runGhApiRestJson<RestPrSource>('GET', `repos/${repo}/pulls/${pr}`);
  const rows: RestCommitRow[] = [];
  for (let page = 1; ; page++) {
    const batch = runGhApiRestJson<RestCommitRow[]>('GET', `repos/${repo}/pulls/${pr}/commits?per_page=${PAGE_SIZE}&page=${page}`);
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  if (rows.length < row.commits) throw new Error(`PR #${pr}: only ${rows.length} of ${row.commits} commits listed`);
  return {
    commits: rows.map((r) => ({
      message: r.commit.message,
      author: { name: r.commit.author?.name ?? '', email: r.commit.author?.email ?? '', ...(r.author?.login ? { login: r.author.login } : {}) },
    })),
    prBody: row.body ?? '',
    ...(row.user?.login ? { prAuthorLogin: row.user.login } : {}),
  };
};
