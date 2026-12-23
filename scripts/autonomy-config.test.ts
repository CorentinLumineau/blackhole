import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectStatusReport } from './lib/campaign-status/collect.ts';

// Regression/structural tests locking in Milestone 1's autonomy contract (ADR-010) and its
// ADR-014 "default and only mode" flip: the config schema, confidence-gates kernel, and
// durable-artifact contract must keep carrying the exact field/dimension/route names other
// Milestone 2+ work will bind to.

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');

describe('fixtures/config.example.json — autonomy block', () => {
  const config = JSON.parse(read('fixtures/config.example.json'));

  test('parses as valid JSON', () => {
    expect(config).toBeTypeOf('object');
  });

  test('sets no key listed in retired-config-keys.json', () => {
    const retired = (JSON.parse(read('src/references/retired-config-keys.json')) as { keys: string[] }).keys;
    const at = (key: string) => key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), config);
    expect(retired.filter((key) => at(key) !== undefined)).toEqual([]);
  });

  test('autonomy block has no enabled master switch (ADR-014 — always active)', () => {
    expect(config.autonomy).toBeTypeOf('object');
    expect(config.autonomy.enabled).toBeUndefined();
  });
});

describe('config-template.md — autonomy sub-field documentation', () => {
  const template = read('src/references/config-template.md');

  test('documents the autonomy block', () => {
    expect(template).toContain('autonomy');
  });

  test('documents autonomy.design_autonomy as a field row', () => {
    expect(template).toMatch(/\| `autonomy\.design_autonomy` \| no \|/);
  });

  test.each(['confidence_threshold', 'design_dominance_delta', 'never_bypass'])('autonomy.%s is a retired key, not a field row', (field) => {
    expect(template).toContain(`\`autonomy.${field}\``);
    expect(template).not.toMatch(new RegExp(`\\| \`autonomy\\.${field}\` \\| no \\|`));
  });

  // Analyze routing is always on and brainstorm routing always off (ADR-010 D3): neither is a field row any more, both are listed as retired.
  test.each([
    ['analyze_routing', /\| `autonomy\.analyze_routing` \| A route that needs analysis always dispatches/],
    ['brainstorm_routing', /\| `autonomy\.brainstorm_routing` \| A route that needs brainstorming never dispatches/],
  ])('autonomy.%s is a retired key with a fixed behavior, not a field row', (field, retiredRow) => {
    expect(template).toMatch(retiredRow);
    expect(template).not.toMatch(new RegExp(`\\| \`autonomy\\.${field}\` \\| no \\|`));
  });

  // The routing keys have no script reader: a config that still carries them loads through the real config consumer.
  test('a config carrying the retired routing keys still loads and runs', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackhole-legacy-routing-'));
    try {
      fs.cpSync(path.join(root, 'fixtures/campaign-status/full'), dir, { recursive: true });
      const base = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));
      const legacy = {
        ...base,
        adaptive_routing: false,
        router_confidence_thresholds: { analysis: 1, plan_mode: 1, ui: 1 },
        autonomy: { ...base.autonomy, analyze_routing: false, brainstorm_routing: true },
      };
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(legacy));
      const { report } = await collectStatusReport(dir, true, '2026-11-13T09:30:00.000Z');
      expect(report).toBeTypeOf('object');
      expect(JSON.stringify(report)).not.toContain('analyze_routing');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('confidence-gates.md — dimension kernel and never-bypass contract', () => {
  test('reference file exists', () => {
    expect(fs.existsSync(path.join(root, 'src/references/confidence-gates.md'))).toBe(true);
  });

  const gates = read('src/references/confidence-gates.md');

  test.each([
    'Problem Understanding',
    'Context Completeness',
    'Technical Clarity',
    'Scope Definition',
    'Risk Awareness',
  ])('documents the %s dimension', (dimension) => {
    expect(gates).toContain(dimension);
  });

  test('states the fixed composite threshold', () => {
    expect(gates).toContain('fixed at `80`');
  });

  test.each(['destructive', 'credentials', 'epic-go-no-go'])(
    'documents the never_bypass value %s',
    (value) => {
      expect(gates).toContain(value);
    }
  );
});

describe('artifact-contract.md — route → artifact table', () => {
  test('reference file exists', () => {
    expect(fs.existsSync(path.join(root, 'src/references/artifact-contract.md'))).toBe(true);
  });

  const contract = read('src/references/artifact-contract.md');

  test.each(['analyze', 'brainstorm', 'design', 'investigate', 'plan', 'review'])(
    'documents the %s route',
    (routeName) => {
      expect(contract).toContain(routeName);
    }
  );

  const CANONICAL_DOC_FOLDERS = [
    'audits/',
    'brainstorms/',
    'decisions/',
    'investigations/',
    'plans/',
    'reviews/',
    'assessments/',
    'runbooks/',
    'architecture/',
    'reference/',
    'milestones/',
  ];

  test.each(CANONICAL_DOC_FOLDERS)('declares canonical folder %s', (folder) => {
    expect(contract).toContain(folder);
  });
});
