#!/usr/bin/env bun
import { parseFlags, requireFlag, unknownFlagKeys } from './lib/argv-flags.ts';
import { planEpicMilestones, type EpicChild } from './lib/epic-milestones.ts';
import { readJsonFile } from './lib/fs.ts';
import { readPrSizing, resolveEffectiveMode, type PrSizingMode } from './lib/pr-sizing.ts';

// Thin CLI over planEpicMilestones (ADR-003: a pure function of JSON is a script). Input file:
// `{"epic": 10, "children": [{"number": 11, "goal": "...", "depends_on": [12]}], "mode": "issue"|"milestone"}`.
// With `--config <config.json>` the mode is the effective `pr_sizing` mode, never the file's `mode`.
// Exit: 0 printed the plans, 1 invalid input or a dependency cycle, 2 usage.

const usage = (reason?: string): never => {
  if (reason) console.error(`epic-milestones: ${reason}`);
  console.error('Usage: bun run scripts/epic-milestones.ts --input <epic.json> [--config <.blackhole/config.json>]');
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
if (unknownFlagKeys(flags, ['input', 'config']).length > 0 || flags.config === true) usage();
const inputPath = ((): string => {
  try {
    return requireFlag(flags, 'input');
  } catch (error) {
    return usage((error as Error).message);
  }
})();

try {
  const input = readJsonFile(inputPath, 'epic input') as { epic: number; children: EpicChild[]; mode?: PrSizingMode };
  if (input.mode !== undefined && input.mode !== 'issue' && input.mode !== 'milestone') {
    throw new Error("mode must be 'issue' or 'milestone'");
  }
  const mode =
    typeof flags.config === 'string'
      ? resolveEffectiveMode(readPrSizing(readJsonFile(flags.config, 'config') as Record<string, unknown>)).effective
      : (input.mode ?? 'issue');
  console.log(JSON.stringify({ mode, plans: planEpicMilestones(input.epic, input.children, mode) }, null, 2));
} catch (error) {
  console.error(`epic-milestones: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
