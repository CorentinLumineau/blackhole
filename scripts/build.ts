// CLI entry for `bun run build` — orchestration only (issue #378). Import build symbols from
// `scripts/lib/build/*` directly; this file does not re-export.
import * as path from 'path';
import { determineBuildTargets, cleanBuildDirectories } from './lib/build/clean.ts';
import {
  compileSkillsTarget,
  compileCursorTarget,
  compileClaudeNativeTarget,
  compileClaudeMarketplaceTarget,
  compileGeminiTargets,
  generateClaudePluginManifests,
} from './lib/build/targets.ts';
import { finalizeSkillsRootTrees, skillsRootInvocationErrors } from './lib/build/skills-plugin-runtime.ts';
import { copyBundledSkills } from './lib/build/trees.ts';
import { syncCampaignChains } from './lib/build/campaign-chains.ts';
import { syncStatusDashboardTemplate } from './lib/build/status-dashboard.ts';
import { root } from './lib/build/paths.ts';

const main = () => {
  const targets = determineBuildTargets();
  cleanBuildDirectories(targets);
  syncStatusDashboardTemplate();
  syncCampaignChains();
  compileSkillsTarget();
  compileCursorTarget();
  finalizeSkillsRootTrees();
  const bare = skillsRootInvocationErrors();
  if (bare.length) throw new Error(bare.join('; '));
  copyBundledSkills(root);
  copyBundledSkills(path.join(root, '.cursor'));
  compileClaudeNativeTarget();
  copyBundledSkills(path.join(root, '.claude'));
  const claudeDistRoot = compileClaudeMarketplaceTarget();
  compileGeminiTargets(targets.gemini);
  generateClaudePluginManifests(claudeDistRoot);

  console.log('Build compilation completed successfully!');
};

if (import.meta.main) {
  main();
}
