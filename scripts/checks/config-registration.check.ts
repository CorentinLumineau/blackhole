import * as fs from 'fs';
import * as path from 'path';
import { read, root, type CheckResult } from './check-utils.ts';
import { readJsonFile } from '../lib/fs.ts';

// ADR-007 T5/R2' — config-registration.check.ts: matches verify.config-registration.test.ts.
//
// V-CONFIG-02: keys present in committed `.blackhole/config.json` must appear in
// `config-template.md`'s field table or the optional-without-field-row sections (dot-path notation).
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

const CATCHUP_HEADING = '## catchup';
const OPTIONAL_HEADING = '## Optional keys without a field row';

const addRegisteredKey = (keys: Set<string>, key: string): void => {
  keys.add(key);
  const parts = key.split('.');
  for (let i = 1; i < parts.length; i++) keys.add(parts.slice(0, i).join('.'));
};

const backtickIdentifiers = (text: string): string[] =>
  [...text.matchAll(/`([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*)`/g)].map((m) => m[1]);

/** Keys documented outside the field table: `## catchup` defaults and `## Optional keys without a field row`. */
export const parseOptionalConfigKeys = (content: string): Set<string> => {
  const keys = new Set<string>();
  const lines = content.split('\n');

  const catchupStart = lines.findIndex((l) => l.trimEnd() === CATCHUP_HEADING);
  if (catchupStart >= 0) {
    addRegisteredKey(keys, 'catchup');
    for (let i = catchupStart + 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('## ')) break;
      if (!line.startsWith('|') || /^\|[-| ]+\|/.test(line.trim()) || /^\|\s*Key\s*\|/.test(line)) continue;
      const cols = line.split('|').map((c) => c.trim());
      const key = cols[1] ? stripCell(cols[1]) : '';
      if (key && key !== 'Key') addRegisteredKey(keys, key);
    }
  }

  const optionalStart = lines.findIndex((l) => l.trimEnd() === OPTIONAL_HEADING);
  if (optionalStart >= 0) {
    let paragraph = '';
    const flush = (): void => {
      if (!paragraph) return;
      const blockMatch = paragraph.match(/^- `([^`]+)`/);
      if (!blockMatch) {
        paragraph = '';
        return;
      }
      const block = blockMatch[1];
      addRegisteredKey(keys, block);
      const keysIdx = paragraph.indexOf('Keys ');
      const scan = keysIdx >= 0 ? paragraph.slice(keysIdx) : paragraph;
      for (const token of backtickIdentifiers(scan)) {
        if (token === block || token.startsWith(`${block}.`)) addRegisteredKey(keys, token);
        else if (!token.includes('.')) addRegisteredKey(keys, `${block}.${token}`);
      }
      paragraph = '';
    };
    for (let i = optionalStart + 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('## ')) {
        flush();
        break;
      }
      if (line.startsWith('- `')) {
        flush();
        paragraph = line;
        continue;
      }
      if (paragraph && line.trim()) paragraph += ` ${line.trim()}`;
    }
    flush();
  }

  return keys;
};

export const registeredConfigKeys = (content: string): Set<string> => {
  const keys = parseConfigTemplateKeys(content);
  for (const k of parseOptionalConfigKeys(content)) keys.add(k);
  return keys;
};

export const flattenConfigKeys = (obj: Record<string, unknown>, prefix = ''): string[] => {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const dotted = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...flattenConfigKeys(v as Record<string, unknown>, dotted));
    } else {
      keys.push(dotted);
    }
  }
  return keys;
};

/** A retired key (`retired-config-keys.json`) is tolerated in a legacy config: it is ignored, never reported as unregistered. */
export const findUnregisteredConfigKeys = (configKeys: string[], templateKeys: Set<string>, retiredKeys: readonly string[] = []): string[] =>
  configKeys.filter((k) => !templateKeys.has(k) && !retiredKeys.some((r) => k === r || k.startsWith(`${r}.`)));

const configPath = path.join(root, '.blackhole', 'config.json');

const checkConfigRegistration = (): CheckResult => {
  const templateKeys = registeredConfigKeys(read('src/references/config-template.md'));
  if (!fs.existsSync(configPath)) {
    return { id: 'V-CONFIG-02', ok: true };
  }
  const config = readJsonFile(configPath, configPath) as Record<string, unknown>;
  const retired = (readJsonFile(path.join(root, 'src/references/retired-config-keys.json'), 'retired-config-keys.json') as { keys: string[] }).keys;
  const unregistered = findUnregisteredConfigKeys(flattenConfigKeys(config), templateKeys, retired);
  if (unregistered.length) {
    return {
      id: 'V-CONFIG-02',
      ok: false,
      detail: `keys in .blackhole/config.json absent from config-template.md: ${unregistered.join(', ')}`,
    };
  }
  return { id: 'V-CONFIG-02', ok: true };
};

export const runChecks = (): CheckResult[] => [checkConfigRegistration()];
