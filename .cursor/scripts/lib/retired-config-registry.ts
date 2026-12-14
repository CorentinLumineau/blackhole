import * as fs from 'fs';
import * as path from 'path';
import { flattenConfigKeys } from '../checks/config-registration.check.ts';
import { isObject } from './worker-json/predicates.ts';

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

/** Dotted keys of every empty object in `obj`; a retired block emptied of its keys still matches. */
export function collectEmptyObjectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const dotted = prefix ? `${prefix}.${k}` : k;
    if (!isObject(v)) continue;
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
  isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : undefined;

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
    if (!isObject(map)) return { error: `${label} ${field} must be an object` };
    const bad = Object.entries(map).find(([k, v]) => !k.trim() || !valueOk(v));
    if (bad) return { error: `${label} ${field} entries must map a dotted key to ${shape}: ${bad[0]}` };
    out[field] = map;
  }
  return out as Extras;
}

/** Registry locations relative to the plugin root, one per build layout: source tree, claude / cursor / agent-plugins skill tree, flat install, codex skills tree (`scripts/lib/build/targets.ts`). */
const REGISTRY_CANDIDATES = [
  ['src', 'references'],
  ['skills', 'blackhole', 'references'],
  ['references'],
  ['blackhole', 'references'],
].map((dir) => [...dir, 'retired-config-keys.json']);

/**
 * The registry from the first candidate path under `pluginRoot` (default: two levels above this file,
 * which is the tree root in every build target). Throws when none exists or the registry lists no keys:
 * an empty registry would make the migration report "up to date" and `doctor` find nothing.
 */
export function loadRetiredRegistry(pluginRoot: string = path.resolve(import.meta.dirname, '..', '..')): RetiredRegistry {
  for (const candidate of REGISTRY_CANDIDATES) {
    const filePath = path.join(pluginRoot, ...candidate);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf-8').replace(/\s*<!--\s*GENERATED[\s\S]*?-->\s*$/u, '');
    const parsed = JSON.parse(raw) as { keys?: unknown; successors?: unknown; defaults?: unknown; added?: unknown };
    const keys = Array.isArray(parsed.keys) ? parsed.keys.filter((k): k is string => typeof k === 'string') : [];
    if (keys.length === 0) throw new Error(`${filePath} lists no keys`);
    return {
      keys,
      successors: stringMap(parsed.successors),
      defaults: isObject(parsed.defaults) ? parsed.defaults : undefined,
      added: isObject(parsed.added) ? parsed.added : undefined,
    };
  }
  throw new Error(`retired-config-keys.json not found under ${pluginRoot} (tried ${REGISTRY_CANDIDATES.map((c) => c.join('/')).join(', ')})`);
}

/** The retired key list of `loadRetiredRegistry`, for `doctor` D-CONFIG-03; throws as it does. */
export const loadRetiredConfigKeys = (pluginRoot?: string): string[] => loadRetiredRegistry(pluginRoot).keys;
