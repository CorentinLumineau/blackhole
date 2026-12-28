import * as fs from 'fs';
import * as path from 'path';
import { root } from './paths.ts';
import { readPart } from './status-dashboard.ts';

/** Directory of the authoring parts, relative to `workflows/`. No reader of `workflows/*.js` descends into it, so no part ships. */
export const CAMPAIGN_CHAINS_SRC_SUBDIR = path.join('src', 'campaign-chains');

/**
 * Ordered parts of `workflows/campaign-chains.js`. The `Workflow` tool runs one file that starts with
 * `export const meta`, so a part is a text fragment of one shared scope, not a module: a statement
 * that runs at load time may only use names of an earlier part.
 */
export const CAMPAIGN_CHAINS_PARTS = [
  'meta.js',
  'schemas.js',
  'helpers.js',
  'validate.js',
  'context.js',
  'route.js',
  'plan.js',
  'design.js',
  'decide.js',
  'dispatch.js',
  'main.js',
] as const;

const WORKFLOWS_DIR = path.join(root, 'workflows');

/** Joins the parts in `srcDir` with one blank line between them. */
export const assembleCampaignChains = (srcDir: string = path.join(WORKFLOWS_DIR, CAMPAIGN_CHAINS_SRC_SUBDIR)): string =>
  `${CAMPAIGN_CHAINS_PARTS.map((file) => readPart(srcDir, file, 'assembleCampaignChains')).join('\n\n')}\n`;

/** Writes the assembled `campaign-chains.js` into `workflowsDir` from its parts below it. */
export const syncCampaignChains = (workflowsDir: string = WORKFLOWS_DIR): string => {
  const assembled = assembleCampaignChains(path.join(workflowsDir, CAMPAIGN_CHAINS_SRC_SUBDIR));
  fs.writeFileSync(path.join(workflowsDir, 'campaign-chains.js'), assembled, 'utf-8');
  return assembled;
};
