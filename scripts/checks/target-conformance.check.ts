import { root, type CheckResult } from './check-utils.ts';
import { COMMITTED_TARGET_TREES } from '../lib/build/paths.ts';
import { allTargetConformanceErrors } from '../lib/eval/target-conformance.ts';
import { runFullBuildOnce } from '../lib/check-common.ts';

// V-TARGET-01: every compiled harness target (COMMITTED_TARGET_TREES) passes smoke conformance:
// tree present, skill entry + vcodes + agents shipped, compiled prose expanded and free of
// cross-harness citations, and every declared agent, skill and hook loads. Offline and
// deterministic; a target added to the registry without a smoke spec fails here. What "loads"
// covers: documentation/runbooks/e2e-suite.md § Build-tree load check (T4).

const checkTargetConformance = (): CheckResult => {
  if (process.env.VERIFY_SKIP_BUILD !== '1') {
    const build = runFullBuildOnce();
    if (!build.ok) return { id: 'V-TARGET-01', ok: false, detail: `build failed: ${build.output}` };
  }
  const errors = allTargetConformanceErrors(root, COMMITTED_TARGET_TREES);
  return errors.length ? { id: 'V-TARGET-01', ok: false, detail: errors.join('; ') } : { id: 'V-TARGET-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkTargetConformance()];
