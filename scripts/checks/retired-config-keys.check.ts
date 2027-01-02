import * as fs from 'fs';
import * as path from 'path';
import { read, root, type CheckResult } from './check-utils.ts';
import { escapeRegExp } from '../lib/check-common.ts';
import { parseConfigTemplateKeys } from './config-registration.check.ts';
import { readJsonFile } from '../lib/fs.ts';
import { parseRegistryExtras, type RetiredRegistry } from '../lib/retired-config-registry.ts';

// V-CONFIG-04 — committed retired-config-keys.json (no git): listed keys have no unallowlisted consumers; dotted reads under a registered parent must be in the table or the list.

const CONSUMER_ROOTS = ['src', 'scripts', 'rules', 'agents'];
const CONSUMER_EXTS = new Set(['.ts', '.md', '.mdc']);
const SKIP_DIR = new Set(['node_modules', 'plugins']);
const SKIP_FILE = new Set(['config-template.md', 'retired-config-keys.check.ts', 'retired-config-keys.json']);
const ACCESSOR_SUFFIX = new Set(['length', 'includes', 'split', 'trim', 'every', 'map', 'filter', 'some', 'join', 'push', 'slice', 'keys', 'values', 'entries', 'at', 'get', 'has', 'forEach', 'toString']);
const FILE_EXT = new Set(['ts', 'tsx', 'js', 'md', 'mdc', 'json', 'yml', 'yaml', 'lock', 'lockb', 'html', 'sh', 'py', 'gz', 'css', 'toml', 'txt', 'jsonl']);

export const RETIRED_KEYS_PATH = 'src/references/retired-config-keys.json';

export type RetiredAllow = { key: string; path: string; reason: string };
export type RetiredHit = { key: string; path: string; line: number };

export const allowedHit = (hit: RetiredHit, allowlist: RetiredAllow[] = []): boolean =>
  allowlist.some((a) => a.key === hit.key && hit.path.replace(/\\/g, '/') === a.path.replace(/\\/g, '/'));

export const isTestFile = (rel: string): boolean => /\.test\.ts$/.test(rel) || /\/[^/]+\.test\.ts$/.test(rel);

const keyPattern = (key: string): RegExp =>
  new RegExp(`(?<![a-zA-Z0-9_])${escapeRegExp(key)}(?![a-zA-Z0-9_])`);

export const findRetiredKeyConsumers = (
  removed: string[],
  files: { path: string; text: string }[],
  allowlist: RetiredAllow[] = [],
): RetiredHit[] => {
  const hits: RetiredHit[] = [];
  for (const key of removed) {
    const pattern = keyPattern(key);
    for (const file of files) {
      if (isTestFile(file.path)) continue;
      if (!file.text.includes(key)) continue;
      for (const [i, line] of file.text.split('\n').entries()) {
        if (!pattern.test(line)) continue;
        const hit = { key, path: file.path, line: i + 1 };
        if (!allowedHit(hit, allowlist)) hits.push(hit);
      }
    }
  }
  return hits;
};

const parseAllow = (raw: unknown): RetiredAllow[] | { error: string } => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return { error: `${RETIRED_KEYS_PATH} allowlist must be an array` };
  const out: RetiredAllow[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object' || typeof (row as RetiredAllow).key !== 'string' || typeof (row as RetiredAllow).path !== 'string' || typeof (row as RetiredAllow).reason !== 'string') {
      return { error: `${RETIRED_KEYS_PATH} allowlist entries need key, path, and reason strings` };
    }
    out.push({ key: (row as RetiredAllow).key, path: (row as RetiredAllow).path, reason: (row as RetiredAllow).reason });
  }
  return out;
};

export const parseRetiredKeysFile = (raw: unknown): ({ allowlist: RetiredAllow[] } & RetiredRegistry) | { error: string } => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !('keys' in raw) || !Array.isArray((raw as { keys: unknown }).keys)) {
    return { error: `${RETIRED_KEYS_PATH} must be a JSON object with a "keys" array of strings` };
  }
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const k of (raw as { keys: unknown[] }).keys) {
    if (typeof k !== 'string' || !k.trim()) return { error: `${RETIRED_KEYS_PATH} keys must be non-empty strings` };
    if (seen.has(k)) return { error: `${RETIRED_KEYS_PATH} has a duplicate key: ${k}` };
    seen.add(k);
    keys.push(k);
  }
  const allowlist = parseAllow((raw as { allowlist?: unknown }).allowlist);
  if ('error' in allowlist) return allowlist;
  const extras = parseRegistryExtras(raw, RETIRED_KEYS_PATH);
  return 'error' in extras ? extras : { keys, allowlist, ...extras };
};

const stripConfigPrefix = (raw: string, stripAccessors: boolean): string | null => {
  let k = raw;
  if (k.startsWith('config.json.')) k = k.slice('config.json.'.length);
  else if (k === 'config.json' || k === 'config.example' || k.startsWith('config.example.')) return null;
  else if (k.startsWith('config.')) k = k.slice('config.'.length);
  if (!k || k === 'json' || k === 'config') return null;
  const segs = k.split('.');
  if (segs.some((s) => FILE_EXT.has(s))) return null;
  const kept = stripAccessors ? segs.filter((s) => !ACCESSOR_SUFFIX.has(s)) : segs;
  return kept.length ? kept.join('.') : null;
};

export const extractConfigKeyReads = (text: string): string[] => {
  const found = new Set<string>();
  const add = (raw: string, stripAccessors: boolean) => {
    const k = stripConfigPrefix(raw, stripAccessors);
    if (k) found.add(k);
  };
  for (const m of text.matchAll(/\bconfig(?:\.[a-z][a-z0-9_]+)+/g)) add(m[0], true);
  for (const m of text.matchAll(/[`'"]([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]+)+)[`'"]/g)) add(m[1], false);
  return [...found];
};

const isCovered = (key: string, tableKeys: Set<string>, retiredKeys: string[]): boolean => {
  if (tableKeys.has(key) || retiredKeys.includes(key)) return true;
  for (const t of tableKeys) {
    if (t.startsWith(`${key}.`)) return true;
    if (!key.includes('.') && t.endsWith(`.${key}`)) return true;
  }
  for (const t of retiredKeys) {
    if (t.startsWith(`${key}.`) || key.startsWith(`${t}.`)) return true;
    if (!key.includes('.') && t.endsWith(`.${key}`)) return true;
  }
  return false;
};

/** Keys that must stay on the retired list unless they return to the field table. */
export const unaccountedRetiredKeys = (tableKeys: Set<string>, retiredKeys: string[], snapshot: string[]): string[] =>
  snapshot.filter((k) => !tableKeys.has(k) && !retiredKeys.includes(k));


export const findUnlistedConfigKeyReads = (
  tableKeys: Set<string>,
  retiredKeys: string[],
  files: { path: string; text: string }[],
): RetiredHit[] => {
  const parents = new Set<string>();
  for (const k of [...tableKeys, ...retiredKeys]) {
    const parts = k.split('.');
    for (let i = 1; i <= parts.length; i++) parents.add(parts.slice(0, i).join('.'));
  }
  const hits: RetiredHit[] = [];
  for (const file of files) {
    if (isTestFile(file.path)) continue;
    const keys = extractConfigKeyReads(file.text);
    if (!keys.length) continue;
    const lines = file.text.split('\n');
    for (const key of keys) {
      if (key.includes('.')) {
        if (!parents.has(key.split('.')[0] ?? key)) continue;
      } else if (!key.includes('_')) {
        continue;
      }
      if (isCovered(key, tableKeys, retiredKeys)) continue;
      for (const [i, line] of lines.entries()) {
        if (!line.includes(key) && !line.includes(`config.${key}`)) continue;
        hits.push({ key, path: file.path, line: i + 1 });
        break;
      }
    }
  }
  return hits;
};

export type RetiredCheckInput = {
  tableKeys: Set<string>;
  retiredKeys: string[];
  files: { path: string; text: string }[];
  allowlist?: RetiredAllow[];
};

const preview = (hits: RetiredHit[]): string => {
  const detail = hits.slice(0, 20).map((h) => `${h.key} at ${h.path}:${h.line}`).join('; ');
  return hits.length > 20 ? `${detail} (+${hits.length - 20} more)` : detail;
};

export const evaluateRetiredConfigKeys = (input: RetiredCheckInput): CheckResult => {
  const hits = findRetiredKeyConsumers(input.retiredKeys, input.files, input.allowlist ?? []);
  if (hits.length) {
    return { id: 'V-CONFIG-04', ok: false, detail: `keys removed from the config-template field table still have consumers (hardcode the constant or keep the table row): ${preview(hits)}` };
  }
  const unlisted = findUnlistedConfigKeyReads(input.tableKeys, input.retiredKeys, input.files);
  if (unlisted.length) {
    return { id: 'V-CONFIG-04', ok: false, detail: `keys read in code are in neither the config-template field table nor ${RETIRED_KEYS_PATH} (add the key to the list when removing it from the table): ${preview(unlisted)}` };
  }
  return { id: 'V-CONFIG-04', ok: true };
};

const listConsumerFiles = (): { path: string; text: string }[] => {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string, rel: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIR.has(ent.name)) continue;
        walk(path.join(dir, ent.name), path.join(rel, ent.name));
        continue;
      }
      if (SKIP_FILE.has(ent.name)) continue;
      if (!CONSUMER_EXTS.has(path.extname(ent.name))) continue;
      const relPath = path.join(rel, ent.name);
      out.push({ path: relPath.replace(/\\/g, '/'), text: fs.readFileSync(path.join(dir, ent.name), 'utf8') });
    }
  };
  for (const r of CONSUMER_ROOTS) walk(path.join(root, r), r);
  const skill = path.join(root, 'SKILL.md');
  if (fs.existsSync(skill)) out.push({ path: 'SKILL.md', text: fs.readFileSync(skill, 'utf8') });
  return out;
};

const checkRetiredConfigKeys = (): CheckResult => {
  const parsed = parseRetiredKeysFile(readJsonFile(path.join(root, RETIRED_KEYS_PATH), RETIRED_KEYS_PATH));
  if ('error' in parsed) return { id: 'V-CONFIG-04', ok: false, detail: parsed.error };
  return evaluateRetiredConfigKeys({
    tableKeys: parseConfigTemplateKeys(read('src/references/config-template.md')),
    retiredKeys: parsed.keys,
    files: listConsumerFiles(),
    allowlist: parsed.allowlist,
  });
};

export const runChecks = (): CheckResult[] => [checkRetiredConfigKeys()];
