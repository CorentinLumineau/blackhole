import * as fs from 'fs';
import { readJsonFile } from './lib/fs.ts';
import { handle, UNSCRIPTED_STATUS, type ForgeState, type HandleResult } from './lib/e2e/fake-forge.ts';

// The program the `e2e/bin/gh` shim runs: `bun run scripts/e2e-forge.ts gh <gh argv...>`. It loads the
// fake forge from `E2E_FORGE_STATE`, answers the argv, saves the new state, and appends every mutating
// call (and every argv it does not script) to `E2E_FORGE_LOG` as one JSON line. An unscripted argv
// exits 97, so a scenario that reaches for a call nobody wrote fails loudly instead of guessing.

export type ForgeCall = { statePath: string; logPath: string; argv: string[]; stdin?: string; via?: string };

/** One fake-forge call against the state and log files; shared by the shim and the scenario runner's scripted events. */
export function runForgeCall({ statePath, logPath, argv, stdin = '', via }: ForgeCall): HandleResult {
  const state = readJsonFile(statePath, statePath) as ForgeState;
  const result = handle(state, argv, stdin);
  if (result.state !== state) fs.writeFileSync(statePath, `${JSON.stringify(result.state, null, 2)}\n`);
  if (result.write) fs.appendFileSync(logPath, `${JSON.stringify(via ? { ...result.write, via } : result.write)}\n`);
  return result;
}

function main(): void {
  const [tool, ...argv] = process.argv.slice(2);
  const statePath = process.env.E2E_FORGE_STATE;
  const logPath = process.env.E2E_FORGE_LOG;
  if (!statePath || !logPath) {
    console.error('e2e fake forge: E2E_FORGE_STATE and E2E_FORGE_LOG must be set');
    process.exit(UNSCRIPTED_STATUS);
  }
  if (tool !== 'gh') {
    console.error(`e2e fake forge: unscripted argv: ${[tool, ...argv].join(' ')}`);
    fs.appendFileSync(logPath, `${JSON.stringify({ op: 'unscripted', argv: [tool, ...argv] })}\n`);
    process.exit(UNSCRIPTED_STATUS);
  }
  const stdin = argv.includes('--input') ? fs.readFileSync(0, 'utf8') : '';
  const result = runForgeCall({ statePath, logPath, argv, stdin });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exit(result.status);
}

if (import.meta.main) main();
