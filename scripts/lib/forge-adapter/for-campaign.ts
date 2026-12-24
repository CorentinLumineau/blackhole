import * as path from 'path';
import { campaignConfig, hostIssue } from '../boundary.ts';
import { isForgeType, resolveForgeForRepo } from '../forge-detection.ts';
import { createForgeAdapter } from './index.ts';
import type { ForgeAdapter } from './types.ts';

/** The adapter of a campaign's forge: detected from the repo's remote, else `config.forge`, else GitHub. Throws when the campaign's boundary leaves that forge's host out. */
export function adapterForCampaign(campaignDir: string, config: { repo: string; forge?: string }): ForgeAdapter {
  const outside = hostIssue(campaignDir, { ...campaignConfig(campaignDir), ...config });
  if (outside) throw new Error(outside);
  const checkout = path.dirname(path.resolve(campaignDir));
  const resolved = resolveForgeForRepo(checkout, config.forge);
  const forge = resolved.ok ? resolved.forge : config.forge && isForgeType(config.forge) ? config.forge : 'github';
  return createForgeAdapter({ repo: config.repo, forge, checkout });
}
