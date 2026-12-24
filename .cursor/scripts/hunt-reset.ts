#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { isObject, isStringArray } from './lib/worker-json/predicates.ts';

// Starts the hunt territory over for a new campaign (`coordinator.md` § Bootstrap preflight, step 6):
// `bun run scripts/hunt-reset.ts --campaign-dir <dir>`.
// Exit 0: reset, or nothing to reset. 1: config or ledger unreadable, or the write refused. 2: usage.

const USAGE = 'Usage: hunt-reset.ts --campaign-dir <dir>';

type Json = Record<string, unknown>;

/** Every wave of the kind so far. It never goes down, because it numbers the wave notes and reports. */
const total = (state: Json): number => Number(state.waves ?? 0);

const isSpent = (state: Json): boolean =>
  state.exhausted === true || total(state) > Number(state.waves_at_reset ?? 0) || Number(state.dry_waves ?? 0) > 0 || (Array.isArray(state.bands_done) && state.bands_done.length > 0);

/** `kinds` null means the config lists none, so every kind is enabled. */
export const resetHuntKinds = (ledger: Json, kinds: string[] | null): { ledger: Json; reset: string[] } => {
  const huntState = isObject(ledger.hunt_state) ? ledger.hunt_state : {};
  const states = isObject(huntState.kinds) ? huntState.kinds : {};
  const reset = Object.keys(states).filter((kind) => {
    const state = states[kind];
    return (kinds === null || kinds.includes(kind)) && isObject(state) && isSpent(state);
  });
  if (reset.length === 0) return { ledger, reset };
  const next = { ...states };
  for (const kind of reset) {
    const state = states[kind] as Json;
    next[kind] = { ...state, waves: total(state), waves_at_reset: total(state), dry_waves: 0, exhausted: false, bands_done: [] };
  }
  return { ledger: { ...ledger, hunt_state: { ...huntState, kinds: next } }, reset };
};

const resetCampaign = (campaignDir: string): string[] => {
  const config = readJsonFile(path.join(campaignDir, 'config.json'), 'config.json') as Json;
  const kaizen = isObject(config.kaizen) ? config.kaizen : {};
  const livePath = path.join(campaignDir, 'findings-ledger.json');
  if (kaizen.enabled !== true || !fs.existsSync(livePath)) return [];
  const { ledger, reset } = resetHuntKinds(readJsonFile(livePath, 'findings-ledger.json') as Json, isStringArray(kaizen.kinds) ? kaizen.kinds : null);
  if (reset.length === 0) return [];
  const content = `${JSON.stringify({ ...ledger, refreshed_at: new Date().toISOString() }, null, 2)}\n`;
  const install = installStateFile({ livePath, archiveDir: path.join(campaignDir, 'archive'), content, entityKey: 'findings' });
  if (!install.ok) throw new Error(`ledger write refused: ${install.reason}`);
  return reset;
};

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, ['campaign-dir']).length > 0 || typeof flags['campaign-dir'] !== 'string') {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const reset = resetCampaign(path.resolve(flags['campaign-dir']));
    console.log(reset.length > 0 ? `hunt state reset: ${reset.join(', ')}` : 'hunt state: nothing to reset');
  } catch (error) {
    console.error(`hunt-reset: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
