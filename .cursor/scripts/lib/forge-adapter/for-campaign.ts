import * as path from 'path';
import { isForgeType, resolveForgeForRepo } from '../forge-detection.ts';
import { createForgeAdapter } from './index.ts';
import type { ForgeAdapter, ForgeAdapterConfig } from './types.ts';

export interface AdapterForCampaignOptions<TAdapter = ForgeAdapter> {
  /** When true, throw `Error(resolved.detail)` instead of falling back if forge resolution fails. */
  strict?: boolean;
  /** Optional adapter factory override for dependency injection or narrower adapter contracts. */
  createAdapter?: (config: ForgeAdapterConfig) => TAdapter;
}

/** The adapter of a campaign's forge: detected from the repo's remote, else `config.forge`, else GitHub (or throws when `strict: true`). */
export function adapterForCampaign(
  campaignDir: string,
  config: { repo: string; forge?: string },
  options?: { strict?: boolean },
): ForgeAdapter;
export function adapterForCampaign<TAdapter>(
  campaignDir: string,
  config: { repo: string; forge?: string },
  options: { strict?: boolean; createAdapter: (config: ForgeAdapterConfig) => TAdapter },
): TAdapter;
export function adapterForCampaign<TAdapter = ForgeAdapter>(
  campaignDir: string,
  config: { repo: string; forge?: string },
  options: AdapterForCampaignOptions<TAdapter> = {},
): TAdapter {
  const checkout = path.dirname(path.resolve(campaignDir));
  const resolved = resolveForgeForRepo(checkout, config.forge);
  if (!resolved.ok && options.strict) throw new Error(resolved.detail);
  const forge = resolved.ok ? resolved.forge : config.forge && isForgeType(config.forge) ? config.forge : 'github';
  const factory = options.createAdapter ?? (createForgeAdapter as (config: ForgeAdapterConfig) => TAdapter);
  return factory({ repo: config.repo, forge, checkout });
}
