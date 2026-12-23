import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { parseCheckpointFrontmatter } from './checkpoint.ts';
import { campaignLoops } from '../initiative-pauses.ts';
import { withAnsweredHolds } from '../owner-hold.ts';
import { readDecisions } from './record.ts';
import type { ConfigSummaryInput, LedgerJson, QueueJson } from './types.ts';

// Thrown when `campaignDir` itself doesn't exist — the fresh-checkout/wrong-directory case,
// distinct from a campaign directory that exists but holds unparseable JSON (which still
// propagates `readJsonFile`'s generic Error uncaught, per issue #928 AC 2). Callers that want
// to render this case as a clean message instead of a crash check `instanceof
// CampaignNotFoundError`.
export class CampaignNotFoundError extends Error {
  constructor(campaignDir: string) {
    super(`No campaign found at ${campaignDir} (no .blackhole/ directory here — nothing to show).`);
    this.name = 'CampaignNotFoundError';
  }
}

/** A campaign directory with no `config.json`: the launch gate has not run yet. */
export class CampaignNotConfiguredError extends CampaignNotFoundError {
  constructor(campaignDir: string) {
    super(campaignDir);
    this.name = 'CampaignNotConfiguredError';
    this.message = `Campaign not configured yet: no config.json in ${campaignDir}. Start it with /blackhole run.`;
  }
}

export function loadCampaignState(campaignDir: string) {
  // Guard-before-load (reuses the shape of doctor.ts's checkConfigExists, not its DoctorCheck
  // return type — V-INT-02): one existence check ahead of all three JSON reads below, since an
  // absent directory would otherwise fail identically on whichever file readJsonFile hits
  // first. readJsonFile itself stays unchanged — it has 16 other call sites depending on its
  // current throw-with-label behavior, and preserves no error.code/cause a catch here could use
  // to distinguish "absent" from "corrupt" without this upfront check.
  if (!fs.existsSync(campaignDir)) {
    throw new CampaignNotFoundError(campaignDir);
  }

  const configPath = path.join(campaignDir, 'config.json');
  const queuePath = path.join(campaignDir, 'queue.json');
  const ledgerPath = path.join(campaignDir, 'findings-ledger.json');
  const checkpointPath = path.join(campaignDir, 'campaign-checkpoint.md');

  if (!fs.existsSync(configPath)) throw new CampaignNotConfiguredError(campaignDir);

  const config = readJsonFile(configPath, configPath) as ConfigSummaryInput & { repo?: string; forge?: string };
  // The first forge sync writes both files, so only one of them missing is lost state and stays an error.
  const synced = fs.existsSync(queuePath) || fs.existsSync(ledgerPath);
  const queue = (synced ? readJsonFile(queuePath, queuePath) : { issues: {} }) as QueueJson;
  const ledger = (synced ? readJsonFile(ledgerPath, ledgerPath) : { findings: [] }) as LedgerJson;

  let checkpoint: ReturnType<typeof parseCheckpointFrontmatter> = {};
  let checkpointBody = '';
  if (fs.existsSync(checkpointPath)) {
    const raw = fs.readFileSync(checkpointPath, 'utf-8');
    checkpoint = parseCheckpointFrontmatter(raw);
    checkpointBody = raw;
  }

  const decisions = readDecisions(campaignDir);
  return { config, queue, heldQueue: withAnsweredHolds(queue, decisions, campaignLoops(campaignDir, queue)), ledger, checkpoint, checkpointBody, decisions };
}
