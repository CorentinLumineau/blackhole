#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { isObject } from './lib/worker-json/predicates.ts';

// Numbers the next hunt wave of a kind (`phase-loop.md` § Kaizen hunt dispatch, step 1):
// `bun run scripts/hunt-wave.ts --campaign-dir <dir> --kind <kind>`.
// Prints `{"wave": <n>, "waves_at_reset": <n>}`, the two counts step 5 writes. It writes nothing itself.
// Exit 0: printed. 1: ledger or plans directory unreadable. 2: usage.

const USAGE = 'Usage: hunt-wave.ts --campaign-dir <dir> --kind <kind>';

type Json = Record<string, unknown>;

const lastNote = (campaignDir: string, kind: string): number => {
  const plans = path.join(campaignDir, 'plans');
  const names = fs.existsSync(plans) ? fs.readdirSync(plans) : [];
  return Math.max(0, ...names.map((name) => /^hunt-(.+)-wave-(\d+)\.md$/.exec(name)).map((m) => (m?.[1] === kind ? Number(m[2]) : 0)));
};

const nextWave = (campaignDir: string, kind: string): { wave: number; waves_at_reset: number } => {
  const livePath = path.join(campaignDir, 'findings-ledger.json');
  const ledger = fs.existsSync(livePath) ? (readJsonFile(livePath, 'findings-ledger.json') as Json) : {};
  const kinds = isObject(ledger.hunt_state) && isObject(ledger.hunt_state.kinds) ? ledger.hunt_state.kinds : {};
  const state = isObject(kinds[kind]) ? kinds[kind] : {};
  const waves = Number(state.waves ?? 0);
  // A ledger can count lower than the notes on disk: its count was once set back to 0, or a wave ended before its watermark.
  // `waves_at_reset` moves up by the same step, so the waves of this campaign stay the same.
  const last = Math.max(waves, lastNote(campaignDir, kind));
  return { wave: last + 1, waves_at_reset: Number(state.waves_at_reset ?? 0) + last - waves };
};

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const { 'campaign-dir': campaignDir, kind } = flags;
  if (unknownFlagKeys(flags, ['campaign-dir', 'kind']).length > 0 || typeof campaignDir !== 'string' || typeof kind !== 'string' || !/^[a-z]+(?:-[a-z]+)*$/.test(kind)) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    console.log(JSON.stringify(nextWave(path.resolve(campaignDir), kind)));
  } catch (error) {
    console.error(`hunt-wave: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
