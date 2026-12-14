import * as path from 'path';
import { minimalTreeErrors } from '../../tree-shape.ts';
import {
  root, MINIMAL_DISTRIBUTION_ROOT, MINIMAL_VCODES,
} from './paths.ts';
import { compileMinimalTree } from './trees.ts';
import { finalizeMinimalBundle } from './minimal-runtime.ts';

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
