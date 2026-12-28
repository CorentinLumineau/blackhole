import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { read, root, type CheckResult } from './check-utils.ts';
import { readJsonFile } from '../lib/fs.ts';
import { gitFailureText, gitSpawnGuard } from '../lib/git-network.ts';
import { isObject } from '../lib/worker-json/predicates.ts';

// ADR-007 T5/R2' — config-registration.check.ts: matches verify.config-registration.test.ts.
//
// V-CONFIG-02: keys present in committed `.blackhole/config.json` must appear in
// `config-template.md`'s field table (dot-path notation for nested keys).
//
// Nested-block registration convention: a nested config block is registered
// either as one `Field` row per leaf (e.g. `docs_governance.enabled`) or as a single parent
// row whose Description cell ends with a `(sub-keys: a, b, c)` marker — each named leaf is
// then registered as `<parent>.<leaf>`. `decisions.owner_gate` uses the marker form;
// `docs_governance`/`kaizen`/`incident_mode`/`autonomy` keep the per-leaf-row form and are
// unaffected by this marker.

const stripCell = (cell: string): string => cell.replace(/^`+|`+$/g, '').trim();

const SUB_KEYS_MARKER = /\(sub-keys:\s*([^)]+)\)/;

export const parseConfigTemplateKeys = (content: string): Set<string> => {
  const keys = new Set<string>();
  let inTable = false;
  for (const line of content.split('\n')) {
    if (/^\| Field \| Required \| Description \|/.test(line)) {
      inTable = true;
      continue;
    }
    if (inTable && /^\|[-| ]+\|/.test(line)) continue;
    if (inTable && line.startsWith('|')) {
      const cols = line.split('|').map((c) => c.trim());
      const field = cols[1] ? stripCell(cols[1]) : '';
      if (field && field !== 'Field') {
        keys.add(field);
        const description = cols[3] ?? '';
        const marker = description.match(SUB_KEYS_MARKER);
        if (marker) {
          for (const subKey of marker[1].split(',')) {
            const cleaned = stripCell(subKey);
            if (cleaned) keys.add(`${field}.${cleaned}`);
          }
        }
      }
    } else if (inTable && line.trim() && !line.startsWith('|')) {
      break;
    }
  }
  return keys;
};

/** Dotted key of every leaf in `obj`; an empty object counts as a leaf. */
export const flattenConfigKeys = (obj: Record<string, unknown>, prefix = ''): string[] => {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const dotted = prefix ? `${prefix}.${k}` : k;
    if (isObject(v) && Object.keys(v).length > 0) {
      keys.push(...flattenConfigKeys(v, dotted));
    } else {
      keys.push(dotted);
    }
  }
  return keys;
};

/** Dotted key of every empty object in `obj`. */
export const collectEmptyObjectKeys = (obj: Record<string, unknown>, prefix = ''): string[] =>
  Object.entries(obj).flatMap(([k, v]) => {
    const dotted = prefix ? `${prefix}.${k}` : k;
    if (!isObject(v)) return [];
    return Object.keys(v).length === 0 ? [dotted] : collectEmptyObjectKeys(v, dotted);
  });

/**
 * A retired key (`retired-config-keys.json`) is tolerated in a legacy config: it is ignored, never reported as unregistered.
 * An empty block (`emptyBlocks`) has no leaf to look up, so it is registered when the template lists a key under it;
 * a scalar at that same key is still reported.
 */
export const findUnregisteredConfigKeys = (
  configKeys: string[],
  templateKeys: Set<string>,
  retiredKeys: readonly string[] = [],
  emptyBlocks: readonly string[] = [],
): string[] =>
  configKeys.filter(
    (k) =>
      !templateKeys.has(k) &&
      !retiredKeys.some((r) => k === r || k.startsWith(`${r}.`)) &&
      !(emptyBlocks.includes(k) && [...templateKeys].some((t) => t.startsWith(`${k}.`))),
  );

const CONFIG_REL_PATH = '.blackhole/config.json';

/** Whether git tracks the campaign config. Throws when git cannot tell, so a git failure never downgrades the check to a warning. */
export const isConfigTracked = (repoRoot: string): boolean => {
  const args = ['ls-files', '--error-unmatch', '--', CONFIG_REL_PATH];
  const res = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8', ...gitSpawnGuard(args) });
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`git ls-files failed in ${repoRoot}: ${gitFailureText(res)}`);
  }
  return res.status === 0;
};

export const checkConfigRegistration = (repoRoot: string = root): CheckResult => {
  const templateKeys = parseConfigTemplateKeys(read('src/references/config-template.md'));
  const configPath = path.join(repoRoot, CONFIG_REL_PATH);
  if (!fs.existsSync(configPath)) {
    return { id: 'V-CONFIG-02', ok: true };
  }
  const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
  const retired = (readJsonFile(path.join(root, 'src/references/retired-config-keys.json'), 'retired-config-keys.json') as { keys: string[] }).keys;
  const unregistered = findUnregisteredConfigKeys(flattenConfigKeys(config), templateKeys, retired, collectEmptyObjectKeys(config));
  if (unregistered.length) {
    if (!isConfigTracked(repoRoot)) {
      return {
        id: 'V-CONFIG-02',
        ok: true,
        detail: `keys in untracked local .blackhole/config.json absent from config-template.md: ${unregistered.join(', ')}`,
      };
    }
    return {
      id: 'V-CONFIG-02',
      ok: false,
      detail: `keys in .blackhole/config.json absent from config-template.md: ${unregistered.join(', ')}`,
    };
  }
  return { id: 'V-CONFIG-02', ok: true };
};

export const runChecks = (): CheckResult[] => [checkConfigRegistration()];
