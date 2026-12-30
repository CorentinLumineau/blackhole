import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { parseRetiredKeysFile } from '../checks/retired-config-keys.check.ts';
import { migrateConfig, migrateConfigFile } from './config-migrate.ts';
import { loadRetiredRegistry, type RetiredRegistry } from './retired-config-registry.ts';

const BASE = { repo: 'owner/repo', target_branch: 'main', forge: 'github' };

const REGISTRY: RetiredRegistry = {
  keys: ['old_flag', 'legacy.note', 'legacy.mode', 'dead_block'],
  successors: { 'legacy.mode': 'modern.mode' },
  defaults: { old_flag: true },
  added: { 'wave_scheduling.pr_sizing': { mode: 'issue' } },
};

describe('migrateConfig', () => {
  test('removes a retired key that holds its registered default and reports it without a value', () => {
    const out = migrateConfig({ ...BASE, old_flag: true }, REGISTRY);
    expect(out.config).not.toHaveProperty('old_flag');
    expect(out.lines).toContain('config migrated: removed old_flag');
  });

  test('moves a retired owner value to its registered successor', () => {
    const out = migrateConfig({ ...BASE, legacy: { mode: 'fast' } }, REGISTRY);
    expect(out.config).toMatchObject({ modern: { mode: 'fast' } });
    expect(out.config).not.toHaveProperty('legacy');
    expect(out.lines).toContain('config migrated: moved legacy.mode -> modern.mode');
  });

  test('keeps an existing successor value and records the retired value in the report', () => {
    const out = migrateConfig({ ...BASE, legacy: { mode: 'fast' }, modern: { mode: 'slow' } }, REGISTRY);
    expect(out.config).toMatchObject({ modern: { mode: 'slow' } });
    expect(out.lines).toContain('config migrated: removed legacy.mode (was "fast"; kept modern.mode)');
  });

  test('records a non-default owner value before removing it', () => {
    const out = migrateConfig({ ...BASE, old_flag: false, legacy: { note: 'keep me' } }, REGISTRY);
    expect(out.lines).toContain('config migrated: removed old_flag (was false)');
    expect(out.lines).toContain('config migrated: removed legacy.note (was "keep me")');
    expect(out.config).not.toHaveProperty('legacy');
  });

  test('removes an empty retired object without recording a value', () => {
    const out = migrateConfig({ ...BASE, dead_block: {} }, { keys: REGISTRY.keys });
    expect(out.lines).toEqual(['config migrated: removed dead_block']);
  });

  test('adds a registered new default and reports it', () => {
    const out = migrateConfig({ ...BASE }, REGISTRY);
    expect(out.config).toMatchObject({ wave_scheduling: { pr_sizing: { mode: 'issue' } } });
    expect(out.lines).toContain('config migrated: added wave_scheduling.pr_sizing={"mode":"issue"}');
  });

  test('never overwrites an owner value for an added key', () => {
    const owned = { ...BASE, wave_scheduling: { pr_sizing: { mode: 'milestone' } } };
    const out = migrateConfig(owned, REGISTRY);
    expect(out.config).toEqual(owned);
    expect(out.lines).toEqual([]);
  });

  test('is idempotent: a migrated config migrates to itself with no lines', () => {
    const once = migrateConfig({ ...BASE, old_flag: false, legacy: { mode: 'fast' } }, REGISTRY);
    const twice = migrateConfig(once.config, REGISTRY);
    expect(twice.lines).toEqual([]);
    expect(twice.config).toEqual(once.config);
  });

  test('does not mutate its input', () => {
    const input = { ...BASE, old_flag: false };
    migrateConfig(input, REGISTRY);
    expect(input).toEqual({ ...BASE, old_flag: false });
  });

  test('never invents or touches merge_mode, repo, target_branch or forge', () => {
    const out = migrateConfig({ ...BASE, merge_mode: 'leave-open', old_flag: true }, { keys: ['old_flag'] });
    expect(out.config).toMatchObject({ ...BASE, merge_mode: 'leave-open' });
    const bare = migrateConfig({ ...BASE }, { keys: ['old_flag'] });
    expect(bare.config).not.toHaveProperty('merge_mode');
  });

  test('refuses a registry that would migrate a protected key', () => {
    expect(() => migrateConfig({ ...BASE }, { keys: ['merge_mode'] , added: { merge_mode: 'immediate' } })).toThrow(/merge_mode/);
    expect(() => migrateConfig({ ...BASE, forge: 'github' }, { keys: ['forge'] })).toThrow(/forge/);
  });
});

describe('migrateConfigFile', () => {
  const write = (dir: string, text: string): string => {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, text);
    return file;
  };
  const NOW = new Date('2026-12-14T08:09:10Z');

  test('writes the migrated config atomically and snapshots the original into archive/', () => {
    withTempDir('config-migrate-', (dir) => {
      const original = JSON.stringify({ ...BASE, old_flag: false }, null, 2) + '\n';
      const file = write(dir, original);
      const out = migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: NOW });
      expect(out.status).toBe('migrated');
      expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).not.toHaveProperty('old_flag');
      const snapshot = path.join(dir, 'archive', 'config-20261214-080910.json');
      expect(fs.readFileSync(snapshot, 'utf-8')).toBe(original);
      expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    });
  });

  test('second run reports up to date and leaves the file bytes unchanged', () => {
    withTempDir('config-migrate-', (dir) => {
      const file = write(dir, JSON.stringify({ ...BASE, old_flag: false }));
      migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: NOW });
      const before = fs.readFileSync(file, 'utf-8');
      const second = migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: new Date('2026-12-14T09:00:00Z') });
      expect(second).toMatchObject({ status: 'up-to-date', lines: [] });
      expect(fs.readFileSync(file, 'utf-8')).toBe(before);
      expect(fs.readdirSync(path.join(dir, 'archive'))).toHaveLength(1);
    });
  });

  test('refuses invalid JSON and writes nothing: no config change, no tmp, no snapshot', () => {
    withTempDir('config-migrate-', (dir) => {
      const file = write(dir, '{ not json');
      expect(() => migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: NOW })).toThrow(/invalid JSON/);
      expect(fs.readFileSync(file, 'utf-8')).toBe('{ not json');
      expect(fs.existsSync(`${file}.tmp`)).toBe(false);
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
    });
  });

  test('refuses a config that is not a JSON object with one line naming the file, writing nothing', () => {
    for (const text of ['null', '[]', '5', '"x"']) {
      withTempDir('config-migrate-', (dir) => {
        const file = write(dir, text);
        expect(() => migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: NOW })).toThrow(`${file}: not a JSON object`);
        expect(fs.readFileSync(file, 'utf-8')).toBe(text);
        expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
      });
    }
  });

  test('refuses a config missing a required key and writes nothing', () => {
    withTempDir('config-migrate-', (dir) => {
      const file = write(dir, JSON.stringify({ old_flag: true }));
      expect(() => migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: NOW })).toThrow(/repo/);
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
      expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ old_flag: true });
    });
  });

  test('dry run reports the changes and writes nothing', () => {
    withTempDir('config-migrate-', (dir) => {
      const original = JSON.stringify({ ...BASE, old_flag: false });
      const file = write(dir, original);
      const out = migrateConfigFile({ campaignDir: dir, registry: REGISTRY, now: NOW, dryRun: true });
      expect(out.status).toBe('migrated');
      expect(out.lines).toContain('config migrated: removed old_flag (was false)');
      expect(fs.readFileSync(file, 'utf-8')).toBe(original);
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
    });
  });
});

describe('the shipped registry', () => {
  const registry = loadRetiredRegistry();

  test('every defaults and successors key is a listed retired key, and no successor or added key is retired', () => {
    const listed = new Set(registry.keys);
    for (const key of Object.keys(registry.defaults ?? {})) expect(listed.has(key)).toBe(true);
    for (const [key, successor] of Object.entries(registry.successors ?? {})) {
      expect(listed.has(key)).toBe(true);
      expect(registry.keys.some((r) => successor === r || successor.startsWith(`${r}.`))).toBe(false);
    }
    for (const key of Object.keys(registry.added ?? {})) expect(registry.keys.some((r) => key === r || key.startsWith(`${r}.`))).toBe(false);
  });

  test('a legacy config carrying a retired key at its fixed value migrates clean and is then stable', () => {
    const first = migrateConfig({ ...BASE, auto_sync: true, backlog_hygiene: { enabled: true, close_mode: 'auto' }, kaizen: { enabled: true, loop_interval: 9 } }, registry);
    expect(first.lines).toContain('config migrated: removed auto_sync');
    expect(first.lines).toContain('config migrated: removed backlog_hygiene.enabled');
    expect(first.lines).toContain('config migrated: removed kaizen.loop_interval (was 9)');
    expect(first.config).toMatchObject({ kaizen: { enabled: true } });
    expect(first.config).not.toHaveProperty('backlog_hygiene');
    expect(migrateConfig(first.config, registry).lines).toEqual([]);
  });

  test('migrates retired agent_wait keys cleanly at defaults and records non-default owner values', () => {
    const atDefaults = migrateConfig({ ...BASE, agent_wait: { regression_pct: 25, window_days: 7 } }, registry);
    expect(atDefaults.lines).toContain('config migrated: removed agent_wait.regression_pct');
    expect(atDefaults.lines).toContain('config migrated: removed agent_wait.window_days');
    expect(atDefaults.config).not.toHaveProperty('agent_wait');
    expect(migrateConfig(atDefaults.config, registry).lines).toEqual([]);

    const custom = migrateConfig({ ...BASE, agent_wait: { regression_pct: 40, window_days: 14 } }, registry);
    expect(custom.lines).toContain('config migrated: removed agent_wait.regression_pct (was 40)');
    expect(custom.lines).toContain('config migrated: removed agent_wait.window_days (was 14)');
    expect(custom.config).not.toHaveProperty('agent_wait');
  });

  test('migrates retired scaling.mb_per_worker and autonomy.scope cleanly while keeping live sibling keys', () => {
    const atDefault = migrateConfig({ ...BASE, scaling: { floor: 2, cap: 12, mb_per_worker: 1000 }, autonomy: { mode: 'full', scope: 'all backlog' } }, registry);
    expect(atDefault.lines).toContain('config migrated: removed scaling.mb_per_worker');
    expect(atDefault.lines).toContain('config migrated: removed autonomy.scope (was "all backlog")');
    expect(atDefault.config).toMatchObject({ scaling: { floor: 2, cap: 12 }, autonomy: { mode: 'full' } });
    expect((atDefault.config.scaling as Record<string, unknown>)).not.toHaveProperty('mb_per_worker');
    expect((atDefault.config.autonomy as Record<string, unknown>)).not.toHaveProperty('scope');
    expect(migrateConfig(atDefault.config, registry).lines).toEqual([]);

    const custom = migrateConfig({ ...BASE, scaling: { mb_per_worker: 1500 }, autonomy: { scope: 'docs only' } }, registry);
    expect(custom.lines).toContain('config migrated: removed scaling.mb_per_worker (was 1500)');
    expect(custom.lines).toContain('config migrated: removed autonomy.scope (was "docs only")');
    expect(custom.config.scaling).toEqual({});
    expect(custom.config).not.toHaveProperty('autonomy');
    expect(migrateConfig(custom.config, registry).lines).toEqual([]);
  });

  test('migrates retired usage_budget.rates.* cleanly at defaults and records non-default owner values while keeping live usage_budget keys', () => {
    const atDefaults = migrateConfig(
      {
        ...BASE,
        usage_budget: {
          enabled: true,
          weekly: { target_at_reset: 95 },
          rates: {
            orchestrator_pct_per_hour: 6,
            worker_pct_per_hour: 7,
            orchestrator_weekly_pct_per_hour: 0.1,
            worker_weekly_pct_per_hour: 0.15,
          },
        },
      },
      registry,
    );
    expect(atDefaults.lines).toContain('config migrated: removed usage_budget.rates.orchestrator_pct_per_hour');
    expect(atDefaults.lines).toContain('config migrated: removed usage_budget.rates.worker_pct_per_hour');
    expect(atDefaults.lines).toContain('config migrated: removed usage_budget.rates.orchestrator_weekly_pct_per_hour');
    expect(atDefaults.lines).toContain('config migrated: removed usage_budget.rates.worker_weekly_pct_per_hour');
    expect(atDefaults.config).toMatchObject({ usage_budget: { enabled: true, weekly: { target_at_reset: 95 } } });
    expect(atDefaults.config.usage_budget as Record<string, unknown>).not.toHaveProperty('rates');
    expect(migrateConfig(atDefaults.config, registry).lines).toEqual([]);

    const custom = migrateConfig(
      {
        ...BASE,
        usage_budget: {
          rates: {
            orchestrator_pct_per_hour: 4,
            worker_pct_per_hour: 9,
            orchestrator_weekly_pct_per_hour: 0.2,
            worker_weekly_pct_per_hour: 0.3,
          },
        },
      },
      registry,
    );
    expect(custom.lines).toContain('config migrated: removed usage_budget.rates.orchestrator_pct_per_hour (was 4)');
    expect(custom.lines).toContain('config migrated: removed usage_budget.rates.worker_pct_per_hour (was 9)');
    expect(custom.lines).toContain('config migrated: removed usage_budget.rates.orchestrator_weekly_pct_per_hour (was 0.2)');
    expect(custom.lines).toContain('config migrated: removed usage_budget.rates.worker_weekly_pct_per_hour (was 0.3)');
    expect(custom.config).not.toHaveProperty('usage_budget');
    expect(migrateConfig(custom.config, registry).lines).toEqual([]);

    const emptyBlock = migrateConfig({ ...BASE, usage_budget: { enabled: true, rates: {} } }, registry);
    expect(emptyBlock.lines).toContain('config migrated: removed usage_budget.rates');
    expect(emptyBlock.config).toMatchObject({ usage_budget: { enabled: true } });
    expect(emptyBlock.config.usage_budget as Record<string, unknown>).not.toHaveProperty('rates');
    expect(migrateConfig(emptyBlock.config, registry).lines).toEqual([]);
  });
});

describe('parseRetiredKeysFile optional migration fields', () => {
  test('keeps successors, defaults and added when well formed', () => {
    const parsed = parseRetiredKeysFile({ keys: ['a'], successors: { a: 'b' }, defaults: { a: 1 }, added: { c: { d: 2 } } });
    expect(parsed).toEqual({ keys: ['a'], allowlist: [], successors: { a: 'b' }, defaults: { a: 1 }, added: { c: { d: 2 } } });
  });

  test('rejects a non-string successor and a non-object map', () => {
    expect(parseRetiredKeysFile({ keys: ['a'], successors: { a: 3 } })).toHaveProperty('error');
    expect(parseRetiredKeysFile({ keys: ['a'], defaults: ['x'] })).toHaveProperty('error');
    expect(parseRetiredKeysFile({ keys: ['a'], added: 'x' })).toHaveProperty('error');
  });
});
