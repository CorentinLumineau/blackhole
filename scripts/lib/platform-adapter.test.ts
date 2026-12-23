import { spawnSync } from 'child_process';
import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  PLATFORM_ADAPTERS,
  SUPPORTED_PLATFORMS,
  detectPlatform,
  detectPlatformAdapter,
  getPlatformAdapter,
  isSupportedPlatform,
} from './platform-adapter.ts';
import { prependPath, withTempDir, writeBunCliStub } from './test-fixtures.ts';

describe('PlatformAdapter detection and capability matrix', () => {
  test('registers linux, macos, windows, and wsl', () => {
    expect(Object.keys(SUPPORTED_PLATFORMS).sort()).toEqual(['linux', 'macos', 'windows', 'wsl']);
    expect(Object.keys(PLATFORM_ADAPTERS).sort()).toEqual(['linux', 'macos', 'windows', 'wsl']);
    for (const id of Object.keys(SUPPORTED_PLATFORMS)) {
      expect(isSupportedPlatform(id)).toBe(true);
    }
    expect(isSupportedPlatform('solaris')).toBe(false);
    expect(isSupportedPlatform(undefined)).toBe(false);
  });

  test('detectPlatform distinguishes linux, wsl, macos, and windows using mocked platform/env/procVersion', () => {
    expect(detectPlatform({ platform: 'linux', env: {}, procVersion: 'Linux version 6.8.0-generic' })).toBe('linux');
    expect(detectPlatform({ platform: 'android', env: {}, procVersion: null })).toBe('linux');
    expect(detectPlatform({ platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' }, procVersion: null })).toBe('wsl');
    expect(detectPlatform({ platform: 'linux', env: { WSL_INTEROP: '/run/WSL/1_interop' }, procVersion: null })).toBe('wsl');
    expect(
      detectPlatform({ platform: 'linux', env: {}, procVersion: 'Linux version 5.15.146.1-microsoft-standard-WSL2' }),
    ).toBe('wsl');
    expect(detectPlatform({ platform: 'darwin' })).toBe('macos');
    expect(detectPlatform({ platform: 'win32' })).toBe('windows');
  });

  test('detectPlatformAdapter returns matching backend capabilities, processes, and paths', () => {
    const linux = detectPlatformAdapter({ platform: 'linux', env: {}, procVersion: 'Linux 6.8' });
    expect(linux).toBe(getPlatformAdapter('linux'));
    expect(linux.sampleKind).toBe('linux-proc');
    expect(linux.capabilities).toEqual({ posixShell: true, symlinksByDefault: true, procFs: true, pathSeparator: ':' });
    expect(linux.processes).toEqual({ idleInhibitor: 'systemd-inhibit', signalProcessGroup: true });
    expect(linux.paths).toEqual({ envFileHookSupported: true, scriptLineEnding: 'lf' });

    const wsl = detectPlatformAdapter({ platform: 'linux', env: { WSL_DISTRO_NAME: 'Debian' }, procVersion: null });
    expect(wsl.id).toBe('wsl');
    expect(wsl.sampleKind).toBe('wsl-proc');
    expect(wsl.capabilities.procFs).toBe(true);
    expect(wsl.processes.idleInhibitor).toBe('none');

    const macos = detectPlatformAdapter({ platform: 'darwin' });
    expect(macos.id).toBe('macos');
    expect(macos.sampleKind).toBe('macos-vm-stat-ps');
    expect(macos.capabilities.procFs).toBe(false);
    expect(macos.processes.idleInhibitor).toBe('caffeinate');

    const win = detectPlatformAdapter({ platform: 'win32' });
    expect(win.id).toBe('windows');
    expect(win.sampleKind).toBe('windows-os-fallback');
    expect(win.capabilities).toEqual({ posixShell: false, symlinksByDefault: false, procFs: false, pathSeparator: ';' });
    expect(win.processes).toEqual({ idleInhibitor: 'none', signalProcessGroup: false });
    expect(win.paths).toEqual({ envFileHookSupported: false, scriptLineEnding: 'lf' });
  });
});

describe('cross-platform test stub helpers', () => {
  test('writeBunCliStub + prependPath executes without /bin/sh', () => {
    withTempDir('bun-cli-stub', (dir) => {
      const bin = path.join(dir, 'bin');
      writeBunCliStub(bin, 'fake-cli', 'console.log(JSON.stringify(process.argv.slice(2)));');
      const res = spawnSync('fake-cli', ['--ok', '1'], {
        encoding: 'utf-8',
        env: { ...process.env, PATH: prependPath(bin) },
        shell: process.platform === 'win32',
      });
      expect(res.status).toBe(0);
      expect(JSON.parse(res.stdout.trim())).toEqual(['--ok', '1']);
    });
  });
});

describe('default host readers', () => {
  const noEnv = {};

  test('reads /proc/version for the WSL marker when nothing is injected', () => {
    const read = spyOn(fs, 'readFileSync').mockImplementation((() => 'Linux version 5.15 (Microsoft@Microsoft.com)') as never);
    try {
      expect(detectPlatform({ platform: 'linux', env: noEnv })).toBe('wsl');
      expect(read).toHaveBeenCalledWith('/proc/version', 'utf-8');
    } finally {
      read.mockRestore();
    }
  });

  test('an unreadable /proc/version leaves the host plain linux', () => {
    const read = spyOn(fs, 'readFileSync').mockImplementation((() => {
      throw new Error('ENOENT');
    }) as never);
    try {
      expect(detectPlatform({ platform: 'linux', env: noEnv })).toBe('linux');
    } finally {
      read.mockRestore();
    }
  });

  test('the linux sample prefers /proc and falls back to the OS reader only when /proc gives nothing', () => {
    const fromProc = { nproc: 4 } as never;
    const fromOs = { nproc: 2 } as never;
    let fallbackCalls = 0;
    const ctx = (proc: unknown) => ({
      nproc: 4,
      readProc: () => proc as never,
      readOsFallback: () => {
        fallbackCalls++;
        return fromOs;
      },
    });
    for (const id of ['linux', 'wsl'] as const) {
      expect(PLATFORM_ADAPTERS[id].collectHostSample(ctx(fromProc) as never)).toBe(fromProc);
    }
    expect(fallbackCalls).toBe(0);
    expect(PLATFORM_ADAPTERS.linux.collectHostSample(ctx(null) as never)).toBe(fromOs);
    const windowsSample = { nproc: 8 } as never;
    const windowsCtx = { nproc: 8, readWindows: () => windowsSample };
    expect(PLATFORM_ADAPTERS.windows.collectHostSample(windowsCtx as never)).toBe(windowsSample);
    expect(PLATFORM_ADAPTERS.windows.collectHostSample({ ...windowsCtx, osFallback: () => fromOs } as never)).toBe(fromOs);
  });
});
