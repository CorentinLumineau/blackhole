import { describe, expect, test } from 'bun:test';
import { HOST_ENV_PATTERN, hermeticEnv, restoreHostEnv, stripHostEnv } from './test-host-env.ts';

describe('HOST_ENV_PATTERN', () => {
  test('matches all supported host, usage, peer, and plugin env prefixes', () => {
    const matching = [
      'ANTIGRAVITY',
      'ANTIGRAVITY_AGENT',
      'ANTIGRAVITY_CONVERSATION_ID',
      'AGY',
      'AGY_BIN',
      'CLAUDECODE',
      'CLAUDE',
      'CLAUDE_CONFIG_DIR',
      'CLAUDE_CODE_SESSION_ID',
      'CURSOR',
      'CURSOR_TRACE_ID',
      'GROKBOT',
      'GROKBOT_AGENT',
      'UNHARNESSED',
      'UNHARNESSED_BIN',
    ];
    for (const key of matching) {
      expect(HOST_ENV_PATTERN.test(key)).toBe(true);
    }

    const nonMatching = [
      'HOME',
      'PATH',
      'GIT_CEILING_DIRECTORIES',
      'ANTIGRAVITY2',
      'CLAUDE2',
      'MY_CLAUDE_VAR',
      'CURSORX',
      'GROKBOTX',
      'UNHARNESSEDX',
    ];
    for (const key of nonMatching) {
      expect(HOST_ENV_PATTERN.test(key)).toBe(false);
    }
  });
});

describe('stripHostEnv and restoreHostEnv', () => {
  test('strips host keys, preserves non-host keys, and restores original defined/undefined state', () => {
    const target: Record<string, string | undefined> = {
      HOME: '/tmp/home',
      PATH: '/usr/bin',
      ANTIGRAVITY: '1',
      AGY_BIN: '/usr/local/bin/agy',
      CLAUDECODE: '1',
      CLAUDE_CONFIG_DIR: '/tmp/.claude',
      CURSOR_TRACE_ID: 'trace-1',
      GROKBOT_AGENT: '1',
      UNHARNESSED_KERNEL_OWNER_PID: '42',
    };

    const saved = stripHostEnv(target);

    expect(target).toEqual({
      HOME: '/tmp/home',
      PATH: '/usr/bin',
    });

    // Simulate a test mutating both existing and previously absent host keys.
    target.ANTIGRAVITY = 'mutated';
    target.CLAUDE_CODE_SESSION_ID = 'injected-during-test';
    target.GROKBOT = 'injected-during-test';
    target.CUSTOM_NON_HOST = 'keep';

    restoreHostEnv(target, saved);

    expect(target).toEqual({
      HOME: '/tmp/home',
      PATH: '/usr/bin',
      ANTIGRAVITY: '1',
      AGY_BIN: '/usr/local/bin/agy',
      CLAUDECODE: '1',
      CLAUDE_CONFIG_DIR: '/tmp/.claude',
      CURSOR_TRACE_ID: 'trace-1',
      GROKBOT_AGENT: '1',
      UNHARNESSED_KERNEL_OWNER_PID: '42',
      CUSTOM_NON_HOST: 'keep',
    });
    expect('CLAUDE_CODE_SESSION_ID' in target).toBe(false);
    expect('GROKBOT' in target).toBe(false);
  });

  test('restores keys whose saved value was explicitly undefined by deleting them', () => {
    const target: Record<string, string | undefined> = {
      CLAUDECODE: undefined,
      HOME: '/tmp/home',
    };

    const saved = stripHostEnv(target);
    expect('CLAUDECODE' in target).toBe(false);

    target.CLAUDECODE = '1';
    restoreHostEnv(target, saved);

    expect('CLAUDECODE' in target).toBe(false);
    expect(target.HOME).toBe('/tmp/home');
  });
});

describe('hermeticEnv', () => {
  test('strips host keys from source, drops undefined values, and sets GIT_CEILING_DIRECTORIES when ceilingDir is given', () => {
    const source: Record<string, string | undefined> = {
      PATH: '/usr/bin',
      EMPTY_VAL: undefined,
      ANTIGRAVITY_AGENT: '1',
      AGY_BIN: '/bad/agy',
      CLAUDECODE: '1',
      CLAUDE_CONFIG_DIR: '/bad/claude',
      CURSOR_AGENT: '1',
      GROKBOT: '1',
      UNHARNESSED_BIN: '/bad/unharnessed',
    };

    const env = hermeticEnv({ source, ceilingDir: '/repo/root' });

    expect(env).toEqual({
      PATH: '/usr/bin',
      GIT_CEILING_DIRECTORIES: '/repo/root',
    });
  });

  test('supports omitting ceilingDir and applying overrides on top of stripped env', () => {
    const source: Record<string, string | undefined> = {
      PATH: '/usr/bin',
      GIT_CEILING_DIRECTORIES: '/ambient/ceiling',
      ANTIGRAVITY: '1',
      CLAUDECODE: '1',
    };

    const withoutCeiling = hermeticEnv({
      source,
      overrides: { HOME: '/tmp/isolated', CLAUDECODE: '1' },
    });
    expect(withoutCeiling).toEqual({
      PATH: '/usr/bin',
      GIT_CEILING_DIRECTORIES: '/ambient/ceiling',
      HOME: '/tmp/isolated',
      CLAUDECODE: '1',
    });

    const withCeiling = hermeticEnv({
      source,
      ceilingDir: '/repo/root',
      overrides: { HOME: '/tmp/isolated' },
    });
    expect(withCeiling).toEqual({
      PATH: '/usr/bin',
      GIT_CEILING_DIRECTORIES: '/repo/root',
      HOME: '/tmp/isolated',
    });
  });
});
