import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  checkConfigRegistration,
  collectEmptyObjectKeys,
  findUnregisteredConfigKeys,
  flattenConfigKeys,
  isConfigTracked,
  parseConfigTemplateKeys,
  runChecks,
} from './checks/config-registration.check.ts';
import { read } from './checks/check-utils.ts';
import { runGit, withTempDir } from './lib/test-fixtures.ts';
import { exitCodeFromVerifyResults, formatVerifyResultLine } from './verify.ts';

const TEMPLATE_SNIPPET = `
| Field | Required | Description |
|-------|----------|-------------|
| repo | yes | owner/name |
| docs_governance.enabled | no | kill switch |
`;

describe('parseConfigTemplateKeys', () => {
  test('extracts dot-path keys from the field table', () => {
    const keys = parseConfigTemplateKeys(TEMPLATE_SNIPPET);
    expect(keys.has('repo')).toBe(true);
    expect(keys.has('docs_governance.enabled')).toBe(true);
  });

  test('registers a parent row\'s named sub-keys via a (sub-keys: ...) marker', () => {
    const snippet = `
| Field | Required | Description |
|-------|----------|-------------|
| router_confidence_thresholds | no | Per-flag thresholds (sub-keys: split, design) |
`;
    const keys = parseConfigTemplateKeys(snippet);
    expect(keys.has('router_confidence_thresholds')).toBe(true);
    expect(keys.has('router_confidence_thresholds.split')).toBe(true);
    expect(keys.has('router_confidence_thresholds.design')).toBe(true);
  });
});

describe('flattenConfigKeys', () => {
  test('flattens nested objects with dot notation', () => {
    const flat = flattenConfigKeys({ repo: 'o/r', docs_governance: { enabled: true } });
    expect(flat).toContain('repo');
    expect(flat).toContain('docs_governance.enabled');
  });

  test('emits the key for empty plain objects instead of dropping them', () => {
    expect(flattenConfigKeys({ repo: 'o/r', stray_block: {} })).toEqual(['repo', 'stray_block']);
    expect(flattenConfigKeys({ parent: { empty_child: {} } })).toEqual(['parent.empty_child']);
  });
});

describe('findUnregisteredConfigKeys (V-CONFIG-02)', () => {
  test('flags keys absent from the template', () => {
    const templateKeys = parseConfigTemplateKeys(TEMPLATE_SNIPPET);
    const configKeys = flattenConfigKeys({ repo: 'o/r', stray_campaign_key: true });
    expect(findUnregisteredConfigKeys(configKeys, templateKeys)).toEqual(['stray_campaign_key']);
  });

  test('passes when every config key is registered', () => {
    const templateKeys = parseConfigTemplateKeys(TEMPLATE_SNIPPET);
    const configKeys = flattenConfigKeys({ repo: 'o/r' });
    expect(findUnregisteredConfigKeys(configKeys, templateKeys)).toEqual([]);
  });

  test('flags unregistered empty-object blocks instead of letting them bypass V-CONFIG-02', () => {
    const templateKeys = parseConfigTemplateKeys(TEMPLATE_SNIPPET);
    const configKeys = flattenConfigKeys({
      repo: 'o/r',
      stray_block: {},
      parent: { empty_child: {} },
    });
    expect(findUnregisteredConfigKeys(configKeys, templateKeys)).toEqual([
      'stray_block',
      'parent.empty_child',
    ]);
  });

  test('an empty block is registered when the template lists a key under it, a scalar there is not', () => {
    const templateKeys = parseConfigTemplateKeys(TEMPLATE_SNIPPET);
    const find = (config: Record<string, unknown>) =>
      findUnregisteredConfigKeys(flattenConfigKeys(config), templateKeys, [], collectEmptyObjectKeys(config));
    expect(find({ docs_governance: {} })).toEqual([]);
    expect(find({ docs_governance: true })).toEqual(['docs_governance']);
    expect(find({ stray_block: {}, parent: { empty_child: {} } })).toEqual(['stray_block', 'parent.empty_child']);
  });

  test('a sub-key not named in the parent row marker still fails', () => {
    const snippet = `
| Field | Required | Description |
|-------|----------|-------------|
| router_confidence_thresholds | no | Per-flag thresholds (sub-keys: split, design) |
`;
    const templateKeys = parseConfigTemplateKeys(snippet);
    const configKeys = flattenConfigKeys({
      router_confidence_thresholds: { split: 70, undocumented_leaf: 1 },
    });
    expect(findUnregisteredConfigKeys(configKeys, templateKeys)).toEqual([
      'router_confidence_thresholds.undocumented_leaf',
    ]);
  });
});

describe('fixture: unregistered key fails check', () => {
  const fixtureDir = path.join(import.meta.dirname, '..', 'fixtures', 'config-registration');
  const fixtureTemplate = path.join(fixtureDir, 'config-template-snippet.md');
  const fixtureConfig = path.join(fixtureDir, 'unregistered-config.json');

  test('fixture config contains a key not in the template snippet', () => {
    const templateKeys = parseConfigTemplateKeys(fs.readFileSync(fixtureTemplate, 'utf-8'));
    const configKeys = flattenConfigKeys(
      JSON.parse(fs.readFileSync(fixtureConfig, 'utf-8')) as Record<string, unknown>,
    );
    expect(findUnregisteredConfigKeys(configKeys, templateKeys)).toContain('campaign_only_key');
  });
});

describe('runChecks live tree', () => {
  test('passes when config.json is absent or fully registered', () => {
    const results = runChecks();
    const row = results.find((r) => r.id === 'V-CONFIG-02');
    expect(row?.ok).toBe(true);
  });

  test('a retired key, and a leaf under a retired parent, is never reported as unregistered', () => {
    const templateKeys = parseConfigTemplateKeys(TEMPLATE_SNIPPET);
    const configKeys = flattenConfigKeys({ auto_sync: true, router_confidence_thresholds: { split: 70 }, undocumented: 1 });
    expect(findUnregisteredConfigKeys(configKeys, templateKeys, ['auto_sync', 'router_confidence_thresholds'])).toEqual(['undocumented']);
  });

  test('live config-template.md parses to a non-empty key set', () => {
    const keys = parseConfigTemplateKeys(read('src/references/config-template.md'));
    expect(keys.size).toBeGreaterThan(10);
  });

  test('live template registers the catchup keys', () => {
    const templateKeys = parseConfigTemplateKeys(read('src/references/config-template.md'));
    const configKeys = flattenConfigKeys({
      catchup: { weekly_target_pct: 80, five_hour: { no_spawn_at: 75, stop_workers_at: 80 }, lane: null },
    });
    expect(configKeys).toHaveLength(4);
    expect(findUnregisteredConfigKeys(configKeys, templateKeys)).toEqual([]);
    expect(templateKeys.has('catchup')).toBe(true);
  });
});

describe('checkConfigRegistration tracked vs untracked local config (#3306)', () => {
  test('unregistered key in an untracked/gitignored local config emits advisory warning naming the key and exits 0', () => {
    withTempDir('config-reg-untracked-', (repoDir) => {
      runGit(repoDir, ['init', '-q']);
      fs.writeFileSync(path.join(repoDir, '.gitignore'), '.blackhole/*\n', 'utf-8');
      fs.mkdirSync(path.join(repoDir, '.blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, '.blackhole', 'config.json'),
        JSON.stringify({ repo: 'o/r', reason: 'local prose note' }),
        'utf-8',
      );

      expect(isConfigTracked(repoDir)).toBe(false);
      const result = checkConfigRegistration(repoDir);
      expect(result.id).toBe('V-CONFIG-02');
      expect(result.ok).toBe(true);
      expect(result.detail).toContain('reason');
      expect(formatVerifyResultLine(result)).toStartWith('  ⚠ V-CONFIG-02');
      expect(exitCodeFromVerifyResults([result])).toBe(0);
    });
  });

  test('unregistered key in a git-tracked config still fails verify', () => {
    withTempDir('config-reg-tracked-', (repoDir) => {
      runGit(repoDir, ['init', '-q']);
      fs.mkdirSync(path.join(repoDir, '.blackhole'), { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, '.blackhole', 'config.json'),
        JSON.stringify({ repo: 'o/r', stray_tracked_key: true }),
        'utf-8',
      );
      runGit(repoDir, ['add', '.blackhole/config.json']);

      expect(isConfigTracked(repoDir)).toBe(true);
      const result = checkConfigRegistration(repoDir);
      expect(result.id).toBe('V-CONFIG-02');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('stray_tracked_key');
      expect(formatVerifyResultLine(result)).toStartWith('  ✗ V-CONFIG-02');
      expect(exitCodeFromVerifyResults([result])).toBe(1);
    });
  });

  test('an empty block in a git-tracked config passes when the live template documents keys under it, and fails otherwise', () => {
    withTempDir('config-reg-empty-block-', (repoDir) => {
      runGit(repoDir, ['init', '-q']);
      const config = path.join(repoDir, '.blackhole', 'config.json');
      fs.mkdirSync(path.dirname(config), { recursive: true });
      fs.writeFileSync(config, JSON.stringify({ repo: 'o/r', merge_ready: {} }), 'utf-8');
      runGit(repoDir, ['add', '.blackhole/config.json']);
      expect(checkConfigRegistration(repoDir)).toEqual({ id: 'V-CONFIG-02', ok: true });

      fs.writeFileSync(config, JSON.stringify({ repo: 'o/r', stray_block: {} }), 'utf-8');
      const result = checkConfigRegistration(repoDir);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('stray_block');
    });
  });

  test('a git failure is an error, never an advisory pass', () => {
    withTempDir('config-reg-git-failure-', (repoDir) => {
      runGit(repoDir, ['init', '-q']);
      fs.mkdirSync(path.join(repoDir, '.blackhole'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, '.blackhole', 'config.json'), JSON.stringify({ stray_tracked_key: true }), 'utf-8');
      runGit(repoDir, ['add', '.blackhole/config.json']);
      fs.writeFileSync(path.join(repoDir, '.git', 'index'), 'not an index', 'utf-8');

      expect(() => checkConfigRegistration(repoDir)).toThrow('git ls-files failed');
    });
  });
});
