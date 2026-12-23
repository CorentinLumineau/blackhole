import * as path from 'path';
import { projectIdentity } from '../../project-identity.ts';
import { CLAUDE_DISTRIBUTION_ROOT, DISTRIBUTION_ROOT } from './paths.ts';

export const buildGeminiPluginManifest = (pkgVersion: string) => ({
  $schema: 'https://antigravity.google/schemas/v1/plugin.json',
  name: projectIdentity.name,
  description: projectIdentity.description,
  version: pkgVersion,
  author: { name: 'blackhole contributors' },
  license: 'Apache-2.0',
  keywords: [projectIdentity.name, 'gemini', ...projectIdentity.keywordsBase],
});

export const buildClaudePluginManifest = (pkgVersion: string) => ({
  name: projectIdentity.name,
  description: projectIdentity.description,
  version: pkgVersion,
  author: { name: 'blackhole contributors' },
  license: 'Apache-2.0',
  keywords: [projectIdentity.name, 'claude-code', ...projectIdentity.keywordsBase],
});

/** `source` points at the isolated Claude marketplace bundle (ADR-009, issue #262) rather than
 * the repo root — Claude Code resolves a relative `"./..."` source against the marketplace root
 * (the dir containing `.claude-plugin/`), so this keeps maintainer-only repo-root `.claude/`
 * content out of every consumer's install surface. */
export const buildClaudeMarketplace = (pluginMeta: ReturnType<typeof buildClaudePluginManifest>) => ({
  name: `${projectIdentity.name}-marketplace`,
  description: 'Blackhole Marketplace',
  owner: { name: 'CorentinLumineau' },
  plugins: [{ ...pluginMeta, source: `./${CLAUDE_DISTRIBUTION_ROOT.split(path.sep).join('/')}` }],
});

const topLevelVersion = (json: unknown): string | undefined => (json as { version?: string }).version;

/**
 * Every manifest the build writes that carries the plugin version. `release.ts` derives its
 * version-sync check from this list; `release.test.ts` fails when a tracked versioned manifest
 * is missing from it.
 */
export const VERSIONED_MANIFESTS: Array<{ path: string; versionOf: (json: unknown) => string | undefined }> = [
  { path: '.claude-plugin/plugin.json', versionOf: topLevelVersion },
  {
    path: '.claude-plugin/marketplace.json',
    versionOf: (json) => (json as { plugins?: Array<{ version?: string }> }).plugins?.[0]?.version,
  },
  { path: '.gemini-plugin/plugin.json', versionOf: topLevelVersion },
  { path: path.posix.join(...DISTRIBUTION_ROOT.split(path.sep), 'plugin.json'), versionOf: topLevelVersion },
  {
    path: path.posix.join(...CLAUDE_DISTRIBUTION_ROOT.split(path.sep), '.claude-plugin', 'plugin.json'),
    versionOf: topLevelVersion,
  },
];
