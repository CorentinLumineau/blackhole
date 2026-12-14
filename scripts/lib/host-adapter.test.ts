import { describe, expect, test } from 'bun:test';
import {
  CONFIGURED_HOSTS,
  HOST_ADAPTERS,
  HOST_CHOICES_LIST,
  HOST_CHOICES_PIPE,
  detectHostAdapter,
  detectHostFromAdapters,
  detectSurfaceFromAdapters,
  getHostAdapter,
  isConfiguredHost,
  isHost,
} from './host-adapter.ts';

describe('HostAdapter registry and host matrix', () => {
  test('registers the seven supported hosts and derives CLI choice strings', () => {
    const expectedHosts = Object.keys({ antigravity: 1, claude: 1, cursor: 1, generic: 1, grokbot: 1, pi: 1, unharnessed: 1 }).sort();
    expect(Object.keys(CONFIGURED_HOSTS).sort()).toEqual(expectedHosts);
    expect(Object.keys(HOST_ADAPTERS).sort()).toEqual(Object.keys(CONFIGURED_HOSTS).sort());
    expect(HOST_CHOICES_PIPE).toBe('claude|cursor|antigravity|grokbot|unharnessed|pi|generic');
    expect(HOST_CHOICES_LIST).toBe('claude, cursor, antigravity, grokbot, unharnessed, pi, or generic');
  });

  test('isConfiguredHost accepts all six supported hosts and rejects unknown or arbitrary strings', () => {
    for (const host of Object.keys(CONFIGURED_HOSTS)) {
      expect(isConfiguredHost(host)).toBe(true);
      expect(isHost(host)).toBe(true);
    }
    expect(isConfiguredHost('unknown')).toBe(false);
    expect(isHost('unknown')).toBe(true);
    expect(isConfiguredHost('codex')).toBe(false);
    expect(isHost('codex')).toBe(false);
    expect(isConfiguredHost(undefined)).toBe(false);
  });

  test('getHostAdapter returns an adapter for each configured host and null for unknown', () => {
    expect(getHostAdapter('claude')?.id).toBe('claude');
    expect(getHostAdapter('cursor')?.id).toBe('cursor');
    expect(getHostAdapter('antigravity')?.id).toBe('antigravity');
    expect(getHostAdapter('grokbot')?.id).toBe('grokbot');
    expect(getHostAdapter('unharnessed')?.id).toBe('unharnessed');
    expect(getHostAdapter('generic')?.id).toBe('generic');
    expect(getHostAdapter('unknown')).toBeNull();
  });

  test('detectHostAdapter checks markers in priority order and never auto-detects generic', () => {
    expect(detectHostFromAdapters({})).toBe('unknown');
    expect(detectHostFromAdapters({ CLAUDECODE: '1', CURSOR_AGENT: '1', ANTIGRAVITY: '1', GROKBOT: '1' })).toBe('claude');
    expect(detectHostFromAdapters({ CURSOR_TRACE_ID: 't1', ANTIGRAVITY: '1', GROKBOT: '1' })).toBe('cursor');
    expect(detectHostFromAdapters({ ANTIGRAVITY_AGENT: '1', GROKBOT: '1' })).toBe('antigravity');
    expect(detectHostFromAdapters({ GROKBOT: '1' })).toBe('grokbot');
    expect(detectHostFromAdapters({ GROKBOT_AGENT: '1' })).toBe('grokbot');
    expect(detectHostAdapter({})).toBeNull();
  });

  test('detects Pi from its agent markers, after Unharnessed, Claude and Cursor', () => {
    expect(detectHostFromAdapters({ PI_CODING_AGENT: 'true' })).toBe('pi');
    expect(detectHostFromAdapters({ PI_CODING_AGENT_DIR: '/home/u/.pi/agent' })).toBe('pi');
    expect(detectHostFromAdapters({ PI_CODING_AGENT: '' })).toBe('unknown');
    expect(detectHostFromAdapters({ PI_CODING_AGENT: 'true', CLAUDECODE: '1' })).toBe('claude');
    expect(detectHostFromAdapters({ PI_CODING_AGENT: 'true', UNHARNESSED_KERNEL_OWNER_PID: '4242' })).toBe('unharnessed');
    expect(getHostAdapter('pi')?.id).toBe('pi');
    expect(HOST_ADAPTERS.pi.detectSurface).toBeUndefined();
    expect(HOST_ADAPTERS.pi.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.pi.usage.usesRateLimitCache).toBe(false);
    expect(HOST_ADAPTERS.pi.usage.unavailableReason).toContain('--usage-file');
    expect(HOST_ADAPTERS.pi.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });
  });

  test('unharnessed kernel markers win over host markers leaked from a parent terminal', () => {
    expect(detectHostFromAdapters({ UNHARNESSED_KERNEL_OWNER_PID: '4242' })).toBe('unharnessed');
    expect(detectHostFromAdapters({ UNHARNESSED_CODING_AGENT_DIR: '/home/u/.unharnessed' })).toBe('unharnessed');
    expect(detectHostFromAdapters({ UNHARNESSED_KERNEL_OWNER_PID: '4242', CLAUDECODE: '1', CURSOR_AGENT: '1' })).toBe('unharnessed');
    expect(detectHostFromAdapters({ UNHARNESSED_KERNEL_OWNER_PID: '' })).toBe('unknown');
    expect(HOST_ADAPTERS.unharnessed.detectSurface).toBeUndefined();
  });

  test('claude adapter owns surface detection while other adapters leave it null', () => {
    expect(HOST_ADAPTERS.claude.detectSurface?.({ CLAUDE_CODE_PROJECTS_SESSION: '1' })).toBe('project-thread');
    expect(HOST_ADAPTERS.claude.detectSurface?.({ CLAUDE_CODE_REMOTE: 'true' })).toBe('cloud');
    expect(HOST_ADAPTERS.claude.detectSurface?.({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toBe('headless');
    expect(HOST_ADAPTERS.claude.detectSurface?.({})).toBeNull();
    expect(HOST_ADAPTERS.cursor.detectSurface).toBeUndefined();
    expect(HOST_ADAPTERS.antigravity.detectSurface).toBeUndefined();
    expect(HOST_ADAPTERS.grokbot.detectSurface).toBeUndefined();
    expect(HOST_ADAPTERS.generic.detectSurface).toBeUndefined();
    expect(detectSurfaceFromAdapters({ CLAUDE_CODE_REMOTE: 'true' }, 'unknown')).toBe('cloud');
    expect(detectSurfaceFromAdapters({}, 'unknown')).toBe('local');
  });

  test('usage and spawn metadata match each host contract', () => {
    expect(HOST_ADAPTERS.claude.usage).toEqual({ kind: 'rate-limit-cache', usesRateLimitCache: true });
    expect(HOST_ADAPTERS.antigravity.usage).toEqual({ kind: 'antigravity-cli', usesRateLimitCache: false });
    expect(HOST_ADAPTERS.cursor.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.cursor.usage.usesRateLimitCache).toBe(false);
    expect(HOST_ADAPTERS.grokbot.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.grokbot.usage.usesRateLimitCache).toBe(false);
    expect(HOST_ADAPTERS.unharnessed.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.unharnessed.usage.usesRateLimitCache).toBe(false);
    expect(HOST_ADAPTERS.unharnessed.usage.unavailableReason).toMatch(/^unharnessed:/);
    expect(HOST_ADAPTERS.generic.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.generic.usage.usesRateLimitCache).toBe(false);

    expect(HOST_ADAPTERS.claude.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: true });
    expect(HOST_ADAPTERS.cursor.spawn).toEqual({ patternWhenNativeFanOut: 'C-lite', supportsProjectThread: false });
    expect(HOST_ADAPTERS.antigravity.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });
    expect(HOST_ADAPTERS.grokbot.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });
    expect(HOST_ADAPTERS.generic.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });
    expect(HOST_ADAPTERS.unharnessed.spawn).toEqual({
      patternWhenNativeFanOut: 'C',
      supportsProjectThread: false,
      builtInTools: ['agent', 'background-agents'],
    });
    for (const host of ['claude', 'cursor', 'antigravity', 'grokbot', 'pi', 'generic'] as const) {
      expect(HOST_ADAPTERS[host].spawn.builtInTools).toBeUndefined();
    }
  });
});
