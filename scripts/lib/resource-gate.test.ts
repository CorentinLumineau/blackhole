import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import {
  DEFAULT_RESOURCE_GATE,
  collectHostSample,
  countDState,
  countUninterruptibleFromPs,
  defaultExec,
  readDarwinAvailableMemMb,
  readDarwinUninterruptibleCount,
  evaluateResourceGate,
  hostReading,
  parseLoad1,
  parseMemAvailableMb,
  parseVmStatAvailableMb,
  readDarwinHostSample,
  readHostSample,
  readNodeOsSample,
  readWindowsHostSample,
  type HostSample,
} from './resource-gate.ts';
import { makeTempDir } from './fs.ts';
import { acquireSlot, resolveStore } from './worker-slots.ts';

const SCRIPT_PATH = path.join(import.meta.dir, '..', 'resource-gate.ts');
const healthy: HostSample = { memAvailableMb: 8000, load1: 2, nproc: 12, dState: 0 };
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const fakeProc = (meminfo: string, loadavg: string, states: string[]): string => {
  const dir = makeTempDir('resource-gate');
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'meminfo'), meminfo);
  fs.writeFileSync(path.join(dir, 'loadavg'), loadavg);
  states.forEach((state, i) => {
    fs.mkdirSync(path.join(dir, String(100 + i)));
    fs.writeFileSync(path.join(dir, String(100 + i), 'stat'), `${100 + i} (a (b) c) ${state} 1 2 3`);
  });
  return dir;
};

describe('host metric parsers', () => {
  test('parseMemAvailableMb reads the MemAvailable line in kB and returns MB', () => {
    expect(parseMemAvailableMb('MemTotal: 32000000 kB\nMemAvailable:    2048000 kB\n')).toBe(2000);
  });

  test('parseMemAvailableMb returns null when the line is absent', () => {
    expect(parseMemAvailableMb('MemTotal: 32000000 kB\n')).toBeNull();
  });

  test('parseLoad1 reads the first loadavg field', () => {
    expect(parseLoad1('3.77 2.69 2.66 10/4911 863464\n')).toBe(3.77);
    expect(parseLoad1('')).toBeNull();
  });

  test('countDState reads the state after the last ")" so a comm containing parens cannot shift it', () => {
    expect(countDState(['1 (x) D 0', '2 (a (b) c) D 0', '3 (y) S 0', '4 (z) R 0'])).toBe(2);
  });
});

describe('evaluateResourceGate', () => {
  test('go: healthy host keeps the requested batch', () => {
    expect(evaluateResourceGate(healthy, 4, DEFAULT_RESOURCE_GATE)).toEqual({ verdict: 'go', batch_size: 4, reasons: [] });
  });

  test('degrade: memory between the defer and full thresholds cuts the batch to one', () => {
    const v = evaluateResourceGate({ ...healthy, memAvailableMb: 3000 }, 4, DEFAULT_RESOURCE_GATE);
    expect(v.verdict).toBe('degrade');
    expect(v.batch_size).toBe(1);
    expect(v.reasons[0]).toContain('MemAvailable 3000MB');
  });

  test('degrade: load ratio between 1.0 and 2.0 cuts the batch to one', () => {
    expect(evaluateResourceGate({ ...healthy, load1: 18 }, 4, DEFAULT_RESOURCE_GATE).verdict).toBe('degrade');
  });

  test('defer: low memory spawns nothing', () => {
    expect(evaluateResourceGate({ ...healthy, memAvailableMb: 1900 }, 4, DEFAULT_RESOURCE_GATE)).toMatchObject({
      verdict: 'defer',
      batch_size: 0,
    });
  });

  test('defer: load ratio above 2.0 spawns nothing', () => {
    expect(evaluateResourceGate({ ...healthy, load1: 30 }, 4, DEFAULT_RESOURCE_GATE).verdict).toBe('defer');
  });

  test('defer: D-state count above the threshold wins even when load looks low', () => {
    const v = evaluateResourceGate({ ...healthy, load1: 1, dState: 11 }, 4, DEFAULT_RESOURCE_GATE);
    expect(v.verdict).toBe('defer');
    expect(v.reasons.join(' ')).toContain('D-state 11');
  });

  test('thresholds are exact: the defer and full boundaries sit on the documented side', () => {
    const at = (patch: Partial<HostSample>) => evaluateResourceGate({ ...healthy, ...patch }, 4, DEFAULT_RESOURCE_GATE).verdict;
    expect(at({ memAvailableMb: 2499 })).toBe('defer');
    expect(at({ memAvailableMb: 2500 })).toBe('degrade');
    expect(at({ memAvailableMb: 3499 })).toBe('degrade');
    expect(at({ memAvailableMb: 3500 })).toBe('go');
    expect(at({ load1: 12 })).toBe('go');
    expect(at({ load1: 12.12 })).toBe('degrade');
    expect(at({ load1: 24 })).toBe('degrade');
    expect(at({ load1: 24.12 })).toBe('defer');
    expect(at({ dState: 10 })).toBe('go');
    expect(at({ dState: 11 })).toBe('defer');
    expect(at({ memPressure60: 24.9 })).toBe('go');
    expect(at({ memPressure60: 25 })).toBe('defer');
  });

  test('a zero-sized request stays zero on go and degrade', () => {
    expect(evaluateResourceGate(healthy, 0, DEFAULT_RESOURCE_GATE).batch_size).toBe(0);
    expect(evaluateResourceGate({ ...healthy, memAvailableMb: 3000 }, 0, DEFAULT_RESOURCE_GATE).batch_size).toBe(0);
  });

  test('defer outranks degrade when both fire', () => {
    expect(evaluateResourceGate({ ...healthy, memAvailableMb: 3000, load1: 30 }, 4, DEFAULT_RESOURCE_GATE).verdict).toBe('defer');
  });

  test('unavailable: no sample fails open with the requested batch and an explicit reason', () => {
    const v = evaluateResourceGate(null, 4, DEFAULT_RESOURCE_GATE);
    expect(v.verdict).toBe('unavailable');
    expect(v.batch_size).toBe(4);
    expect(v.reasons[0]).toContain('unavailable');
  });
});


describe('readHostSample', () => {
  test('reads meminfo, loadavg and per-process stat files under the given proc root', () => {
    const dir = fakeProc('MemAvailable: 3072000 kB\n', '5.00 1 1 1/1 1\n', ['D', 'S', 'D']);
    expect(readHostSample(dir, 12)).toEqual({ memAvailableMb: 3000, load1: 5, nproc: 12, dState: 2 });
  });

  test('reads how full the swap space is, and nothing on a host without swap', () => {
    const swapOf = (swap: string) => readHostSample(fakeProc(`MemAvailable: 3072000 kB\n${swap}`, '5.00 1 1 1/1 1\n', []), 12)?.swapUsedPct;
    expect(swapOf('SwapTotal: 8000 kB\nSwapFree: 2000 kB\n')).toBe(75);
    expect(swapOf('SwapTotal: 0 kB\nSwapFree: 0 kB\n')).toBeUndefined();
    expect(swapOf('')).toBeUndefined();
  });

  test('reads the memory pressure of the last minute when the kernel reports it', () => {
    const dir = fakeProc('MemAvailable: 3072000 kB\n', '5.00 1 1 1/1 1\n', []);
    fs.mkdirSync(path.join(dir, 'pressure'));
    fs.writeFileSync(path.join(dir, 'pressure', 'memory'), 'some avg10=1.00 avg60=12.34 avg300=0.50 total=9\nfull avg10=0.00 avg60=3.00 avg300=0.00 total=1\n');
    expect(hostReading(readHostSample(dir, 12))).toEqual({ mem_available_mb: 3000, load1: 5, cores: 12, mem_pressure_avg60: 12.34 });
  });

  test('skips a pid directory whose stat has gone', () => {
    const dir = fakeProc('MemAvailable: 3072000 kB\n', '5.00 1 1 1/1 1\n', ['D']);
    fs.mkdirSync(path.join(dir, '999'));
    expect(readHostSample(dir, 12)?.dState).toBe(1);
  });

  test('returns null for a core count that is not a positive integer', () => {
    const dir = fakeProc('MemAvailable: 3072000 kB\n', '5.00 1 1 1/1 1\n', []);
    expect(readHostSample(dir, 0)).toBeNull();
    expect(readHostSample(dir, Number.NaN)).toBeNull();
  });

  test('returns null when the proc root has no meminfo', () => {
    const dir = makeTempDir('resource-gate');
    tempDirs.push(dir);
    expect(readHostSample(dir, 12)).toBeNull();
  });
});

describe('resource-gate CLI', () => {
  const run = (args: string[]) => {
    const r = Bun.spawnSync(['bun', 'run', SCRIPT_PATH, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, BLACKHOLE_ACCOUNT: 'resource-gate-test' },
    });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };

  test('prints the verdict JSON for a fake proc root', () => {
    const dir = fakeProc('MemAvailable: 2048000 kB\n', '1.0 1 1 1/1 1\n', []);
    const r = run(['--requested', '4', '--proc-root', dir, '--nproc', '12']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ verdict: 'defer', batch_size: 0 });
  });

  test('an unavailable host prints the reason on stderr, never a silent pass', () => {
    const dir = makeTempDir('resource-gate');
    tempDirs.push(dir);
    const r = run(['--requested', '3', '--proc-root', dir]);
    expect(JSON.parse(r.out)).toMatchObject({ verdict: 'unavailable', batch_size: 3 });
    expect(r.err).toContain('unavailable');
  });

  test('a non-numeric --nproc exits 2 instead of passing silently', () => {
    const dir = fakeProc('MemAvailable: 9000000 kB\n', '1.0 1 1 1/1 1\n', []);
    expect(run(['--requested', '2', '--proc-root', dir, '--nproc', 'abc']).code).toBe(2);
  });

  test('a retired resource_policy.gate block in config is ignored: the fixed thresholds decide', () => {
    const dir = fakeProc('MemAvailable: 2048000 kB\n', '1.0 1 1 1/1 1\n', []);
    const config = path.join(dir, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ resource_policy: { gate: { defer_below_mem_mb: 100, defer_above_dstate: 'ten' } } }));
    const r = run(['--requested', '2', '--proc-root', dir, '--nproc', '4', '--config', config]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).verdict).toBe('defer');
  });

  test('missing --requested exits 2', () => {
    expect(run([]).code).toBe(2);
  });

  test('--slot-cap lowers batch_size to the slots other sessions leave free and says why', () => {
    const proc = fakeProc('MemAvailable: 9000000 kB\n', '0.5 1 1 1/1 1\n', []);
    const slotsDir = makeTempDir('resource-gate-slots');
    tempDirs.push(slotsDir);
    const base = JSON.parse(run(['--requested', '3', '--proc-root', proc, '--nproc', '12']).out);
    expect(base.batch_size).toBe(3);
    acquireSlot(resolveStore({ dir: slotsDir, account: 'resource-gate-test' }), { session: 'other', repo: 'r', issue: 1, cap: 4 });
    const capped = JSON.parse(run(['--requested', '3', '--proc-root', proc, '--nproc', '12', '--slot-cap', '2', '--slots-dir', slotsDir]).out);
    expect(capped.batch_size).toBe(1);
    expect(capped.reasons.join(' ')).toContain('worker slots');
  });

  test('a bad --slot-cap fails open: warns on stderr, batch_size unchanged', () => {
    const proc = fakeProc('MemAvailable: 9000000 kB\n', '0.5 1 1 1/1 1\n', []);
    const r = run(['--requested', '3', '--proc-root', proc, '--nproc', '12', '--slot-cap', 'many']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).batch_size).toBe(3);
    expect(r.err).toContain('--slot-cap');
  });
});


const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               100000.
Pages active:                             200000.
Pages inactive:                            50000.
Pages speculative:                         10000.
Pages wired down:                          30000.
Pages purgeable:                           20000.
`

describe('darwin / os host metric parsers', () => {
  test('parseVmStatAvailableMb uses free+speculative+inactive+purgeable times the page size', () => {
    // (100000 + 10000 + 50000 + 20000) * 16384 / 1024 / 1024 = 2812.5 → 2813
    expect(parseVmStatAvailableMb(VM_STAT)).toBe(2813);
  });

  test('parseVmStatAvailableMb returns null without a page size or Pages free', () => {
    expect(parseVmStatAvailableMb('Pages free: 100.\n')).toBeNull();
    expect(parseVmStatAvailableMb('Mach Virtual Memory Statistics: (page size of 4096 bytes)\n')).toBeNull();
  });

  test('parseVmStatAvailableMb treats missing optional page classes as zero', () => {
    const onlyFree = 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 1024.\n';
    expect(parseVmStatAvailableMb(onlyFree)).toBe(4);
  });

  test('countUninterruptibleFromPs counts U and D in the first state character', () => {
    expect(countUninterruptibleFromPs('U\nS\nR\nUN\nSs\nD\n\n')).toBe(3);
    expect(countUninterruptibleFromPs('')).toBe(0);
  });
});

describe('collectHostSample', () => {
  const healthyDarwin = {
    load1: () => 1.5,
    availableMemMb: () => 8000,
    uninterruptibleCount: () => 0,
  };

  test('an explicit proc root is used on darwin and does not fall back to OS metrics', () => {
    const dir = fakeProc('MemAvailable: 3072000 kB\n', '5.00 1 1 1/1 1\n', ['S']);
    expect(collectHostSample({ nproc: 12, procRoot: dir, platform: 'darwin', darwin: healthyDarwin })).toEqual({
      memAvailableMb: 3000,
      load1: 5,
      nproc: 12,
      dState: 0,
    });
  });

  test('an explicit empty proc root stays unavailable and does not fall back', () => {
    const dir = makeTempDir('resource-gate');
    tempDirs.push(dir);
    expect(collectHostSample({ nproc: 12, procRoot: dir, platform: 'darwin', darwin: healthyDarwin })).toBeNull();
    expect(collectHostSample({ nproc: 12, procRoot: dir, platform: 'linux', env: {}, procVersion: null })).toBeNull();
    expect(collectHostSample({ nproc: 12, procRoot: dir, platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' } })).toBeNull();
    expect(collectHostSample({ nproc: 12, procRoot: dir, platform: 'win32' })).toBeNull();
  });

  test('wsl routes through the wsl adapter and respects explicit procRoot', () => {
    const dir = fakeProc('MemAvailable: 4096000 kB\n', '2.00 1 1 1/1 1\n', ['S']);
    expect(
      collectHostSample({ nproc: 8, procRoot: dir, platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' } }),
    ).toEqual({ memAvailableMb: 4000, load1: 2, nproc: 8, dState: 0 });
  });

  test('windows uses readWindowsHostSample and honours injected windows metrics or osFallback', () => {
    expect(
      collectHostSample({
        nproc: 4,
        platform: 'win32',
        windows: { load1: () => 0.75, availableMemMb: () => 6144 },
      }),
    ).toEqual({ memAvailableMb: 6144, load1: 0.75, nproc: 4, dState: 0 });
    expect(
      collectHostSample({
        nproc: 4,
        platform: 'win32',
        windows: { load1: () => 0.75, availableMemMb: () => null },
      }),
    ).toBeNull();
    expect(readWindowsHostSample(0, { load1: () => 1, availableMemMb: () => 4096 })).toBeNull();
  });

  test('darwin without a proc root uses the injected platform sample, not /proc', () => {
    const sample = collectHostSample({ nproc: 8, platform: 'darwin', darwin: healthyDarwin });
    expect(sample).toEqual({ memAvailableMb: 8000, load1: 1.5, nproc: 8, dState: 0 });
    expect(evaluateResourceGate(sample, 4, DEFAULT_RESOURCE_GATE)).toMatchObject({ verdict: 'go', batch_size: 4 });
  });

  test('darwin without a proc root is unavailable when the platform sample cannot be read', () => {
    expect(
      collectHostSample({
        nproc: 8,
        platform: 'darwin',
        darwin: { load1: () => 1, availableMemMb: () => null, uninterruptibleCount: () => 0 },
      }),
    ).toBeNull();
  });

  test('darwin defers when the injected sample is below the memory threshold', () => {
    const sample = readDarwinHostSample(8, {
      load1: () => 1,
      availableMemMb: () => 1900,
      uninterruptibleCount: () => 0,
    });
    expect(evaluateResourceGate(sample, 4, DEFAULT_RESOURCE_GATE)).toMatchObject({ verdict: 'defer', batch_size: 0 });
  });

  test('a non-darwin host with no /proc uses the os fallback (linux uses /proc first)', () => {
    const fallback = collectHostSample({
      nproc: 4,
      platform: 'win32',
      osFallback: () => readNodeOsSample(4, 0.5, 8 * 1024 * 1024 * 1024),
    });
    expect(fallback).toEqual({ memAvailableMb: 8192, load1: 0.5, nproc: 4, dState: 0 });
  });

  test('readNodeOsSample rejects a non-positive core count', () => {
    expect(readNodeOsSample(0, 1, 1000)).toBeNull();
    expect(readDarwinHostSample(0, healthyDarwin)).toBeNull();
  });
});

describe('darwin readers and unreadable proc', () => {
  test('defaultExec returns stdout on success and null on failure or a missing binary', () => {
    expect(defaultExec([process.execPath, '-e', 'process.stdout.write("ok")'])).toBe('ok');
    expect(defaultExec([process.execPath, '-e', 'process.exit(3)'])).toBeNull();
    expect(defaultExec(['bh-no-such-binary'])).toBeNull();
  });

  test('available memory comes from vm_stat, else from the OS free figure', () => {
    const vmStat = 'page size of 4096 bytes\nPages free: 256.\nPages inactive: 256.\n';
    expect(readDarwinAvailableMemMb(() => vmStat)).toBe(2);
    const free = spyOn(os, 'freemem').mockImplementation(() => 3 * 1024 * 1024);
    try {
      expect(readDarwinAvailableMemMb(() => null)).toBe(3);
    } finally {
      free.mockRestore();
    }
  });

  test('uninterruptible count reads ps states and is zero when ps fails', () => {
    const calls: string[][] = [];
    expect(readDarwinUninterruptibleCount((argv) => (calls.push(argv), 'U\n S\nD+\n'))).toBe(2);
    expect(calls).toEqual([['ps', '-axo', 'state=']]);
    expect(readDarwinUninterruptibleCount(() => null)).toBe(0);
  });

  test('a proc root whose entries cannot be listed gives no sample', () => {
    const list = spyOn(fs, 'readdirSync').mockImplementation(() => {
      throw new Error('EACCES');
    });
    const read = spyOn(fs, 'readFileSync').mockImplementation(((file: string) =>
      String(file).endsWith('meminfo') ? 'MemAvailable: 1024 kB\n' : '0.5 0 0 1/1 1\n') as never);
    try {
      expect(readHostSample('/proc', 4)).toBeNull();
    } finally {
      list.mockRestore();
      read.mockRestore();
    }
  });
});
