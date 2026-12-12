import { execFileSync } from 'child_process';
import { FIRST_PARENT_LOG_FORMAT, parseFirstParentLog } from './release-policy.ts';
import { discoverTrailers, proposeVersionBump, type VersionBumpModel, type VersionBumpProposal } from './version-bump-model.ts';

const COMMIT_LIMIT = 50;

export type ReleaseDiscovery = {
  commits: number;
  trailers: { key: string; count: number }[];
  proposal: VersionBumpProposal;
};

/**
 * Reads the last 50 first-parent commit messages of `repoRoot` and returns the PR trailers found in
 * them and the version bump they call for under `model`. Throws when `git log` fails.
 */
export function readReleaseDiscovery(repoRoot: string, model: VersionBumpModel): ReleaseDiscovery {
  const raw = execFileSync('git', ['log', '--first-parent', `-n${COMMIT_LIMIT}`, `--format=${FIRST_PARENT_LOG_FORMAT}`], { cwd: repoRoot, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
  const messages = parseFirstParentLog(raw).map((commit) => (commit.body === '' ? commit.subject : `${commit.subject}\n\n${commit.body}`));
  return { commits: messages.length, trailers: discoverTrailers(messages), proposal: proposeVersionBump({ messages, model }) };
}
