import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { compareGolden, updateGolden } from './lib/e2e/golden.ts';
import { listScenarios, runScenario, SCENARIOS_DIR } from './lib/e2e/runner.ts';
import * as path from 'path';

// `bun run e2e [<id>...]` runs the committed scenarios (`e2e/scenarios/<id>/`) against their goldens;
// `bun run e2e --update <id>` rewrites that one scenario's golden. Runbook: documentation/runbooks/e2e-suite.md.

const USAGE = 'Usage: bun run e2e [<id>...] | bun run e2e --update <id>';

export async function runCli(argv: string[], scenariosDir: string = SCENARIOS_DIR): Promise<number> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['update']);
  if (unknown.length) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }
  let update: string | null = null;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--update') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || next.trim() === '') {
        console.error(`--update needs a scenario id\n${USAGE}`);
        return 2;
      }
      if (update !== null) {
        console.error(`--update accepts a single scenario id\n${USAGE}`);
        return 2;
      }
      update = next;
      i++;
      continue;
    }
    positional.push(arg);
  }
  if (update !== null && positional.length > 0) {
    console.error(`--update does not accept extra positional arguments: ${positional.join(', ')}\n${USAGE}`);
    return 2;
  }

  const known = listScenarios(scenariosDir);
  const ids = update !== null ? [update] : positional.length ? positional : known;
  const missing = ids.filter((id) => !known.includes(id));
  if (missing.length) {
    console.error(`No such scenario: ${missing.join(', ')} (known: ${known.join(', ')})`);
    return 2;
  }

  let failed = false;
  for (const id of ids) {
    const dir = path.join(scenariosDir, id);
    try {
      const output = await runScenario(dir);
      if (update) {
        updateGolden(dir, output);
        console.log(`updated ${id}`);
        continue;
      }
      const diffs = compareGolden(dir, output);
      if (diffs.length === 0) console.log(`ok ${id}`);
      else {
        failed = true;
        console.log(`FAIL ${id}\n${diffs.map((d) => `  ${d}`).join('\n')}`);
      }
    } catch (error) {
      failed = true;
      console.log(`FAIL ${id}\n  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(await runCli(process.argv.slice(2)));
