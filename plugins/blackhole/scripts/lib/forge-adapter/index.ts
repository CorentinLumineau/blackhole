export type { ForgeAdapter, ForgeIssue, IssueCreateParams } from './types.ts';

export { GitHubForgeAdapter, createGitHubAdapter } from './github.ts';
export { GiteaForgeAdapter } from './gitea.ts';
export { GitLabForgeAdapter } from './gitlab.ts';

import { createGiteaAdapter } from './gitea.ts';
import { createGitLabAdapter } from './gitlab.ts';
import { createGitHubAdapter } from './github.ts';
import type { ForgeAdapter, ForgeAdapterConfig } from './types.ts';

export function createForgeAdapter(config: ForgeAdapterConfig): ForgeAdapter {
  const forge = config.forge ?? 'github';
  if (forge === 'github') return createGitHubAdapter(config.repo);
  if (forge === 'gitea') return createGiteaAdapter(config.repo, config.checkout);
  if (forge === 'gitlab') return createGitLabAdapter(config.repo);
  throw new Error(`unsupported forge "${forge}"`);
}
