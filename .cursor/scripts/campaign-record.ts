import * as fs from 'fs';
import * as path from 'path';
import { readSource } from './lib/campaign-status/record-json.ts';
import { systemHoldDeps, type HoldDeps } from './lib/campaign-status/keep-awake.ts';
import { systemOwnerGateReader, type OwnerGateReader } from './lib/campaign-status/owner-gate.ts';
import { ensureHeartbeatForCampaign } from './peer-campaigns.ts';
import { parseFlags, USAGE, type Flags } from './lib/campaign-record/flags.ts';
import { handleKeepAwake, systemPublisher, type Publisher } from './lib/campaign-record/publish.ts';
import { handleAsk, handleDecision, handlePark, handleResolve, handleScope } from './lib/campaign-record/decisions.ts';
import { handleDecide, handleRearm } from './lib/campaign-record/decide.ts';

export { systemPublisher, type Publisher };

// Records what the owner said so the status page shows it without a hand-kept file
// (`status-page.md` § What the orchestrator records), the owner questions parked for the decision
// round (`decision-parking.md`), and the run's keep-awake hold (`keep-awake.md`).
//
// Usage: bun scripts/campaign-record.ts scope --kind <in|parked|deferred|blocked-upstream|out> --text <text> [--reason <text>] [--refs 1,2] [--filter] [--date YYYY-MM-DD] [--campaign-dir <dir>] | decision --text <text> [--refs 1,2] [--date YYYY-MM-DD] [--campaign-dir <dir>] | park --question <text> --options "A: consequence|B" --recommended <label> [--evidence <text>] [--refs 1,2] [--gate <name>] [--campaign-dir <dir>] | park --json-in <file|-> [--campaign-dir <dir>] | ask [--owner-gated] [--campaign-dir <dir>] | decide [--campaign-dir <dir>] | keep-awake --workers <n> [--wake-armed] [--campaign-dir <dir>] | rearm [--campaign-dir <dir>] | resolve --id PD-<n> --answer <text> [--date YYYY-MM-DD] [--campaign-dir <dir>] | resolve --json-in <file|-> [--campaign-dir <dir>]

/** The subcommands whose successful run registers the session as a peer (`ensureHeartbeatForCampaign`). */
const REGISTERING_SUBCOMMANDS = ['scope', 'decision', 'park', 'resolve'];

/** What replaces each retired sleep-mode subcommand (ADR-059 amendment). */
const RETIRED: Record<string, string> = {
  sleep:
    '`sleep` was retired (ADR-059 amendment): parking is the default, `run` and `catchup` hold keep-awake while work is in flight ' +
    '(`keep-awake --workers <n>`), and an unattended start passes `--unattended`.',
  wake: '`wake` was retired (ADR-059 amendment): run `/blackhole decide` (`campaign-record.ts decide`) for the report and the round.',
};

type HandlerContext = {
  flags: Flags;
  now: Date;
  hold: HoldDeps;
  ownerGate: OwnerGateReader;
  readInput: (src: string) => string;
  publish: Publisher;
};

type Handler = (ctx: HandlerContext) => string;

const HANDLERS: Record<string, Handler> = {
  scope: ({ flags, now }) => handleScope(flags, now),
  decision: ({ flags, now, publish }) => handleDecision(flags, now, publish),
  park: ({ flags, now, readInput, publish }) => handlePark(flags, now, readInput, publish),
  ask: ({ flags }) => handleAsk(flags),
  'keep-awake': ({ flags, now, hold }) => handleKeepAwake(flags, now, hold),
  decide: ({ flags, now, ownerGate, publish }) => handleDecide(flags, now, ownerGate, publish),
  rearm: ({ flags, now }) => handleRearm(flags, now),
  resolve: ({ flags, now, readInput, publish }) => handleResolve(flags, now, readInput, publish),
};

/**
 * Runs one record command and returns the line to print. Throws on bad input; writes nothing then.
 * `hold` makes the keep-awake inhibitor's process calls (`keep-awake.ts`); tests pass a fake.
 */
export function runRecord(
  argv: string[],
  now: Date = new Date(),
  hold: HoldDeps = systemHoldDeps,
  ownerGate: OwnerGateReader = systemOwnerGateReader,
  readInput: (src: string) => string = readSource,
  publish: Publisher = systemPublisher,
): string {
  const [sub, ...rest] = argv;
  if (sub !== undefined && Object.hasOwn(RETIRED, sub)) throw new Error(RETIRED[sub]);
  const flags = parseFlags(rest);
  if (!fs.existsSync(flags.campaignDir)) throw new Error(`No campaign found at ${flags.campaignDir}.`);
  const handler = sub && Object.hasOwn(HANDLERS, sub) ? HANDLERS[sub] : undefined;
  if (!handler) throw new Error(`Unknown subcommand "${sub ?? ''}". ${USAGE}`);
  return handler({ flags, now, hold, ownerGate, readInput, publish });
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const output = runRecord(argv);
    // Only subcommands recording this session's campaign work register it: keep-awake runs after `release` at stop, and ask/decide/rearm only read or re-arm.
    if (REGISTERING_SUBCOMMANDS.includes(argv[0] ?? '')) ensureHeartbeatForCampaign(path.resolve(parseFlags(argv.slice(1)).campaignDir));
    console.log(output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
