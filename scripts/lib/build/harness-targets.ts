import * as path from 'path';
import { projectIdentity } from '../../project-identity.ts';
import { minimalTreeErrors, piTreeErrors } from '../../tree-shape.ts';
import {
  root, MINIMAL_DISTRIBUTION_ROOT, MINIMAL_VCODES,
  PI_DISTRIBUTION_ROOT, PI_DISTRIBUTION_AGENT_DIR, PI_DISTRIBUTION_VCODES,
} from './paths.ts';
import { buildPiManifest } from './manifests.ts';
import { compileMinimalTree, writeGeminiManifest } from './trees.ts';
import { finalizeAgentPluginsBundle } from './plugin-runtime.ts';
import { finalizeMinimalBundle } from './minimal-runtime.ts';
import { compileAgentPluginsSkillTree } from './targets.ts';

const version = projectIdentity.version;

/** Compiles and finalizes the minimal-harness tree into `destRoot` (no shape validation). */
export const compileMinimalBundleInto = (destRoot: string) => {
  compileMinimalTree(destRoot, MINIMAL_VCODES);
  finalizeMinimalBundle(destRoot);
};

// Target G: minimal-harness distribution (#2380) — unconditional, like the Claude marketplace bundle.
export const compileMinimalTarget = () => {
  console.log('Compiling Target G (minimal harness — plugins/blackhole-minimal/)...');
  const destRoot = path.join(root, MINIMAL_DISTRIBUTION_ROOT);
  compileMinimalBundleInto(destRoot);
  const errors = minimalTreeErrors(destRoot);
  if (errors.length) throw new Error(errors.join('; '));
};

/** Compiles the Pi package tree into `destRoot` (no shape validation): the agent-plugins skill tree,
 * finalized by the shared agent-plugins runtime step (the install-root note is identical), plus a Pi `package.json`. */
export const compilePiBundleInto = (destRoot: string, pkgVersion: string = version) => {
  compileAgentPluginsSkillTree(destRoot, PI_DISTRIBUTION_AGENT_DIR, PI_DISTRIBUTION_VCODES);
  finalizeAgentPluginsBundle(destRoot);
  writeGeminiManifest(path.join(destRoot, 'package.json'), buildPiManifest(pkgVersion));
};

// Target H: Pi package (#2381) — unconditional, like the minimal tree.
export const compilePiTarget = () => {
  console.log('Compiling Target H (Pi package — plugins/blackhole-pi/)...');
  const destRoot = path.join(root, PI_DISTRIBUTION_ROOT);
  compilePiBundleInto(destRoot);
  const errors = piTreeErrors(destRoot);
  if (errors.length) throw new Error(errors.join('; '));
};
