#!/usr/bin/env bun
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { designInitiative } from './lib/initiative-design.ts';
import { PR_SIZING_DEFAULTS } from './lib/pr-sizing.ts';

// Prints the initiative design proposal (ADR-085 § Design step) for the queue's initiative-less `ready`
// issues and writes nothing. stdout JSON; exit 0 clean, 1 when the proposal has a dependency cycle or a
// milestone over a group budget (still printed), 2 on a usage error or an unreadable queue.

const fail = (message: string): never => {
  console.error(`initiative-design: ${message}`);
  return process.exit(2);
};

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['campaign-dir']);
  if (unknown.length) fail(`unknown flag --${unknown[0]}. Usage: bun run scripts/initiative-design.ts [--campaign-dir <dir>]`);
  try {
    const dir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : path.join(process.cwd(), '.blackhole');
    const queuePath = path.join(dir, 'queue.json');
    const queue = readJsonFile(queuePath, queuePath) as { issues?: Parameters<typeof designInitiative>[0] };
    const proposal = designInitiative(queue.issues ?? {}, PR_SIZING_DEFAULTS);
    console.log(JSON.stringify(proposal, null, 2));
    process.exit(proposal.cycles.length === 0 && proposal.milestones.every((m) => m.budget.ok) ? 0 : 1);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
