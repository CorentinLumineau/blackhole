import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  BUNDLED_DOC_CONTRACT,
  defaultMercureContractPaths,
  DOC_CONTRACT_RELATIVE_PATH,
  DOC_CONTRACT_SUPPORTED_SCHEMA_VERSION,
  hashDocContract,
  isArchivedDocPath,
  MERCURE_CONTRACT_RELATIVE_PATH,
  resolveDocContract,
} from './doc-contract.ts';
import { withTempDir } from './test-fixtures.ts';


const writeJson = (abs: string, value: unknown): string => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof value === 'string' ? value : JSON.stringify(value));
  return abs;
};
const consumerFile = (repo: string): string => path.join(repo, DOC_CONTRACT_RELATIVE_PATH);
const valid = (over: Record<string, unknown> = {}) => ({ schema_version: 1, owner: 'x', ...over });

describe('resolveDocContract resolution order', () => {
  test('no files resolves to the bundled default with no fall-back reason', () => {
    withTempDir('doc-contract', (repo) => {
      const r = resolveDocContract(repo, { mercureContractPaths: [] });
      expect(r.source).toBe('bundled');
      expect(r.path).toBeNull();
      expect(r.fellBackBecause).toBeNull();
      expect(r.contract).toEqual(BUNDLED_DOC_CONTRACT);
      expect(r.contract.lifecycle.required_keys).toEqual(['type', 'status', 'review_trigger', 'created', 'last_updated']);
    });
  });

  test('a mercure candidate wins over the bundled default', () => {
    withTempDir('doc-contract', (repo) => {
      const m = writeJson(path.join(repo, 'mercure', 'doc-contract.json'), valid({ archive: { segment: '_merc', legacy_prefixes: [] } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [m] });
      expect(r.source).toBe('mercure');
      expect(r.path).toBe(m);
      expect(r.contract.archive.segment).toBe('_merc');
    });
  });

  test('the consumer file wins over mercure', () => {
    withTempDir('doc-contract', (repo) => {
      const m = writeJson(path.join(repo, 'mercure', 'doc-contract.json'), valid({ archive: { segment: '_merc', legacy_prefixes: [] } }));
      writeJson(consumerFile(repo), valid({ archive: { segment: '_old', legacy_prefixes: [] } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [m] });
      expect(r.source).toBe('consumer');
      expect(r.contract.archive.segment).toBe('_old');
    });
  });

  test('sections a file omits take the bundled value', () => {
    withTempDir('doc-contract', (repo) => {
      writeJson(consumerFile(repo), valid({ lifecycle: { required_keys: ['type', 'summary'] } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [] });
      expect(r.contract.lifecycle.required_keys).toEqual(['type', 'summary']);
      expect(r.contract.archive).toEqual(BUNDLED_DOC_CONTRACT.archive);
      expect(r.contract.index).toEqual(BUNDLED_DOC_CONTRACT.index);
    });
  });

  test('unknown keys are ignored and not carried into the contract', () => {
    withTempDir('doc-contract', (repo) => {
      writeJson(consumerFile(repo), valid({ future_field: { a: 1 }, archive: { segment: '_old', legacy_prefixes: [], extra: true } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [] });
      expect(r.source).toBe('consumer');
      expect(r.fellBackBecause).toBeNull();
      expect(r.contract).not.toHaveProperty('future_field');
      expect(r.contract.archive).toEqual({ segment: '_old', legacy_prefixes: [] });
    });
  });
});

describe('resolveDocContract falls back with a reason', () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ['invalid JSON', '{not json', /not valid JSON/],
    ['non-integer schema_version', valid({ schema_version: 1.5 }), /schema_version/],
    ['string schema_version', valid({ schema_version: '1' }), /schema_version/],
    ['higher major schema_version', valid({ schema_version: DOC_CONTRACT_SUPPORTED_SCHEMA_VERSION + 1 }), /schema_version/],
    ['absolute legacy prefix', valid({ archive: { segment: '_a', legacy_prefixes: ['/etc/'] } }), /legacy_prefixes/],
    ['dot-dot legacy prefix', valid({ archive: { segment: '_a', legacy_prefixes: ['../x/'] } }), /legacy_prefixes/],
    ['dot-dot archive segment', valid({ archive: { segment: '..', legacy_prefixes: [] } }), /archive\.segment/],
    ['dot archive segment', valid({ archive: { segment: '.', legacy_prefixes: [] } }), /archive\.segment/],
    ['wrong-typed required_keys', valid({ lifecycle: { required_keys: 'type' } }), /required_keys/],
    ['non-object top level', [1, 2], /object/],
  ];
  test.each(cases)('%s', (_name, content, reason) => {
    withTempDir('doc-contract', (repo) => {
      writeJson(consumerFile(repo), content);
      const r = resolveDocContract(repo, { mercureContractPaths: [] });
      expect(r.source).toBe('bundled');
      expect(r.contract).toEqual(BUNDLED_DOC_CONTRACT);
      expect(r.fellBackBecause).toMatch(reason);
    });
  });

  test('an invalid consumer file falls through to a valid mercure candidate', () => {
    withTempDir('doc-contract', (repo) => {
      writeJson(consumerFile(repo), '{bad');
      const m = writeJson(path.join(repo, 'm.json'), valid({ archive: { segment: '_merc', legacy_prefixes: [] } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [m] });
      expect(r.source).toBe('mercure');
      expect(r.fellBackBecause).toMatch(/consumer/);
    });
  });

  test('a missing mercure candidate path is skipped without a reason', () => {
    withTempDir('doc-contract', (repo) => {
      const r = resolveDocContract(repo, { mercureContractPaths: [path.join(repo, 'absent.json')] });
      expect(r.source).toBe('bundled');
      expect(r.fellBackBecause).toBeNull();
    });
  });
});

describe('isArchivedDocPath', () => {
  test('default rule: any-depth _archive segment and the legacy prefix', () => {
    expect(isArchivedDocPath('reference/_archive/x.md')).toBe(true);
    expect(isArchivedDocPath('milestones/_archived/x.md')).toBe(true);
    expect(isArchivedDocPath('reference/x.md')).toBe(false);
    expect(isArchivedDocPath('audits/not_archive/x.md')).toBe(false);
  });

  test('a custom segment is honoured and the default segment no longer matches', () => {
    const rule = { segment: '_old', legacy_prefixes: [] };
    expect(isArchivedDocPath('a/_old/x.md', rule)).toBe(true);
    expect(isArchivedDocPath('a/_archive/x.md', rule)).toBe(false);
  });
});

describe('decision_record section', () => {
  const D1_FIELDS = ['id', 'kind', 'at', 'actor', 'repo', 'refs', 'text', 'reason', 'outcome', 'pareto', 'source'];

  test('the bundled section carries the five kinds, all eleven D1 fields and the per-kind outcomes', () => {
    const section = BUNDLED_DOC_CONTRACT.decision_record;
    expect(section.kinds).toEqual(['owner', 'parked', 'pareto', 'route', 'impl']);
    expect(section.fields.map((f) => f.name)).toEqual(D1_FIELDS);
    expect(section.fields.every((f) => f.required)).toBe(true);
    expect(section.outcomes.pareto).toEqual(['filed', 'deferred', 'parked', 'not-worth']);
    expect(section.decision_log_columns).toEqual(['PR/Issue', 'Kind', 'Touch Paths', 'Decision', 'Why']);
  });

  test('a mercure file with a different section resolves with it and hashes differently from the bundled contract', () => {
    withTempDir('doc-contract', (repo) => {
      const m = writeJson(path.join(repo, 'mercure', 'doc-contract.json'), valid({ decision_record: { kinds: ['owner', 'impl'], outcomes: { impl: ['other'] } } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [m] });
      expect(r.source).toBe('mercure');
      expect(r.contract.decision_record.kinds).toEqual(['owner', 'impl']);
      expect(r.contract.decision_record.fields).toEqual(BUNDLED_DOC_CONTRACT.decision_record.fields);
      expect(hashDocContract(r.contract)).not.toBe(hashDocContract(BUNDLED_DOC_CONTRACT));
    });
  });

  test.each([
    ['a non-object section', 'oops', 'decision_record must be an object'],
    ['an empty kinds list', { kinds: [] }, 'decision_record.kinds'],
    ['an outcomes entry for an unlisted kind', { outcomes: { nope: ['x'] } }, 'decision_record.outcomes'],
    ['a field without a boolean required flag', { fields: [{ name: 'id', type: 'string' }] }, 'decision_record.fields'],
  ])('%s falls through with a reason', (_label, section, reason) => {
    withTempDir('doc-contract', (repo) => {
      const m = writeJson(path.join(repo, 'mercure', 'doc-contract.json'), valid({ decision_record: section }));
      const r = resolveDocContract(repo, { mercureContractPaths: [m] });
      expect(r.source).toBe('bundled');
      expect(r.fellBackBecause).toContain(reason);
      expect(r.contract).toEqual(BUNDLED_DOC_CONTRACT);
    });
  });

  test('a mercure file with no decision_record resolves with the bundled section', () => {
    withTempDir('doc-contract', (repo) => {
      const m = writeJson(path.join(repo, 'mercure', 'doc-contract.json'), valid({ lifecycle: { required_keys: ['type'] } }));
      const r = resolveDocContract(repo, { mercureContractPaths: [m] });
      expect(r.source).toBe('mercure');
      expect(r.contract.decision_record).toEqual(BUNDLED_DOC_CONTRACT.decision_record);
    });
  });
});

describe('defaultMercureContractPaths', () => {
  test('every candidate ends with the path mercure publishes, not the consumer path', () => {
    withTempDir('doc-contract', (cfg) => {
      writeJson(path.join(cfg, 'plugins', 'installed_plugins.json'), { plugins: { 'mercure@mercure': [{ installPath: '/opt/m' }] } });
      const [found] = defaultMercureContractPaths({ CLAUDE_CONFIG_DIR: cfg });
      expect(found).toBe(path.join('/opt/m', 'schemas', 'doc-contract.json'));
      expect(found.endsWith(DOC_CONTRACT_RELATIVE_PATH)).toBe(false);
    });
  });

  test('reads CLAUDE_CONFIG_DIR: installed row first, then cached versions newest first', () => {
    withTempDir('doc-contract', (cfg) => {
      const plugins = path.join(cfg, 'plugins');
      writeJson(path.join(plugins, 'installed_plugins.json'), {
        plugins: { 'mercure@mercure-beta': [{ installPath: '/opt/mercure-installed' }] },
      });
      for (const v of ['9.2.0', '9.18.0', 'not-a-version']) fs.mkdirSync(path.join(plugins, 'cache', 'mercure', 'mercure', v), { recursive: true });
      const found = defaultMercureContractPaths({ CLAUDE_CONFIG_DIR: cfg });
      expect(found[0]).toBe(path.join('/opt/mercure-installed', MERCURE_CONTRACT_RELATIVE_PATH));
      expect(found.slice(1)).toEqual([
        path.join(plugins, 'cache', 'mercure', 'mercure', '9.18.0', MERCURE_CONTRACT_RELATIVE_PATH),
        path.join(plugins, 'cache', 'mercure', 'mercure', '9.2.0', MERCURE_CONTRACT_RELATIVE_PATH),
      ]);
    });
  });

  test('an empty config dir finds nothing', () => {
    withTempDir('doc-contract', (cfg) => {
      expect(defaultMercureContractPaths({ CLAUDE_CONFIG_DIR: cfg })).toEqual([]);
    });
  });
});

describe('hashDocContract', () => {
  test('is a 64-char hex digest, equal for equal content', () => {
    const hash = hashDocContract(BUNDLED_DOC_CONTRACT);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDocContract(structuredClone(BUNDLED_DOC_CONTRACT))).toBe(hash);
  });

  test('is stable under key order at every depth', () => {
    const reordered = {
      index: { adr_columns: BUNDLED_DOC_CONTRACT.index.adr_columns, root_columns: BUNDLED_DOC_CONTRACT.index.root_columns },
      archive: { legacy_prefixes: BUNDLED_DOC_CONTRACT.archive.legacy_prefixes, segment: BUNDLED_DOC_CONTRACT.archive.segment },
      lifecycle: BUNDLED_DOC_CONTRACT.lifecycle,
      decision_record: BUNDLED_DOC_CONTRACT.decision_record,
      owner: BUNDLED_DOC_CONTRACT.owner,
      schema_version: BUNDLED_DOC_CONTRACT.schema_version,
    };
    expect(hashDocContract(reordered)).toBe(hashDocContract(BUNDLED_DOC_CONTRACT));
  });

  test('differs when lifecycle.required_keys differs', () => {
    const changed = { ...BUNDLED_DOC_CONTRACT, lifecycle: { required_keys: [...BUNDLED_DOC_CONTRACT.lifecycle.required_keys, 'extra'] } };
    expect(hashDocContract(changed)).not.toBe(hashDocContract(BUNDLED_DOC_CONTRACT));
  });
});
