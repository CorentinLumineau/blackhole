import * as fs from 'fs';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { parseScriptUsage, scanScriptCalls } from './lib/script-usage-parse.ts';

// Usage: bun run scripts/script-call-usage.ts --script <name> --usage-file <script source> --md-file <markdown>
// Reports every `bun run scripts/<name>.ts ...` call in the markdown file that drifts from the usage
// text in the script source (V-SCRIPTCALL-01); exit 1 when any does, 0 when none, 2 on a usage error.
const USAGE = 'Usage: bun run scripts/script-call-usage.ts --script <name> --usage-file <script source> --md-file <markdown>';

export function runCli(argv: string[]): number {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['script', 'usage-file', 'md-file']);
  const [script, usageFile, mdFile] = ['script', 'usage-file', 'md-file'].map((k) => flags[k]);
  if (unknown.length || typeof script !== 'string' || typeof usageFile !== 'string' || typeof mdFile !== 'string') {
    console.error(USAGE);
    return 2;
  }
  const forms = parseScriptUsage(fs.readFileSync(usageFile, 'utf-8'));
  const drifts = scanScriptCalls(fs.readFileSync(mdFile, 'utf-8'), { [script]: forms }, mdFile).drifts;
  for (const drift of drifts) console.log(`V-SCRIPTCALL-01 ${drift}`);
  return drifts.length ? 1 : 0;
}

if (import.meta.main) process.exit(runCli(process.argv.slice(2)));
