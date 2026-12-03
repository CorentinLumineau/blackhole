import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  ADAPTIVE_ROUTING,
  ANALYZE_ROUTING,
  BACKLOG_HYGIENE,
  BRAINSTORM_ROUTING,
  DOCS_COMPANION_FILES,
  DOCS_IMPACT_ROUTING,
  DOCS_SEVERITY_OVERRIDES,
  DOCS_WRITE_GOVERNANCE,
  FORGE_AUTO_SYNC,
  PARETO_MAX_AGE_DAYS,
  ROUTER_CONFIDENCE_THRESHOLD,
  WORKER_EFFORT_POLICY,
  WORKER_MODEL_POLICY,
} from './config-defaults.ts';
import { parseConfigTemplateKeys } from '../checks/config-registration.check.ts';
import { LAUNCH_ROW_CLAIMS } from './campaign-status/launch-config-rows.ts';
import { parseRetiredKeysFile, RETIRED_KEYS_PATH } from '../checks/retired-config-keys.check.ts';

const root = path.resolve(import.meta.dirname, '../..');

// The retired keys each constant replaces, spelled once here so the config surface can be asserted against them.
const HARDCODED_KEYS = [
  'auto_sync',
  'adaptive_routing',
  'router_confidence_thresholds',
  'router_confidence_thresholds.split',
  'router_confidence_thresholds.design',
  'router_confidence_thresholds.plan_mode',
  'router_confidence_thresholds.security',
  'router_confidence_thresholds.docs',
  'router_confidence_thresholds.brainstorm',
  'router_confidence_thresholds.analysis',
  'router_confidence_thresholds.ui',
  'backlog_hygiene',
  'backlog_hygiene.enabled',
  'backlog_hygiene.close_mode',
  'pareto_max_age_days',
  'worker_model_policy',
  'worker_effort_policy',
  'autonomy.analyze_routing',
  'autonomy.brainstorm_routing',
  'docs_governance.companion_files',
  'docs_governance.docs_impact_routing',
  'docs_governance.write_governance',
  'docs_governance.severity_overrides',
];

// Kept as config rows: no single constant is behaviour-identical for every consumer.
const KEPT_KEYS = ['docs_governance.enabled', 'usage_budget.enabled'];

describe('config defaults: each hardcoded value equals the default it replaced', () => {
  test('sync, routing and thresholds', () => {
    expect(FORGE_AUTO_SYNC).toBe(true);
    expect(ADAPTIVE_ROUTING).toBe(true);
    expect(ROUTER_CONFIDENCE_THRESHOLD).toBe(70);
  });

  test('backlog hygiene is on and closes automatically', () => {
    expect(BACKLOG_HYGIENE).toEqual({ enabled: true, closeMode: 'auto' });
  });

  test('pareto staleness is seven days', () => {
    expect(PARETO_MAX_AGE_DAYS).toBe(7);
  });

  test('worker policies are cost-optimized', () => {
    expect(WORKER_MODEL_POLICY).toBe('cost-optimized');
    expect(WORKER_EFFORT_POLICY).toBe('cost-optimized');
  });

  test('analyze routing is on and brainstorm routing is off (ADR-010 D3)', () => {
    expect(ANALYZE_ROUTING).toBe(true);
    expect(BRAINSTORM_ROUTING).toBe(false);
  });

  test('docs-governance sub-flags are on and carry no overrides', () => {
    expect(DOCS_COMPANION_FILES).toBe(true);
    expect(DOCS_IMPACT_ROUTING).toBe(true);
    expect(DOCS_WRITE_GOVERNANCE).toBe(true);
    expect(DOCS_SEVERITY_OVERRIDES).toEqual({});
    expect(Object.isFrozen(DOCS_SEVERITY_OVERRIDES)).toBe(true);
  });
});

describe('config surface: no hardcoded key is exposed any more', () => {
  const template = fs.readFileSync(path.join(root, 'src/references/config-template.md'), 'utf-8');
  const templateKeys = parseConfigTemplateKeys(template);

  test('no hardcoded key is a config-template field row', () => {
    expect(HARDCODED_KEYS.filter((k) => templateKeys.has(k))).toEqual([]);
  });

  test('the two kept switches are still field rows', () => {
    for (const k of KEPT_KEYS) expect(templateKeys.has(k)).toBe(true);
  });

  test('no launch-summary row claims a hardcoded key', () => {
    const claimed = new Set<string>();
    for (const claims of Object.values(LAUNCH_ROW_CLAIMS)) {
      for (const claim of claims) {
        if (typeof claim === 'string') claimed.add(claim);
        else for (const key of claim.keys) claimed.add(`${claim.block}.${key}`);
      }
    }
    expect(HARDCODED_KEYS.filter((k) => claimed.has(k))).toEqual([]);
  });

  test('every hardcoded key is on the retired list, so a legacy config naming it stays tolerated', () => {
    const parsed = parseRetiredKeysFile(JSON.parse(fs.readFileSync(path.join(root, RETIRED_KEYS_PATH), 'utf-8')));
    if ('error' in parsed) throw new Error(parsed.error);
    expect(HARDCODED_KEYS.filter((k) => !parsed.keys.includes(k))).toEqual([]);
  });
});
