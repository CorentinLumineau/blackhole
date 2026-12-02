#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { loadManifest, resolveDocsGovernanceActive } from './lib/carry-staged-artifacts.ts';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { checkRouteArtifacts, dispatchVerdict, latestRoute } from './lib/route-artifacts.ts';
import { conceptApprovalsFor } from './lib/concept-approval.ts';

// V-AUTO-03 — route-artifact gate. `--phase dispatch` (before spawning an
// implementer) asserts every route the issue's route promised has a staged manifest entry;
// `--phase pr` additionally asserts each staged `new_file` target is in the PR's changed files.
// `--campaign-dir` is the absolute `.blackhole` directory and must hold `config.json`: a relative,
// absent or config-less directory is a usage error, never a skip. Exit 0 pass or skipped, 1 gap, 2 usage.
// A consumer-repo caller pins Bun's `--cwd` to the plugin root, as for carry-staged-artifacts.ts.
const usage = (): never => {
  console.error(
    'Usage: bun run --cwd <plugin root> scripts/route-artifacts.ts --issue <N> --campaign-dir <abs .blackhole> --phase dispatch|pr [--diff-file <path>]',
  );
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
if (unknownFlagKeys(flags, ['issue', 'campaign-dir', 'phase', 'diff-file']).length > 0) usage();
const issue = Number(flags.issue);
const campaignDir = flags['campaign-dir'];
const phase = flags.phase;
const diffFile = flags['diff-file'];
if (!Number.isInteger(issue) || issue <= 0 || typeof campaignDir !== 'string') usage();
if (phase !== 'dispatch' && phase !== 'pr') usage();
if (phase === 'pr' && typeof diffFile !== 'string') usage();
if (!path.isAbsolute(campaignDir as string) || !fs.existsSync(path.join(campaignDir as string, 'config.json'))) {
  console.error(`route-artifacts: --campaign-dir must be an absolute directory containing config.json: ${campaignDir}`);
  process.exit(2);
}

const readIfPresent = (name: string): any => {
  const file = path.join(campaignDir as string, name);
  return fs.existsSync(file) ? readJsonFile(file, file) : null;
};

const hasNonEmptyNote = (
  campaignDirPath: string,
  issueNum: number,
  kind: 'research' | 'investigation' | 'analysis',
): boolean => {
  const file = path.join(campaignDirPath, 'plans', `issue-${issueNum}-${kind}.md`);
  if (!fs.existsSync(file)) return false;
  return fs.readFileSync(file, 'utf-8').trim().length > 0;
};

try {
  // Route-flag refusals run unconditionally before checking `docs_governance` (ADR-069); only
  // the staged-manifest comparison stays behind `resolveDocsGovernanceActive`.
  const absCampaignDir = campaignDir as string;
  const docsGovernance = resolveDocsGovernanceActive(path.join(absCampaignDir, 'config.json'));
  const route = latestRoute(readIfPresent('findings-ledger.json'), readIfPresent('queue.json'), issue);
  const manifest = docsGovernance
    ? loadManifest(path.join(absCampaignDir, 'staged', String(issue), 'manifest.json'))
    : null;
  const investigatorNotes = {
    research: hasNonEmptyNote(absCampaignDir, issue, 'research'),
    investigation: hasNonEmptyNote(absCampaignDir, issue, 'investigation'),
    analysis: hasNonEmptyNote(absCampaignDir, issue, 'analysis'),
  };
  const approvals = conceptApprovalsFor(absCampaignDir, issue);
  const verdict = dispatchVerdict({
    route,
    manifest,
    docsGovernance,
    investigatorNotes,
    approvals,
    issue,
  });

  const reasons = [...verdict.reasons];
  if (docsGovernance && phase === 'pr' && route !== null) {
    const diff = fs.readFileSync(diffFile as string, 'utf-8').split('\n');
    reasons.push(...checkRouteArtifacts(manifest, diff).map((t) => `staged target ${t} is not in the PR diff`));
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
