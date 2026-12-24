import * as os from 'os';
import { parseFlags } from './lib/argv-flags.ts';
import {
  collectHostSample,
  DEFAULT_RESOURCE_GATE,
  evaluateResourceGate,
  hostReading,
} from './lib/resource-gate.ts';
import { capWorkersBySlots, readSlotPressure } from './lib/worker-slots.ts';

// Usage: bun run scripts/resource-gate.ts --requested <n> [--proc-root <dir>] [--nproc <n>] [--slot-cap <n>] [--slots-dir <path>]
// `--slot-cap` lowers `batch_size` to the cross-session worker slots still free (worker-slots.ts); it fails open.
// Prints the verdict JSON on stdout, with the `host` reading `wave-plan.ts` sizes the wave from; exit 0 on any verdict, 2 on bad usage.
// `--proc-root` pins the Linux /proc tree and disables the darwin / os fallback (used by tests).
const flags = parseFlags(process.argv.slice(2));
const requested = Number(flags.requested);
if (typeof flags.requested !== 'string' || !Number.isInteger(requested) || requested < 0) {
  console.error('usage: resource-gate.ts --requested <n> [--proc-root <dir>] [--nproc <n>] [--slot-cap <n>] [--slots-dir <path>]');
  process.exit(2);
}
// Host cores, not CPU affinity: with-test-lock pins affinity to a core subset, which would
// inflate the load ratio for any process it wraps.
const nproc = typeof flags.nproc === 'string' ? Number(flags.nproc) : os.cpus().length;
if (typeof flags.nproc === 'string' && (!Number.isInteger(nproc) || nproc < 1)) {
  console.error('resource-gate: --nproc must be a positive integer');
  process.exit(2);
}

const sample = collectHostSample({
  nproc,
  ...(typeof flags['proc-root'] === 'string' ? { procRoot: flags['proc-root'] } : {}),
});
const verdict = { ...evaluateResourceGate(sample, requested, DEFAULT_RESOURCE_GATE), host: hostReading(sample), ...(sample?.swapUsedPct === undefined ? {} : { swap_used_pct: sample.swapUsedPct }) };
const pressure = readSlotPressure(flags['slot-cap'], flags['slots-dir']);
if (pressure.warning) console.error(`resource-gate: ${pressure.warning}`);
const slots = capWorkersBySlots(verdict.batch_size, pressure.cap, pressure.live);
if (slots.applied && slots.reason) {
  verdict.batch_size = slots.workers;
  verdict.reasons.push(slots.reason);
}
if (verdict.verdict === 'unavailable') console.error(`resource-gate: ${verdict.reasons[0]}`);
console.log(JSON.stringify(verdict));
