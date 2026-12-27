#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { isSafeGitRef, resolveTargetBranch } from './lib/plan-base.ts';
import { evaluateCampaignDispatch, looksLikeUnifiedDiff, notLandedReason, uncarriedEntries } from './lib/route-artifacts.ts';

// V-AUTO-03 — route-artifact gate. `--phase dispatch` (before spawning an
// implementer) asserts every route the issue's route promised has a staged manifest entry;
// `--phase pr` additionally asserts each staged `new_file` target is in the PR's changed files, or that
// `--base-ref` (default `origin/<target_branch>`) already holds it: `notLandedReason`.
// `--campaign-dir` is the absolute `.blackhole` directory and must hold `config.json`: a relative,
// absent or config-less directory is a usage error, never a skip. Exit 0 pass or skipped, 1 gap, 2 usage.
// A consumer-repo caller pins Bun's `--cwd` to the plugin root, as for carry-staged-artifacts.ts.
const usage = (): never => {
  console.error(
    'Usage: bun run --cwd <plugin root> scripts/route-artifacts.ts --issue <N> --campaign-dir <abs .blackhole> --phase dispatch|pr [--diff-file <path: one changed path per line, as `gh pr diff <P> --name-only` prints>] [--base-ref <ref the PR targets, default origin/<target_branch>>]',
  );
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
if (unknownFlagKeys(flags, ['issue', 'campaign-dir', 'phase', 'diff-file', 'base-ref']).length > 0) usage();
const rawIssue = typeof flags.issue === 'string' ? flags.issue.trim() : '';
if (!/^[1-9]\d*$/.test(rawIssue)) usage();
const issue = Number(rawIssue);
if (!Number.isSafeInteger(issue)) usage();
const campaignDir = flags['campaign-dir'];
const phase = flags.phase;
const diffFile = flags['diff-file'];
const baseRef = flags['base-ref'];
if (typeof campaignDir !== 'string' || campaignDir.trim() === '') usage();
if (phase !== 'dispatch' && phase !== 'pr') usage();
if (diffFile !== undefined && (typeof diffFile !== 'string' || diffFile.trim() === '')) usage();
if (phase === 'pr' && typeof diffFile !== 'string') usage();
if (baseRef !== undefined && (typeof baseRef !== 'string' || baseRef.trim() === '' || !isSafeGitRef(baseRef))) usage();
if (!path.isAbsolute(campaignDir) || !fs.existsSync(path.join(campaignDir, 'config.json'))) {
  console.error(`route-artifacts: --campaign-dir must be an absolute directory containing config.json: ${campaignDir}`);
  process.exit(2);
}

try {
  // Route-flag refusals run unconditionally before checking `docs_governance` (ADR-069); only
  // the staged-manifest comparison stays behind it (see `evaluateCampaignDispatch`).
  const absCampaignDir = campaignDir;
  const { route, manifest, docsGovernance, reasons: verdictReasons } = evaluateCampaignDispatch(absCampaignDir, issue);

  const reasons = [...verdictReasons];
  if (docsGovernance && phase === 'pr' && route !== null) {
    const diff = fs.readFileSync(diffFile as string, 'utf-8').split('\n');
    if (looksLikeUnifiedDiff(diff)) {
      console.error(`route-artifacts: --diff-file must list one changed path per line (gh pr diff <P> --name-only), not a unified diff: ${diffFile}`);
      process.exit(2);
    }
    const base = typeof baseRef === 'string' ? baseRef : `origin/${resolveTargetBranch(absCampaignDir)}`;
    reasons.push(
      ...uncarriedEntries(manifest, diff).flatMap((entry) => {
        const why = notLandedReason(absCampaignDir, base, entry);
        return why ? [`staged target ${entry.target_path} is not in the PR diff, and ${why}`] : [];
      }),
    );
  }

  if (reasons.length > 0) {
    for (const reason of reasons) {
      console.error(`route-artifacts: issue #${issue} (V-AUTO-03): ${reason}`);
    }
    process.exit(1);
  }

  if (!docsGovernance) {
    console.log(`route-artifacts: issue #${issue} ${phase} ok (manifest check skipped: docs governance is off)`);
  } else {
    console.log(`route-artifacts: issue #${issue} ${phase} ok`);
  }
} catch (error) {
  console.error(`route-artifacts: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
