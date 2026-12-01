import { describe, expect, test } from 'bun:test';
import * as path from 'path';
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
  test('registers the five supported hosts and derives CLI choice strings', () => {
    const expectedHosts = Object.keys({ antigravity: 1, claude: 1, cursor: 1, generic: 1, grokbot: 1 }).sort();
    expect(Object.keys(CONFIGURED_HOSTS).sort()).toEqual(expectedHosts);
    expect(Object.keys(HOST_ADAPTERS).sort()).toEqual(Object.keys(CONFIGURED_HOSTS).sort());
    expect(HOST_CHOICES_PIPE).toBe('claude|cursor|antigravity|grokbot|generic');
    expect(HOST_CHOICES_LIST).toBe('claude, cursor, antigravity, grokbot, or generic');
  });

  test('isConfiguredHost accepts all five supported hosts and rejects unknown or arbitrary strings', () => {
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

  test('usage, spawn, claims, and hooks metadata match each host contract', () => {
    expect(HOST_ADAPTERS.claude.usage).toEqual({ kind: 'rate-limit-cache', usesRateLimitCache: true });
    expect(HOST_ADAPTERS.antigravity.usage).toEqual({ kind: 'antigravity-cli', usesRateLimitCache: false });
    expect(HOST_ADAPTERS.cursor.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.cursor.usage.usesRateLimitCache).toBe(false);
    expect(HOST_ADAPTERS.grokbot.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.grokbot.usage.usesRateLimitCache).toBe(false);
    expect(HOST_ADAPTERS.generic.usage.kind).toBe('none');
    expect(HOST_ADAPTERS.generic.usage.usesRateLimitCache).toBe(false);

    expect(HOST_ADAPTERS.claude.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: true });
    expect(HOST_ADAPTERS.cursor.spawn).toEqual({ patternWhenNativeFanOut: 'C-lite', supportsProjectThread: false });
    expect(HOST_ADAPTERS.antigravity.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });
    expect(HOST_ADAPTERS.grokbot.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });
    expect(HOST_ADAPTERS.generic.spawn).toEqual({ patternWhenNativeFanOut: 'C', supportsProjectThread: false });

    expect(HOST_ADAPTERS.claude.claims).toEqual({ defaultLane: 'claude', branchPrefixes: ['claude/', 'blackhole/'] });
    expect(HOST_ADAPTERS.cursor.claims).toEqual({ defaultLane: 'cursor', branchPrefixes: ['cursor/'] });
    expect(HOST_ADAPTERS.antigravity.claims).toEqual({ defaultLane: 'antigravity', branchPrefixes: ['antigravity/'] });
    expect(HOST_ADAPTERS.grokbot.claims).toEqual({ defaultLane: 'grokbot', branchPrefixes: ['grokbot/'] });
    expect(HOST_ADAPTERS.generic.claims).toEqual({ defaultLane: null, branchPrefixes: [] });

    expect(HOST_ADAPTERS.claude.hooks.supportsSessionStartEnvHook).toBe(true);
    expect(HOST_ADAPTERS.claude.hooks.settingsRoot({}, '/home/u')).toBe(path.join('/home/u', '.claude'));
    expect(HOST_ADAPTERS.claude.hooks.settingsRoot({ CLAUDE_CONFIG_DIR: '/custom/claude' }, '/home/u')).toBe('/custom/claude');
    expect(HOST_ADAPTERS.cursor.hooks.settingsRoot({}, '/home/u')).toBe(path.join('/home/u', '.cursor'));
    expect(HOST_ADAPTERS.antigravity.hooks.settingsRoot({}, '/home/u')).toBe(path.join('/home/u', '.gemini'));
    expect(HOST_ADAPTERS.grokbot.hooks.settingsRoot({}, '/home/u')).toBeNull();
    expect(HOST_ADAPTERS.generic.hooks.settingsRoot({}, '/home/u')).toBeNull();
  });
});
