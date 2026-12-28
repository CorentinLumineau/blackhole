import { CADENCE_THRESHOLD } from './lib/release-policy.ts';
import { commitVerified, verifyFreshness } from './lib/release-cadence/freshness.ts';
import {
  CadenceAbortError,
  createDefaultReleaseCadenceDeps,
  formatCadenceUsage,
  parseCadenceArgs,
  parseLatestVTagList,
  releaseCommitPaths,
  releaseStateVia,
  type CadenceAnchor,
  type CadenceEvaluation,
  type CadenceJsonStatus,
  type CliArgs,
  type ReleaseCadenceDeps,
  type ReleaseState,
} from './lib/release-cadence/deps.ts';
import {
  dryRunStatus,
  isAlreadyPreparedCadenceRelease,
  prepareCadenceRelease,
} from './lib/release-cadence/prepare.ts';
import { cutRelease } from './lib/release-cadence/cut.ts';

export {
  CADENCE_THRESHOLD,
  CadenceAbortError,
  formatCadenceUsage,
  verifyFreshness,
  commitVerified,
  parseCadenceArgs,
  releaseCommitPaths,
  parseLatestVTagList,
  releaseStateVia,
  createDefaultReleaseCadenceDeps,
  dryRunStatus,
  isAlreadyPreparedCadenceRelease,
  prepareCadenceRelease,
  cutRelease,
  type CliArgs,
  type CadenceAnchor,
  type CadenceJsonStatus,
  type ReleaseState,
  type ReleaseCadenceDeps,
  type CadenceEvaluation,
};

async function main(): Promise<void> {
  const args = parseCadenceArgs(process.argv.slice(2));
  const deps = createDefaultReleaseCadenceDeps();

  if (args.cut) {
    await cutRelease(args, deps);
    return;
  }
  if (args.prepare) {
    const tag = await prepareCadenceRelease(args, deps);
    if (!tag) process.exit(0);
    return;
  }
  await dryRunStatus(args, deps);
}

if (import.meta.main) {
  main().catch((error) => {
    if (error instanceof CadenceAbortError) {
      if (!error.alreadyLogged && error.message) console.error(error.message);
      if (error.usageText) console.log(error.usageText);
      process.exit(error.exitCode);
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}
