// Structural scrubber for the hook replay corpus (`e2e/hook-corpus/records.json`). The corpus is
// hand-authored and synthetic, so the guard is an allowlist: a fixed key set, a fixed value charset and
// relative POSIX paths only. A record that fails is deleted, never loosened into passing. Schema and
// verdict definition: scripts/lib/e2e/hook-replay.ts.

export const RECORD_KEYS = ['id', 'pattern', 'path', 'expect', 'origin'] as const;
export const EXPECTATIONS = ['deny', 'allow', 'allow-knowingly'] as const;
export type Expectation = (typeof EXPECTATIONS)[number];
export type CorpusRecord = { id: string; pattern: string; path: string; expect: Expectation; origin: 'synthetic' };
export type Corpus = { version: 1; records: CorpusRecord[] };

const ID = /^[a-z0-9-]{3,60}$/;
const PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const MAX_PATH = 120;

// Shapes that never belong in the corpus whatever the field: a home path, an e-mail, a LAN host, a 40-hex
// id, a token prefix. The patterns are assembled from fragments so this file holds no literal token.
const FLOOR: { name: string; re: RegExp }[] = [
  { name: 'a token prefix', re: new RegExp(['gh' + 'p_', 'AK' + 'IA'].join('|')) },
  { name: 'a home path', re: /(?:^|[^A-Za-z0-9])(?:home|Users)\//i },
  { name: 'an at sign', re: /@/ },
  { name: 'a LAN host', re: /\.lan\b/i },
  { name: 'a 40-hex id', re: /\b[0-9a-f]{40}\b/i },
];

/** Runtime identifiers (host user, home, hostname, git e-mail) found in `text`; a plain word must match a whole token. */
export const canaryHits = (text: string, canaries: string[]): string[] => {
  const lower = text.toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
  return canaries.filter((canary) => {
    const c = canary.toLowerCase();
    if (c.length < 3) return false;
    return /[^a-z0-9]/.test(c) ? lower.includes(c) : tokens.has(c);
  });
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const sameKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((k) => k in value);

const recordProblems = (record: unknown, index: number, seen: Set<string>): string[] => {
  if (!isObject(record)) return [`record[${index}]: not an object`];
  const id = typeof record.id === 'string' ? record.id : `record[${index}]`;
  const problems: string[] = [];
  const bad = (what: string) => problems.push(`${id}: ${what}`);
  if (!sameKeys(record, RECORD_KEYS)) bad(`keys must be exactly ${RECORD_KEYS.join(', ')}`);
  if (typeof record.id !== 'string' || !ID.test(record.id)) bad('id must match ^[a-z0-9-]{3,60}$');
  else if (seen.has(record.id)) bad('duplicate id');
  else seen.add(record.id);
  if (typeof record.pattern !== 'string' || !ID.test(record.pattern)) bad('pattern must be a pattern id');
  const p = record.path;
  if (typeof p !== 'string' || !PATH.test(p)) bad('path must be a relative POSIX path of [A-Za-z0-9._-] segments');
  else {
    if (p.length > MAX_PATH) bad(`path is longer than ${MAX_PATH} characters`);
    if (p.split('/').some((segment) => segment === '..' || segment === '.')) bad('path has a dot segment');
  }
  if (!(EXPECTATIONS as readonly unknown[]).includes(record.expect)) bad(`expect must be one of ${EXPECTATIONS.join(', ')}`);
  if (record.origin !== 'synthetic') bad('origin must be "synthetic"');
  return problems;
};

/** Every reason `corpus` may not be committed or replayed; `[]` when it is clean. `canaries` are runtime host identifiers, never committed. */
export const validateCorpus = (corpus: unknown, canaries: string[] = []): string[] => {
  if (!isObject(corpus) || !sameKeys(corpus, ['version', 'records'])) return ['corpus: top level must be exactly { version, records }'];
  if (corpus.version !== 1) return ['corpus: version must be 1'];
  if (!Array.isArray(corpus.records) || corpus.records.length === 0) return ['corpus: records must be a non-empty array'];
  const seen = new Set<string>();
  const problems = corpus.records.flatMap((record, i) => recordProblems(record, i, seen));
  corpus.records.forEach((record, i) => {
    const id = isObject(record) && typeof record.id === 'string' ? record.id : `record[${i}]`;
    const text = JSON.stringify(record);
    for (const { name, re } of FLOOR) if (re.test(text)) problems.push(`${id}: holds ${name}`);
    for (const hit of canaryHits(text, canaries)) problems.push(`${id}: holds a host identifier (${hit.length} characters)`);
  });
  return problems;
};
