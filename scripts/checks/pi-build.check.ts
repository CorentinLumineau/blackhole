import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { PI_DISTRIBUTION_ROOT } from '../lib/build/paths.ts';
import { pluginRuntimeErrors } from '../lib/build/plugin-runtime.ts';
import { piTreeErrors } from '../tree-shape.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';

// V-PI-01 (#2381): Pi package tree shape and runtime parity, modeled on agent-plugins-build.check.ts.

export const evaluatePiBundle = (destRoot: string): string[] => [
  ...piTreeErrors(destRoot),
  ...pluginRuntimeErrors({
    label: 'pi bundle',
    destRoot,
    checkBundledTemplates: true,
    forbiddenCitationPrefix: `${PI_DISTRIBUTION_ROOT.split(path.sep).join('/')}/`,
  }),
];

const checkPiBundle = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) return { id: 'V-PI-01', ok: false, detail: `build failed: ${build.output}` };
  }
  const bundleRoot = path.join(root, PI_DISTRIBUTION_ROOT);
  if (!fs.existsSync(bundleRoot)) return { id: 'V-PI-01', ok: false, detail: `${PI_DISTRIBUTION_ROOT} missing` };
  const errors = evaluatePiBundle(bundleRoot);
  return errors.length ? { id: 'V-PI-01', ok: false, detail: errors.join('; ') } : { id: 'V-PI-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkPiBundle()];
