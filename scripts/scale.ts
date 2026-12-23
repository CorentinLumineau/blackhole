import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { decideScale, parseScaleInput } from './lib/scale.ts';

// Usage: bun run scripts/scale.ts --input '<json>' | --input <file>
// How many workers to run now, for a consumer that plans its own waves (`schemas/scaling.json`: the input is
// `$defs.input`, stdout is `$defs.decision`). `wave-plan.ts` makes the same decision for a campaign.
// Reads nothing but its input and writes nothing. Exit 0 with a decision, 2 on a missing or invalid input.
// A field the contract does not name is reported on stderr and ignored.
const USAGE = "usage: scale.ts --input '<json>' | --input <file>";
const fail = (message: string): never => {
  console.error(`scale: ${message}\n${USAGE}`);
  return process.exit(2);
};

const flags = parseFlags(process.argv.slice(2));
const unknown = unknownFlagKeys(flags, ['input']);
if (unknown.length) fail(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
const raw = flags.input;
if (typeof raw !== 'string') fail('--input is required');
try {
  const { input, ignored } = parseScaleInput((raw as string).trimStart().startsWith('{') ? JSON.parse(raw as string) : readJsonFile(raw as string, raw as string));
  if (ignored.length) console.error(`scale: ignored field(s): ${ignored.join(', ')}`);
  console.log(JSON.stringify(decideScale(input)));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
