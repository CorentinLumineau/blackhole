import { runGhApiRestJson } from './cli.ts';
import { runGtApiJson } from './gt-cli.ts';
import { errorLine } from '../error-line.ts';
import type { ForgeType, RepoMergeSettings } from './types.ts';

/**
 * The repository's allowed merge methods, read through the forge's own REST channel (`gh api` or
 * `gt api`; Gitea names the switches `allow_merge_commits` and `allow_rebase`). Null when the
 * read fails or the forge has no reader: unreadable is never read as "allows nothing".
 * `checkout` is the working copy whose origin names the instance of a repo without a host.
 */
export const readRepoMergeSettings = (forge: ForgeType, repo: string, checkout?: string): RepoMergeSettings | null => {
  try {
    if (forge === 'github') return runGhApiRestJson<RepoMergeSettings>('GET', `repos/${repo}`);
    if (forge === 'gitea') return runGtApiJson<RepoMergeSettings>('GET', `repos/${repo.split('/').slice(-2).join('/')}`, undefined, { repo, checkout }).data;
  } catch (error) {
    console.error(`merge settings of ${repo} not read: ${errorLine(error)}`);
    return null;
  }
  return null;
};
