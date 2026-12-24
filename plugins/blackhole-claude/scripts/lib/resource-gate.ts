import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detectPlatformAdapter, type WindowsMetrics } from './platform-adapter.ts';
import type { HostReading } from './scale.ts';

// Host-resource gate the orchestrator runs before spawning a batch of test/build-bearing
// workers (orchestrator-runtime.md § Background worker barrier). Routed through PlatformAdapter
// (scripts/lib/platform-adapter.ts): Linux/WSL read /proc; darwin reads load via os.loadavg(),
// available memory via vm_stat (fallback os.freemem()), and uninterruptible processes via ps;
// Windows uses its named fallback. When no sample can be taken the verdict is `unavailable`, which
// fails open with the requested batch but always carries a reason, so a missing measurement never
// reads as a healthy one and never cuts the batch to zero.

export type HostSample = {
  memAvailableMb: number;
  load1: number;
  nproc: number;
  dState: number;
  /** Percent of the last minute in which some task waited on memory (Linux pressure stall information); absent where the kernel does not report it. */
  memPressure60?: number;
  /** Percent of the swap space in use (Linux); absent without swap, and where its size is not fixed. */
  swapUsedPct?: number;
};

export type ResourceGateThresholds = {
  deferBelowMemMb: number;
  fullAboveMemMb: number;
  deferAboveLoadRatio: number;
  fullBelowLoadRatio: number;
  deferAboveDState: number;
  deferAtMemPressurePct: number;
};

export type ResourceGateVerdict = {
  verdict: 'go' | 'degrade' | 'defer' | 'unavailable';
  batch_size: number;
  reasons: string[];
  /** The sample the verdict judged, for `decideScale`; null when none was taken. */
  host?: HostReading | null;
  /** Percent of the swap space in use, for the optimizer; absent when it was not read. */
  swap_used_pct?: number;
};

export const DEFAULT_RESOURCE_GATE: ResourceGateThresholds = {
  deferBelowMemMb: 2500,
  fullAboveMemMb: 3500,
  deferAboveLoadRatio: 2.0,
  fullBelowLoadRatio: 1.0,
  deferAboveDState: 10,
  deferAtMemPressurePct: 25,
};


export const parseMemAvailableMb = (meminfo: string): number | null => {
  const match = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
  return match ? Math.round(Number(match[1]) / 1024) : null;
};

/** Percent of the swap space in use; null without swap. */
export const parseSwapUsedPct = (meminfo: string): number | null => {
  const kb = (key: string): number | null => {
    const match = meminfo.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm'));
    return match ? Number(match[1]) : null;
  };
  const [total, free] = [kb('SwapTotal'), kb('SwapFree')];
  return total && free !== null ? Math.round(((total - free) / total) * 100) : null;
};

export const parseLoad1 = (loadavg: string): number | null => {
  const value = Number.parseFloat(loadavg.trim().split(/\s+/)[0] ?? '');
  return Number.isFinite(value) ? value : null;
};

/** The `some avg60` of `/proc/pressure/memory`; null when the text has none. */
export const parseMemPressure60 = (pressure: string): number | null => {
  const match = pressure.match(/^some .*\bavg60=(\d+(?:\.\d+)?)/m);
  return match ? Number(match[1]) : null;
};

/** The sample in the field names of `schemas/scaling.json`. */
export const hostReading = (sample: HostSample | null): HostReading | null =>
  sample && {
    mem_available_mb: sample.memAvailableMb,
    load1: sample.load1,
    cores: sample.nproc,
    ...(sample.memPressure60 === undefined ? {} : { mem_pressure_avg60: sample.memPressure60 }),
  };

// The process name in /proc/<pid>/stat is parenthesised and may itself contain ')', so the
// state field is read after the LAST ')'.
export const countDState = (statContents: string[]): number =>
  statContents.filter((stat) => stat.slice(stat.lastIndexOf(')') + 1).trim().startsWith('D')).length;

export const readHostSample = (procRoot: string, nproc: number): HostSample | null => {
  const read = (file: string): string | null => {
    try {
      return fs.readFileSync(path.join(procRoot, file), 'utf-8');
    } catch {
      return null;
    }
  };
  const meminfo = read('meminfo');
  const loadavg = read('loadavg');
  const memAvailableMb = meminfo === null ? null : parseMemAvailableMb(meminfo);
  const load1 = loadavg === null ? null : parseLoad1(loadavg);
  if (memAvailableMb === null || load1 === null || !Number.isInteger(nproc) || nproc < 1) return null;
  let pids: string[];
  try {
    pids = fs.readdirSync(procRoot).filter((entry) => /^\d+$/.test(entry));
  } catch {
    return null;
  }
  // A pid that exits mid-scan, or one hidden by a `hidepid` mount, has no readable stat and is
  // skipped, so D-state can undercount on such hosts; MemAvailable and load still gate.
  const stats = pids.map((pid) => read(path.join(pid, 'stat'))).filter((stat): stat is string => stat !== null);
  const memPressure60 = parseMemPressure60(read('pressure/memory') ?? '');
  const swapUsedPct = parseSwapUsedPct(meminfo ?? '');
  return { memAvailableMb, load1, nproc, dState: countDState(stats), ...(memPressure60 === null ? {} : { memPressure60 }), ...(swapUsedPct === null ? {} : { swapUsedPct }) };
};

/** Available RAM in MB from `vm_stat`: (free + speculative + inactive + purgeable) × page size. */
export const parseVmStatAvailableMb = (vmStat: string): number | null => {
  const pageSize = Number(vmStat.match(/page size of (\d+) bytes/i)?.[1]);
  if (!Number.isInteger(pageSize) || pageSize < 1) return null;
  const pages = (name: string): number | null => {
    const match = vmStat.match(new RegExp(`^Pages ${name}:\\s+(\\d+)\\.?`, 'm'));
    return match ? Number(match[1]) : null;
  };
  const free = pages('free');
  if (free === null) return null;
  const speculative = pages('speculative') ?? 0;
  const inactive = pages('inactive') ?? 0;
  const purgeable = pages('purgeable') ?? 0;
  return Math.round(((free + speculative + inactive + purgeable) * pageSize) / 1024 / 1024);
};

// BSD `ps` state is in the first column character: U = uninterruptible, D = uninterruptible
// disk wait (Linux-style output when a compatibility ps is used).
export const countUninterruptibleFromPs = (psStates: string): number =>
  psStates
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('U') || line.startsWith('D')).length;

export type ExecFn = (argv: string[]) => string | null;

export const defaultExec = (argv: string[]): string | null => {
  try {
    const result = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'pipe' });
    return result.exitCode === 0 ? result.stdout.toString() : null;
  } catch {
    return null;
  }
};

export type DarwinMetrics = {
  load1: () => number;
  availableMemMb: () => number | null;
  uninterruptibleCount: () => number;
};

export const readDarwinAvailableMemMb = (exec: ExecFn = defaultExec): number | null => {
  const parsed = parseVmStatAvailableMb(exec(['vm_stat']) ?? '');
  if (parsed !== null) return parsed;
  const free = os.freemem();
  return Number.isFinite(free) ? Math.round(free / 1024 / 1024) : null;
};

export const readDarwinUninterruptibleCount = (exec: ExecFn = defaultExec): number => {
  const out = exec(['ps', '-axo', 'state=']);
  return out === null ? 0 : countUninterruptibleFromPs(out);
};

export const readDarwinHostSample = (nproc: number, metrics?: Partial<DarwinMetrics>): HostSample | null => {
  if (!Number.isInteger(nproc) || nproc < 1) return null;
  // A provided metric is used even when it returns null — `??` would hide a failed sample
  // behind the live os/vm_stat fallback and make the unavailable path untestable.
  const load1 = metrics?.load1 ? metrics.load1() : os.loadavg()[0];
  if (!Number.isFinite(load1)) return null;
  const memAvailableMb = metrics?.availableMemMb ? metrics.availableMemMb() : readDarwinAvailableMemMb();
  if (memAvailableMb === null) return null;
  const dState = metrics?.uninterruptibleCount ? metrics.uninterruptibleCount() : readDarwinUninterruptibleCount();
  return { memAvailableMb, load1, nproc, dState };
};

/** Node `os` fallback when /proc is missing (MemFree, not MemAvailable; D-state uncounted). */
export const readNodeOsSample = (nproc: number, load1 = os.loadavg()[0], freemem = os.freemem()): HostSample | null => {
  if (!Number.isInteger(nproc) || nproc < 1 || !Number.isFinite(load1) || !Number.isFinite(freemem)) return null;
  return { memAvailableMb: Math.round(freemem / 1024 / 1024), load1, nproc, dState: 0 };
};

/** Named Windows host sample via Node `os` metrics (or injected `metrics` for tests). */
export const readWindowsHostSample = (nproc: number, metrics?: Partial<WindowsMetrics>): HostSample | null => {
  if (!Number.isInteger(nproc) || nproc < 1) return null;
  const load1 = metrics?.load1 ? metrics.load1() : os.loadavg()[0];
  if (!Number.isFinite(load1)) return null;
  const memAvailableMb = metrics?.availableMemMb ? metrics.availableMemMb() : Math.round(os.freemem() / 1024 / 1024);
  if (memAvailableMb === null || !Number.isFinite(memAvailableMb)) return null;
  return { memAvailableMb, load1, nproc, dState: 0 };
};

export type CollectHostSampleOptions = {
  nproc: number;
  /** When set, only this /proc tree is read — no OS fallback (CLI `--proc-root`, tests). */
  procRoot?: string;
  platform?: string;
  env?: Record<string, string | undefined>;
  procVersion?: string | null;
  darwin?: Partial<DarwinMetrics>;
  windows?: Partial<WindowsMetrics>;
  osFallback?: () => HostSample | null;
};

export const collectHostSample = (opts: CollectHostSampleOptions): HostSample | null => {
  if (opts.procRoot !== undefined) return readHostSample(opts.procRoot, opts.nproc);
  const adapter = detectPlatformAdapter({
    platform: opts.platform,
    env: opts.env,
    procVersion: opts.procVersion,
  });
  return adapter.collectHostSample({
    nproc: opts.nproc,
    readProc: readHostSample,
    readDarwin: readDarwinHostSample,
    readWindows: readWindowsHostSample,
    readOsFallback: () => readNodeOsSample(opts.nproc),
    darwin: opts.darwin,
    windows: opts.windows,
    osFallback: opts.osFallback,
  });
};


export const evaluateResourceGate = (
  sample: HostSample | null,
  requested: number,
  t: ResourceGateThresholds,
): ResourceGateVerdict => {
  if (sample === null) {
    return {
      verdict: 'unavailable',
      batch_size: requested,
      reasons: ['host metrics unavailable (no readable /proc or platform sample, or no core count) — gate not applied'],
    };
  }
  const ratio = sample.load1 / sample.nproc;
  const mem = `MemAvailable ${sample.memAvailableMb}MB`;
  const load = `load1/nproc ${ratio.toFixed(2)}`;
  const defer: string[] = [];
  const degrade: string[] = [];
  if (sample.memAvailableMb < t.deferBelowMemMb) defer.push(`${mem} < ${t.deferBelowMemMb}MB`);
  else if (sample.memAvailableMb < t.fullAboveMemMb) degrade.push(`${mem} < ${t.fullAboveMemMb}MB`);
  if (ratio > t.deferAboveLoadRatio) defer.push(`${load} > ${t.deferAboveLoadRatio}`);
  else if (ratio > t.fullBelowLoadRatio) degrade.push(`${load} > ${t.fullBelowLoadRatio}`);
  if (sample.dState > t.deferAboveDState) defer.push(`D-state ${sample.dState} > ${t.deferAboveDState}`);
  if (sample.memPressure60 !== undefined && sample.memPressure60 >= t.deferAtMemPressurePct) defer.push(`memory pressure ${sample.memPressure60}% >= ${t.deferAtMemPressurePct}%`);
  if (defer.length) return { verdict: 'defer', batch_size: 0, reasons: [...defer, ...degrade] };
  if (degrade.length) return { verdict: 'degrade', batch_size: Math.min(1, requested), reasons: degrade };
  return { verdict: 'go', batch_size: requested, reasons: [] };
};
