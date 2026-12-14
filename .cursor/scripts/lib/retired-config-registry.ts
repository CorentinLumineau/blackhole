import * as fs from 'fs';
import * as path from 'path';
import { flattenConfigKeys } from '../checks/config-registration.check.ts';

/**
 * The retired-config-keys registry (`src/references/retired-config-keys.json`). `keys` is the list
 * `doctor` D-CONFIG-03 and the config migration both read; the optional maps carry what the
 * migration needs: the successor key a retired owner value moves to, the fixed value that makes a
 * retired value a no-op to drop, and the settings a migration adds when absent.
 */
export type RetiredRegistry = {
  keys: string[];
  successors?: Record<string, string>;
  defaults?: Record<string, unknown>;
  added?: Record<string, unknown>;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Dotted keys of every empty object in `obj`; a retired block emptied of its keys still matches. */
export function collectEmptyObjectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const dotted = prefix ? `${prefix}.${k}` : k;
    if (!isPlainObject(v)) continue;
    if (Object.keys(v).length === 0) keys.push(dotted);
    else keys.push(...collectEmptyObjectKeys(v, dotted));
  }
  return keys;
}

/** A key is retired when it is a listed key or lives under one. */
export const isRetiredKey = (key: string, retiredKeys: readonly string[]): boolean => retiredKeys.some((r) => key === r || key.startsWith(`${r}.`));

/** Every leaf (and empty-object) dotted key of `config` that is retired, in walk order, deduplicated. */
export function findRetiredConfigKeys(config: Record<string, unknown>, retiredKeys: readonly string[]): string[] {
  const all = [...flattenConfigKeys(config), ...collectEmptyObjectKeys(config)];
  return [...new Set(all.filter((k) => isRetiredKey(k, retiredKeys)))];
}

const stringMap = (v: unknown): Record<string, string> | undefined =>
  isPlainObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : undefined;

type Extras = Pick<RetiredRegistry, 'successors' | 'defaults' | 'added'>;

/** Validates the optional `successors`, `defaults` and `added` maps of a parsed registry file; absent maps stay absent. `label` prefixes the error. */
export function parseRegistryExtras(raw: object, label: string): Extras | { error: string } {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [field, valueOk, shape] of [
    ['successors', (v: unknown) => typeof v === 'string' && v.trim() !== '', 'a successor key string'],
    ['defaults', () => true, 'a value'],
    ['added', () => true, 'a value'],
  ] as const) {
    const map = (raw as Record<string, unknown>)[field];
    if (map === undefined) continue;
    if (!isPlainObject(map)) return { error: `${label} ${field} must be an object` };
    const bad = Object.entries(map).find(([k, v]) => !k.trim() || !valueOk(v));
    if (bad) return { error: `${label} ${field} entries must map a dotted key to ${shape}: ${bad[0]}` };
    out[field] = map;
  }
  return out as Extras;
}

/** The registry from the first candidate path that exists (source tree, built skill tree, flat install); empty when none does. */
export function loadRetiredRegistry(): RetiredRegistry {
  const pluginRoot = path.resolve(import.meta.dirname, '..', '..');
  const candidates = [
    path.join(pluginRoot, 'src', 'references', 'retired-config-keys.json'),
    path.join(pluginRoot, 'skills', 'blackhole', 'references', 'retired-config-keys.json'),
    path.join(pluginRoot, 'references', 'retired-config-keys.json'),
  ];
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf-8').replace(/\s*<!--\s*GENERATED[\s\S]*?-->\s*$/u, '');
    const parsed = JSON.parse(raw) as { keys?: unknown; successors?: unknown; defaults?: unknown; added?: unknown };
    if (!Array.isArray(parsed.keys)) continue;
    return {
      keys: parsed.keys.filter((k): k is string => typeof k === 'string'),
      successors: stringMap(parsed.successors),
      defaults: isPlainObject(parsed.defaults) ? parsed.defaults : undefined,
      added: isPlainObject(parsed.added) ? parsed.added : undefined,
    };
  }
  return { keys: [] };
}

export const loadRetiredConfigKeys = (): string[] => loadRetiredRegistry().keys;
