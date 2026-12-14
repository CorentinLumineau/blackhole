import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { MINIMAL_DISTRIBUTION_ROOT } from '../lib/build/paths.ts';
import { pluginRuntimeErrors } from '../lib/build/plugin-runtime.ts';
import { minimalTreeErrors } from '../tree-shape.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';

// V-MINIMAL-01 (#2380): minimal-harness tree shape (no hooks, no manifests) and runtime parity.

export const evaluateMinimalBundle = (destRoot: string): string[] => [
  ...minimalTreeErrors(destRoot),
  ...pluginRuntimeErrors({
    label: 'minimal bundle',
    destRoot,
    checkBundledTemplates: true,
    requirePatterns: false,
    forbiddenCitationPrefix: `${MINIMAL_DISTRIBUTION_ROOT.split(path.sep).join('/')}/`,
  }),
];

const checkMinimalBundle = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) return { id: 'V-MINIMAL-01', ok: false, detail: `build failed: ${build.output}` };
  }
  const bundleRoot = path.join(root, MINIMAL_DISTRIBUTION_ROOT);
  if (!fs.existsSync(bundleRoot)) return { id: 'V-MINIMAL-01', ok: false, detail: `${MINIMAL_DISTRIBUTION_ROOT} missing` };
  const errors = evaluateMinimalBundle(bundleRoot);
  return errors.length ? { id: 'V-MINIMAL-01', ok: false, detail: errors.join('; ') } : { id: 'V-MINIMAL-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkMinimalBundle()];
