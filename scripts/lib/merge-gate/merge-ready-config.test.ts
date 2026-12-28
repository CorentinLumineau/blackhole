import { describe, expect, test } from 'bun:test';
import * as ciVerdictModule from './ci-verdict.ts';
import {
  IGNORED_CHECKS_KEY,
  IGNORED_PATHS_KEY,
  REQUIRED_CHECKS_KEY,
  TARGET_HEALTH_POLICY_KEY,
  TARGET_REQUIRED_CHECKS_KEY,
  cancelledClearsOnLaterSkipFromConfig,
  ignoredChecksFromConfig,
  ignoredPathsFromConfig,
  isIgnoredCheck,
  requiredChecksFromConfig,
  targetHealthPolicyFromConfig,
  targetRequiredChecksFromConfig,
} from './merge-ready-config.ts';

describe('merge-ready-config', () => {
  test('exports expected config key constants', () => {
    expect(REQUIRED_CHECKS_KEY).toBe('merge_ready.required_checks');
    expect(IGNORED_CHECKS_KEY).toBe('merge_ready.ignored_checks');
    expect(TARGET_HEALTH_POLICY_KEY).toBe('merge_ready.target_health_policy');
    expect(TARGET_REQUIRED_CHECKS_KEY).toBe('merge_ready.target_required_checks');
    expect(IGNORED_PATHS_KEY).toBe('merge_ready.ignored_paths');
  });

  test('isIgnoredCheck matches case-insensitive patterns and ignores nothing by default', () => {
    expect(isIgnoredCheck('Vercel – preview')).toBe(false);
    expect(isIgnoredCheck('Vercel – preview', [])).toBe(false);
    expect(isIgnoredCheck('Vercel – preview', ['^vercel'])).toBe(true);
    expect(isIgnoredCheck('ci / unit', ['^vercel', 'preview$'])).toBe(false);
    expect(isIgnoredCheck('deploy-preview', ['^vercel', 'preview$'])).toBe(true);
  });

  test('requiredChecksFromConfig returns [] when absent and validates string arrays', () => {
    expect(requiredChecksFromConfig({})).toEqual([]);
    expect(requiredChecksFromConfig({ merge_ready: null })).toEqual([]);
    expect(requiredChecksFromConfig({ merge_ready: {} })).toEqual([]);
    expect(requiredChecksFromConfig({ merge_ready: { required_checks: ['ci / test', 'pr-lint'] } })).toEqual(['ci / test', 'pr-lint']);
    expect(() => requiredChecksFromConfig({ merge_ready: { required_checks: 'pr-lint' } })).toThrow(
      'config merge_ready.required_checks must be an array of non-empty check names',
    );
    expect(() => requiredChecksFromConfig({ merge_ready: { required_checks: [''] } })).toThrow(
      'config merge_ready.required_checks must be an array of non-empty check names',
    );
    expect(() => requiredChecksFromConfig({ merge_ready: { required_checks: [123] } })).toThrow(
      'config merge_ready.required_checks must be an array of non-empty check names',
    );
  });

  test('targetRequiredChecksFromConfig falls back to required_checks and rejects bad types', () => {
    expect(targetRequiredChecksFromConfig({})).toEqual({ names: [], targetOnly: false });
    for (const own of [{}, { target_required_checks: [] }]) {
      expect(targetRequiredChecksFromConfig({ merge_ready: { required_checks: ['unit'], ...own } })).toEqual({ names: ['unit'], targetOnly: false });
    }
    const both = { merge_ready: { required_checks: ['unit'], target_required_checks: ['verify main'] } };
    expect(targetRequiredChecksFromConfig(both)).toEqual({ names: ['verify main'], targetOnly: true });
    expect(requiredChecksFromConfig(both)).toEqual(['unit']);
    for (const bad of ['verify main', [''], [1], null]) {
      expect(() => targetRequiredChecksFromConfig({ merge_ready: { target_required_checks: bad } })).toThrow(
        'config merge_ready.target_required_checks must be an array of non-empty check names',
      );
    }
  });

  test('cancelledClearsOnLaterSkipFromConfig drops the names the target branch requires', () => {
    expect(
      cancelledClearsOnLaterSkipFromConfig({
        merge_ready: { required_checks: ['unit'], target_required_checks: ['verify main'], cancelled_clears_on_later_skip: ['unit', 'verify main', 'trust'] },
      }),
    ).toEqual(['trust']);
  });

  test('cancelledClearsOnLaterSkipFromConfig is empty by default, drops required names and rejects bad types', () => {
    expect(cancelledClearsOnLaterSkipFromConfig({})).toEqual([]);
    expect(
      cancelledClearsOnLaterSkipFromConfig({ merge_ready: { required_checks: ['verify'], cancelled_clears_on_later_skip: ['verify', 'trust'] } }),
    ).toEqual(['trust']);
    for (const bad of ['trust', [''], [1]]) {
      expect(() => cancelledClearsOnLaterSkipFromConfig({ merge_ready: { cancelled_clears_on_later_skip: bad } })).toThrow(
        'config merge_ready.cancelled_clears_on_later_skip must be an array of non-empty check names',
      );
    }
  });

  test('ignoredChecksFromConfig returns [] when absent and validates regex arrays', () => {
    expect(ignoredChecksFromConfig({})).toEqual([]);
    expect(ignoredChecksFromConfig({ merge_ready: null })).toEqual([]);
    expect(ignoredChecksFromConfig({ merge_ready: {} })).toEqual([]);
    expect(ignoredChecksFromConfig({ merge_ready: { ignored_checks: ['^Vercel', 'netlify'] } })).toEqual(['^Vercel', 'netlify']);
    expect(() => ignoredChecksFromConfig({ merge_ready: { ignored_checks: '^Vercel' } })).toThrow(
      'config merge_ready.ignored_checks must be an array of non-empty regular expressions',
    );
    expect(() => ignoredChecksFromConfig({ merge_ready: { ignored_checks: [''] } })).toThrow(
      'config merge_ready.ignored_checks must be an array of non-empty regular expressions',
    );
    expect(() => ignoredChecksFromConfig({ merge_ready: { ignored_checks: [null] } })).toThrow(
      'config merge_ready.ignored_checks must be an array of non-empty regular expressions',
    );
    expect(() => ignoredChecksFromConfig({ merge_ready: { ignored_checks: ['[unclosed'] } })).toThrow(
      'config merge_ready.ignored_checks: invalid regular expression "[unclosed"',
    );
  });

  test('targetHealthPolicyFromConfig defaults to strict and rejects unsupported values', () => {
    expect(targetHealthPolicyFromConfig({})).toBe('strict');
    expect(targetHealthPolicyFromConfig({ merge_ready: null })).toBe('strict');
    expect(targetHealthPolicyFromConfig({ merge_ready: {} })).toBe('strict');
    expect(targetHealthPolicyFromConfig({ merge_ready: { target_health_policy: 'strict' } })).toBe('strict');
    expect(targetHealthPolicyFromConfig({ merge_ready: { target_health_policy: 'red_only' } })).toBe('red_only');
    expect(() => targetHealthPolicyFromConfig({ merge_ready: { target_health_policy: 'lenient' } })).toThrow(
      'config merge_ready.target_health_policy must be "strict" or "red_only"',
    );
    expect(() => targetHealthPolicyFromConfig({ merge_ready: { target_health_policy: null } })).toThrow(
      'config merge_ready.target_health_policy must be "strict" or "red_only"',
    );
  });

  test('ignoredPathsFromConfig defaults to [], trims valid globs, and fails closed on bad input', () => {
    expect(ignoredPathsFromConfig({})).toEqual([]);
    expect(ignoredPathsFromConfig({ merge_ready: null })).toEqual([]);
    expect(ignoredPathsFromConfig({ merge_ready: { ignored_paths: [' docs/** ', 'memory/*.md'] } })).toEqual(['docs/**', 'memory/*.md']);
    expect(() => ignoredPathsFromConfig({ merge_ready: { ignored_paths: 'docs/**' } })).toThrow(
      'config merge_ready.ignored_paths must be an array of non-empty path globs',
    );
    expect(() => ignoredPathsFromConfig({ merge_ready: { ignored_paths: ['   '] } })).toThrow(
      'config merge_ready.ignored_paths must be an array of non-empty path globs',
    );
    expect(() => ignoredPathsFromConfig({ merge_ready: { ignored_paths: [42] } })).toThrow(
      'config merge_ready.ignored_paths must be an array of non-empty path globs',
    );
  });

  test('re-export parity with ci-verdict.ts', () => {
    expect(ciVerdictModule.REQUIRED_CHECKS_KEY).toBe(REQUIRED_CHECKS_KEY);
    expect(ciVerdictModule.IGNORED_CHECKS_KEY).toBe(IGNORED_CHECKS_KEY);
    expect(ciVerdictModule.TARGET_HEALTH_POLICY_KEY).toBe(TARGET_HEALTH_POLICY_KEY);
    expect(ciVerdictModule.IGNORED_PATHS_KEY).toBe(IGNORED_PATHS_KEY);
    expect(ciVerdictModule.TARGET_REQUIRED_CHECKS_KEY).toBe(TARGET_REQUIRED_CHECKS_KEY);
    expect(ciVerdictModule.targetRequiredChecksFromConfig).toBe(targetRequiredChecksFromConfig);
    expect(ciVerdictModule.isIgnoredCheck).toBe(isIgnoredCheck);
    expect(ciVerdictModule.requiredChecksFromConfig).toBe(requiredChecksFromConfig);
    expect(ciVerdictModule.ignoredChecksFromConfig).toBe(ignoredChecksFromConfig);
    expect(ciVerdictModule.targetHealthPolicyFromConfig).toBe(targetHealthPolicyFromConfig);
    expect(ciVerdictModule.ignoredPathsFromConfig).toBe(ignoredPathsFromConfig);
  });
});
