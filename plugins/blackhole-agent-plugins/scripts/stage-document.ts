#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { runClaimCli, UsageError } from './lib/claim-cli.ts';
import { issueTitle, NOTE_KINDS, stageHuntReport, stageNote, stagePlan, type NoteKind, type Staged } from './lib/stage-document.ts';

// Stages the durable copy of a working document for its issue's pull request (ADR-021 § Staging command and default)
// and prints `{staged_path, target_path, entry}`; `entry` is `kept` when a second run refreshed the copy.
// Run it only when `docs_governance.enabled` is not `false`. Exit 1 on a refusal, 2 on a usage error.
const USAGE = `usage: stage-document.ts plan --issue <N> --campaign-dir <abs> [--title <text>]
       stage-document.ts note --issue <N> --kind <research|investigate|analyze> --campaign-dir <abs> [--title <text>]
       stage-document.ts hunt-report --issue <N> --kind <kind> --wave <n> --campaign-dir <abs>`;

const FLAGS: Record<string, string[]> = {
  plan: ['issue', 'campaign-dir', 'title'],
  note: ['issue', 'campaign-dir', 'title', 'kind'],
  'hunt-report': ['issue', 'campaign-dir', 'kind', 'wave'],
};

export function runStageDocument([command, ...argv]: string[], now = new Date().toISOString()): Staged {
  const allowed = FLAGS[command ?? ''];
  if (!allowed) throw new UsageError('name what to stage: plan, note or hunt-report');
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, allowed);
  if (unknown.length) throw new UsageError(`${command} takes no --${unknown[0]}`);
  const str = (key: string): string => {
    if (typeof flags[key] !== 'string') throw new UsageError(`--${key} needs a value`);
    return flags[key];
  };
  const num = (key: string): number => {
    if (!/^[1-9]\d*$/.test(str(key))) throw new UsageError(`--${key} takes a positive number`);
    return Number(str(key));
  };
  const issue = num('issue');
  const campaignDir = str('campaign-dir');
  if (!path.isAbsolute(campaignDir)) throw new UsageError('--campaign-dir takes an absolute path');
  const ctx = { campaignDir, repoRoot: path.dirname(campaignDir), issue, now };
  if (command === 'hunt-report') return stageHuntReport(ctx, str('kind'), num('wave'));
  const title = (): string => issueTitle(campaignDir, issue, flags.title === undefined ? undefined : str('title'));
  if (command === 'plan') return stagePlan(ctx, title());
  if (!Object.hasOwn(NOTE_KINDS, str('kind'))) throw new UsageError(`--kind takes one of ${Object.keys(NOTE_KINDS).join(', ')}`);
  return stageNote(ctx, str('kind') as NoteKind, title());
}

if (import.meta.main) {
  await runClaimCli('stage-document', USAGE, async () => {
    console.log(JSON.stringify(runStageDocument(process.argv.slice(2))));
  });
}
