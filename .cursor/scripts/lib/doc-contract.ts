import * as crypto from 'crypto';
import * as path from 'path';
import { claudeConfigDir } from './rate-limit-cache.ts';
import { compareVersions, listCachedVersions, listDirOrEmpty, readFileOrNull, readInstalledPluginRows } from './plugin-drift.ts';
import bundledJson from './doc-contract.default.json';

/**
 * The documentation contract a campaign resolves once: the lifecycle keys every doc needs and
 * the archive terminus. Resolution order is the consumer's own file, then an installed mercure
 * copy, then the bundled default. The bundled default is a static JSON import so the plugin
 * build closure ships it (a runtime read of a sibling file would not travel). A file from any
 * other source is untrusted: unknown keys are dropped, and a wrong type, an unsupported
 * `schema_version` or an absolute / `..` archive prefix rejects that file with a reason and
 * falls through to the next candidate, never a hard failure. A mercure file names three sections
 * differently (`KEY_ALIASES`); a file is read by the keys it has, not by its version number.
 * The optional `decision_record` section is the shared decision-record shape (ADR-083 D3).
 */
export type ArchiveRule = { segment: string; legacy_prefixes: string[] };
export type DocContract = {
  schema_version: number;
  owner: string;
  lifecycle: { required_keys: string[] };
  /** Allowed `type` and `status` values of a doc; ADR files take their status from `adr`. */
  frontmatter: { type: string[]; status: string[] };
  /** Allowed ADR statuses, compared without case. */
  adr: { status: string[] };
  thresholds: DocThresholds;
  archive: ArchiveRule;
  index: { root_columns: string[]; adr_columns: string[] };
  decision_record: DecisionRecordSection;
};
export type DocThresholds = { single_doc_lines: number; root_index_rows: number; tree_files_advisory: number; deprecation_window_days: number };
export type DecisionRecordField = { name: string; type: string; required: boolean };
/** The `decision_record` contract section: the field set, kinds and per-kind outcomes every decision record must satisfy, plus the decision-log table columns. */
export type DecisionRecordSection = {
  schema_version: number;
  fields: DecisionRecordField[];
  kinds: string[];
  /** Allowed `outcome` values per kind; a kind with no entry has a free-form outcome. */
  outcomes: Record<string, string[]>;
  decision_log_columns: string[];
};
export type DocContractSource = 'consumer' | 'mercure' | 'bundled';
export type ResolvedDocContract = {
  contract: DocContract;
  source: DocContractSource;
  path: string | null;
  fellBackBecause: string | null;
};
export type ResolveDocContractOptions = {
  /** Candidate mercure contract files in priority order; defaults to the installed mercure's copy. */
  mercureContractPaths?: string[];
};

/** The newest `schema_version` whose keys this loader was checked against. A newer file is still read when its `backward_compatible_since` is not above it. */
export const DOC_CONTRACT_SUPPORTED_SCHEMA_VERSION = 4;
export const DOC_CONTRACT_RELATIVE_PATH = 'documentation/schema/doc-contract.json';
/** Where an installed mercure publishes its contract, relative to the plugin root. */
export const MERCURE_CONTRACT_RELATIVE_PATH = 'schemas/doc-contract.json';
export const BUNDLED_DOC_CONTRACT: DocContract = bundledJson;

/** True when `relPath` (relative to `documentation/`) sits under the rule's segment at any depth or a legacy prefix. */
export const isArchivedDocPath = (relPath: string, rule: ArchiveRule = BUNDLED_DOC_CONTRACT.archive): boolean =>
  relPath.split('/').includes(rule.segment) || rule.legacy_prefixes.some((prefix) => relPath.startsWith(prefix));

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string' && s !== '');
const isSafePrefix = (s: string): boolean => !s.startsWith('/') && !s.split('/').includes('..');

const isFieldList = (v: unknown): v is DecisionRecordField[] =>
  Array.isArray(v) && v.length > 0 && v.every((f) => isRecord(f) && typeof f.name === 'string' && f.name !== '' && typeof f.type === 'string' && f.type !== '' && typeof f.required === 'boolean');

/** Sections a mercure file spells differently: native `section.key` to the path it uses. The native key wins when a file has both. */
const KEY_ALIASES: ReadonlyArray<{ section: string; key: string; at: readonly string[] }> = [
  { section: 'lifecycle', key: 'required_keys', at: ['frontmatter', 'required'] },
  { section: 'index', key: 'root_columns', at: ['index', 'root', 'columns'] },
  { section: 'index', key: 'adr_columns', at: ['index', 'decisions', 'columns'] },
];
const ARCHIVE_DIR = /^documentation\/([^/]+)\/?$/;

/** `raw` with each aliased key copied to its native place; a section of the wrong type is left for `parseSection` to reject. */
const withNativeKeys = (raw: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...raw };
  for (const { section, key, at } of KEY_ALIASES) {
    const value = at.reduce<unknown>((v, k) => (isRecord(v) ? v[k] : undefined), raw);
    const target = out[section] ?? {};
    if (value !== undefined && isRecord(target) && !(key in target)) out[section] = { ...target, [key]: value };
  }
  if ('archive_dir' in raw && !('archive' in raw)) {
    out.archive = { segment: typeof raw.archive_dir === 'string' ? ARCHIVE_DIR.exec(raw.archive_dir)?.[1] : undefined };
  }
  return out;
};

const versionError = (raw: Record<string, unknown>): string | null => {
  const { schema_version: version, backward_compatible_since: since } = raw;
  const supported = DOC_CONTRACT_SUPPORTED_SCHEMA_VERSION;
  if (!Number.isInteger(version) || (version as number) < 1) return `schema_version ${JSON.stringify(version)} is not a positive integer`;
  if ((version as number) <= supported || (Number.isInteger(since) && (since as number) <= supported)) return null;
  return `schema_version ${version} is newer than ${supported} and backward_compatible_since ${JSON.stringify(since)} does not cover ${supported}`;
};

type Parsed = { contract: DocContract } | { reason: string };

const parseSection = <T>(raw: Record<string, unknown>, key: string, build: (s: Record<string, unknown>) => T | string, fallback: T): T | string => {
  if (!(key in raw)) return fallback;
  const section = raw[key];
  return isRecord(section) ? build(section) : `${key} must be an object`;
};

const parseContract = (file: unknown): Parsed => {
  if (!isRecord(file)) return { reason: 'top level must be an object' };
  const unsupported = versionError(file);
  if (unsupported !== null) return { reason: unsupported };
  const raw = withNativeKeys(file);
  const base = BUNDLED_DOC_CONTRACT;
  const lifecycle = parseSection(raw, 'lifecycle', (s) => {
    if (!('required_keys' in s)) return base.lifecycle;
    return isStringList(s.required_keys) && s.required_keys.length > 0 ? { required_keys: s.required_keys } : 'lifecycle.required_keys must be a non-empty list of non-empty strings';
  }, base.lifecycle);
  const frontmatter = parseSection(raw, 'frontmatter', (s) => {
    const type = 'type' in s ? s.type : base.frontmatter.type;
    const status = 'status' in s ? s.status : base.frontmatter.status;
    return isStringList(type) && type.length > 0 && isStringList(status) && status.length > 0 ? { type, status } : 'frontmatter.type and frontmatter.status must be non-empty lists of non-empty strings';
  }, base.frontmatter);
  const adr = parseSection(raw, 'adr', (s) => {
    const status = 'status' in s ? s.status : base.adr.status;
    return isStringList(status) && status.length > 0 ? { status } : 'adr.status must be a non-empty list of non-empty strings';
  }, base.adr);
  const thresholds = parseSection(raw, 'thresholds', (s) => {
    const merged = Object.fromEntries(Object.entries(base.thresholds).map(([k, v]) => [k, k in s ? s[k] : v]));
    const bad = Object.keys(merged).find((k) => !Number.isInteger(merged[k]) || (merged[k] as number) < 1);
    return bad === undefined ? (merged as DocThresholds) : `thresholds.${bad} must be a positive integer`;
  }, base.thresholds);
  const archive = parseSection(raw, 'archive', (s) => {
    const segment = 'segment' in s ? s.segment : base.archive.segment;
    const prefixes = 'legacy_prefixes' in s ? s.legacy_prefixes : base.archive.legacy_prefixes;
    if (typeof segment !== 'string' || segment === '' || segment === '.' || segment === '..' || segment.includes('/')) return 'archive.segment must be a non-empty single path segment';
    if (!isStringList(prefixes) || !prefixes.every(isSafePrefix)) return 'archive.legacy_prefixes must be relative paths without ".."';
    return { segment, legacy_prefixes: prefixes };
  }, base.archive);
  const index = parseSection(raw, 'index', (s) => {
    const rootColumns = 'root_columns' in s ? s.root_columns : base.index.root_columns;
    const adrColumns = 'adr_columns' in s ? s.adr_columns : base.index.adr_columns;
    return isStringList(rootColumns) && isStringList(adrColumns) ? { root_columns: rootColumns, adr_columns: adrColumns } : 'index columns must be lists of non-empty strings';
  }, base.index);
  const decisionRecord = parseSection(raw, 'decision_record', (s) => {
    const field = <K extends keyof DecisionRecordSection>(key: K): unknown => (key in s ? s[key] : base.decision_record[key]);
    const sectionVersion = field('schema_version');
    const fields = field('fields');
    const kinds = field('kinds');
    const outcomes = field('outcomes');
    const columns = field('decision_log_columns');
    if (!Number.isInteger(sectionVersion) || (sectionVersion as number) < 1) return 'decision_record.schema_version must be a positive integer';
    if (!isFieldList(fields)) return 'decision_record.fields must be a non-empty list of {name, type, required}';
    if (!isStringList(kinds) || kinds.length === 0) return 'decision_record.kinds must be a non-empty list of non-empty strings';
    if (!isRecord(outcomes) || !Object.entries(outcomes).every(([kind, list]) => kinds.includes(kind) && isStringList(list) && list.length > 0)) {
      return 'decision_record.outcomes must map listed kinds to non-empty lists of non-empty strings';
    }
    if (!isStringList(columns) || columns.length === 0) return 'decision_record.decision_log_columns must be a non-empty list of non-empty strings';
    return { schema_version: sectionVersion as number, fields, kinds, outcomes: outcomes as Record<string, string[]>, decision_log_columns: columns };
  }, base.decision_record);
  for (const section of [lifecycle, frontmatter, adr, thresholds, archive, index, decisionRecord]) if (typeof section === 'string') return { reason: section };
  return {
    contract: {
      schema_version: raw.schema_version as number,
      owner: typeof raw.owner === 'string' ? raw.owner : base.owner,
      lifecycle: lifecycle as DocContract['lifecycle'],
      frontmatter: frontmatter as DocContract['frontmatter'],
      adr: adr as DocContract['adr'],
      thresholds: thresholds as DocThresholds,
      archive: archive as ArchiveRule,
      index: index as DocContract['index'],
      decision_record: decisionRecord as DecisionRecordSection,
    },
  };
};

const MERCURE_PLUGIN = 'mercure';
const MERCURE_MARKETPLACES = ['mercure', 'mercure-beta'];

/** Contract files of the installed mercure, newest cached version first; `[]` when none is installed. */
export const defaultMercureContractPaths = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const pluginsDir = path.join(claudeConfigDir(env), 'plugins');
  const installed = MERCURE_MARKETPLACES.flatMap((marketplace) =>
    readInstalledPluginRows(readFileOrNull, path.join(pluginsDir, 'installed_plugins.json'), `${MERCURE_PLUGIN}@${marketplace}`)
      .flatMap((r) => (typeof r.installPath === 'string' ? [r.installPath] : [])),
  );
  const cached = MERCURE_MARKETPLACES.flatMap((marketplace) => {
    const cacheDir = path.join(pluginsDir, 'cache', marketplace, MERCURE_PLUGIN);
    return listCachedVersions(cacheDir, listDirOrEmpty).sort((a, b) => compareVersions(b, a)).map((v) => path.join(cacheDir, v));
  });
  const roots = [...installed, ...cached];
  return [...new Set(roots)].map((r) => path.join(r, MERCURE_CONTRACT_RELATIVE_PATH));
};

/**
 * The first valid contract of consumer file, mercure copy, bundled default. `fellBackBecause` names each
 * rejected file, and an installed mercure that has no contract file at all; it is `null` when no better
 * source was expected.
 */
export const resolveDocContract = (repoRoot: string, opts: ResolveDocContractOptions = {}): ResolvedDocContract => {
  const mercureFiles = opts.mercureContractPaths ?? defaultMercureContractPaths();
  const candidates: Array<{ source: 'consumer' | 'mercure'; file: string }> = [
    { source: 'consumer', file: path.join(repoRoot, DOC_CONTRACT_RELATIVE_PATH) },
    ...mercureFiles.map((file) => ({ source: 'mercure' as const, file })),
  ];
  const reasons: string[] = [];
  let mercureFileFound = false;
  for (const { source, file } of candidates) {
    const text = readFileOrNull(file);
    if (text === null) continue;
    if (source === 'mercure') mercureFileFound = true;
    let parsed: Parsed;
    try {
      parsed = parseContract(JSON.parse(text));
    } catch {
      parsed = { reason: 'not valid JSON' };
    }
    if ('contract' in parsed) {
      return { contract: parsed.contract, source, path: file, fellBackBecause: reasons.length ? reasons.join('; ') : null };
    }
    reasons.push(`${source} ${file}: ${parsed.reason}`);
  }
  if (mercureFiles.length && !mercureFileFound) reasons.push(`mercure is installed but has no contract file: ${mercureFiles[0]}`);
  return { contract: BUNDLED_DOC_CONTRACT, source: 'bundled', path: null, fellBackBecause: reasons.length ? reasons.join('; ') : null };
};

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonicalize(value[k])]));
  return value;
};

/** sha256 hex of the contract content alone, key-order independent, so the same content from another source hashes equal. */
export const hashDocContract = (contract: DocContract): string =>
  crypto.createHash('sha256').update(JSON.stringify(canonicalize(contract))).digest('hex');
