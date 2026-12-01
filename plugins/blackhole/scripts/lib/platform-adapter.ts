import * as fs from 'fs';
import type { DarwinMetrics, HostSample } from './resource-gate.ts';

// PlatformAdapter (#1755): encapsulates OS-specific resource sampling, capabilities, process
// controls, and path/shell conventions for linux, macos, windows, and wsl. Adding an OS is a new
// entry in PLATFORM_ADAPTERS, not another branch at call sites.

export const SUPPORTED_PLATFORMS = {
  linux: true,
  macos: true,
  windows: true,
  wsl: true,
} as const;

export type PlatformId = keyof typeof SUPPORTED_PLATFORMS;

export type PlatformCapabilities = {
  readonly posixShell: boolean;
  readonly symlinksByDefault: boolean;
  readonly procFs: boolean;
  readonly pathSeparator: ':' | ';';
};

export type PlatformProcesses = {
  readonly idleInhibitor: 'systemd-inhibit' | 'caffeinate' | 'none';
  readonly signalProcessGroup: boolean;
};

export type PlatformPaths = {
  readonly envFileHookSupported: boolean;
  readonly scriptLineEnding: 'lf';
};

export type WindowsMetrics = {
  readonly load1: () => number;
  readonly availableMemMb: () => number | null;
};

export type PlatformSampleContext = {
  readonly nproc: number;
  readonly readProc: (procRoot: string, nproc: number) => HostSample | null;
  readonly readDarwin: (nproc: number, metrics?: Partial<DarwinMetrics>) => HostSample | null;
  readonly readWindows: (nproc: number, metrics?: Partial<WindowsMetrics>) => HostSample | null;
  readonly readOsFallback: () => HostSample | null;
  readonly darwin?: Partial<DarwinMetrics>;
  readonly windows?: Partial<WindowsMetrics>;
  readonly osFallback?: () => HostSample | null;
};

export type PlatformAdapter = {
  readonly id: PlatformId;
  readonly sampleKind: 'linux-proc' | 'wsl-proc' | 'macos-vm-stat-ps' | 'windows-os-fallback';
  readonly capabilities: PlatformCapabilities;
  readonly processes: PlatformProcesses;
  readonly paths: PlatformPaths;
  readonly collectHostSample: (ctx: PlatformSampleContext) => HostSample | null;
};

export type DetectPlatformOptions = {
  platform?: string;
  env?: Record<string, string | undefined>;
  procVersion?: string | null;
  readProcVersion?: () => string | null;
};

const defaultReadProcVersion = (): string | null => {
  try {
    return fs.readFileSync('/proc/version', 'utf-8');
  } catch {
    return null;
  }
};

/** True when `value` is a declared `PlatformId`. */
export const isSupportedPlatform = (value: unknown): value is PlatformId =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(SUPPORTED_PLATFORMS, value);

/**
 * Detects the runtime platform (`linux | macos | windows | wsl`). Explicitly names WSL when
 * running on Linux with `WSL_DISTRO_NAME`, `WSL_INTEROP`, or a Microsoft `/proc/version`.
 */
export const detectPlatform = (opts?: DetectPlatformOptions): PlatformId => {
  const platform = opts?.platform ?? process.platform;
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  if (platform === 'linux' || platform === 'android') {
    const env = opts?.env ?? process.env;
    if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return 'wsl';
    const procVersion =
      opts?.procVersion !== undefined
        ? opts.procVersion
        : opts?.readProcVersion
          ? opts.readProcVersion()
          : defaultReadProcVersion();
    if (/microsoft/i.test(procVersion ?? '')) return 'wsl';
    return 'linux';
  }
  return 'linux';
};

const collectLinuxOrWslSample = (ctx: PlatformSampleContext): HostSample | null => {
  const sample = ctx.readProc('/proc', ctx.nproc);
  if (sample) return sample;
  return (ctx.osFallback ?? ctx.readOsFallback)();
};

export const PLATFORM_ADAPTERS: Readonly<Record<PlatformId, PlatformAdapter>> = {
  linux: {
    id: 'linux',
    sampleKind: 'linux-proc',
    capabilities: { posixShell: true, symlinksByDefault: true, procFs: true, pathSeparator: ':' },
    processes: { idleInhibitor: 'systemd-inhibit', signalProcessGroup: true },
    paths: { envFileHookSupported: true, scriptLineEnding: 'lf' },
    collectHostSample: collectLinuxOrWslSample,
  },
  wsl: {
    id: 'wsl',
    sampleKind: 'wsl-proc',
    capabilities: { posixShell: true, symlinksByDefault: true, procFs: true, pathSeparator: ':' },
    processes: { idleInhibitor: 'none', signalProcessGroup: true },
    paths: { envFileHookSupported: true, scriptLineEnding: 'lf' },
    collectHostSample: collectLinuxOrWslSample,
  },
  macos: {
    id: 'macos',
    sampleKind: 'macos-vm-stat-ps',
    capabilities: { posixShell: true, symlinksByDefault: true, procFs: false, pathSeparator: ':' },
    processes: { idleInhibitor: 'caffeinate', signalProcessGroup: true },
    paths: { envFileHookSupported: true, scriptLineEnding: 'lf' },
    collectHostSample: (ctx) => ctx.readDarwin(ctx.nproc, ctx.darwin),
  },
  windows: {
    id: 'windows',
    sampleKind: 'windows-os-fallback',
    capabilities: { posixShell: false, symlinksByDefault: false, procFs: false, pathSeparator: ';' },
    processes: { idleInhibitor: 'none', signalProcessGroup: false },
    paths: { envFileHookSupported: false, scriptLineEnding: 'lf' },
    collectHostSample: (ctx) => (ctx.osFallback ? ctx.osFallback() : ctx.readWindows(ctx.nproc, ctx.windows)),
  },
};

/** Returns the `PlatformAdapter` for `id`. */
export const getPlatformAdapter = (id: PlatformId): PlatformAdapter => PLATFORM_ADAPTERS[id];

/** Detects the active platform and returns its `PlatformAdapter`. */
export const detectPlatformAdapter = (opts?: DetectPlatformOptions): PlatformAdapter =>
  getPlatformAdapter(detectPlatform(opts));
