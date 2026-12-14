import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { MINIMAL_DISTRIBUTION_ROOT } from '../lib/build/paths.ts';
import { pluginRuntimeErrors } from '../lib/build/plugin-runtime.ts';
import { minimalTreeErrors } from '../tree-shape.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { MINIMAL_PATTERNS_CITED, MINIMAL_PATTERNS_REL } from '../lib/build/minimal-runtime.ts';

// V-MINIMAL-01: minimal-harness tree shape (no hooks, no manifests), staging-gate pattern data, and runtime parity.

/** The staging gate needs the pattern data; the minimal tree ships it outside hooks/. The file must
 * exist and no compiled prose may still send the gate to a path this tree does not carry. */
export const minimalPatternErrors = (destRoot: string): string[] => {
  const errors: string[] = [];
  if (!fs.existsSync(path.join(destRoot, MINIMAL_PATTERNS_REL))) errors.push(`missing ${MINIMAL_PATTERNS_REL}`);
  for (const file of walkFilesAbs(destRoot)) {
    if (!file.endsWith('.md')) continue;
    const text = fs.readFileSync(file, 'utf-8');
    for (const stale of ['`/hooks/patterns/file-patterns.json`', '`templates/hooks/pretooluse/patterns/file-patterns.json`']) {
      if (text.includes(stale)) errors.push(`${path.relative(destRoot, file).split(path.sep).join('/')} cites ${stale}, not ${MINIMAL_PATTERNS_CITED}`);
    }
  }
  return errors;
};

export const evaluateMinimalBundle = (destRoot: string): string[] => [
  ...minimalTreeErrors(destRoot),
  ...minimalPatternErrors(destRoot),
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
