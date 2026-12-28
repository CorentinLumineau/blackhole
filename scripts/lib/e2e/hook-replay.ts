import { spawnSync } from 'node:child_process';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { validateCorpus, type Corpus, type CorpusRecord } from './corpus-guard.ts';

// Replays the hook corpus against the sensitive-filename patterns (`templates/hooks/pretooluse/patterns/
// file-patterns.json`, read by the staging gate as `new RegExp(entry.pattern, entry.flags)` tested against a
// staged path) at the PR base and at head, and fails a verdict change nobody listed. Corpus schema:
// `{ version: 1, records: [{ id, pattern, path, expect, origin }] }`. `pattern` is the pattern id the record is
// about (the nearest one for `allow-knowingly`). `deny` records must be matched by that pattern; `allow` and
// `allow-knowingly` records by none (`allow-knowingly` is a sensitive name no pattern covers, accepted).

export const PATTERNS_REL = 'templates/hooks/pretooluse/patterns/file-patterns.json';
export const CORPUS_REL = 'e2e/hook-corpus/records.json';

export type PatternEntry = { id: string; pattern: string; flags?: string };
export type PatternFile = { version: 1; sensitiveFiles: PatternEntry[] };
export type Verdict = 'deny' | 'allow';
export type Change = { id: string; old: Verdict | 'removed'; new: Verdict | 'removed' };

/** The ids of the patterns that match `filePath`. */
export const matchingIds = (filePath: string, patterns: PatternEntry[]): string[] =>
  patterns.filter((entry) => new RegExp(entry.pattern, entry.flags ?? '').test(filePath)).map((entry) => entry.id);

/** `deny` when the record's own pattern matches (a deny record) or any pattern matches (an allow record). */
export const verdict = (record: CorpusRecord, patterns: PatternEntry[]): Verdict => {
  const ids = matchingIds(record.path, patterns);
  return (record.expect === 'deny' ? ids.includes(record.pattern) : ids.length > 0) ? 'deny' : 'allow';
};

const expectedVerdict = (record: CorpusRecord): Verdict => (record.expect === 'deny' ? 'deny' : 'allow');

const HOOK_VERDICT = /^Hook-verdict:\s+([a-z0-9-]+)\s+(deny|allow|removed)\s*(?:->|→)\s*(deny|allow|removed)\s+[—–-]\s+(\S.*)$/;

export type ReplayInput = {
  records: CorpusRecord[];
  headPatterns: PatternEntry[];
  basePatterns?: PatternEntry[];
  baseRecords?: CorpusRecord[];
  prBody?: string;
};

export type ReplayResult = { failures: string[]; changes: Change[]; lines: string[] };

const coverageFailures = (records: CorpusRecord[], patterns: PatternEntry[]): string[] => {
  const known = new Set(patterns.map((p) => p.id));
  const unknown = records.filter((r) => !known.has(r.pattern)).map((r) => `${r.id}: names pattern id "${r.pattern}", which is not in ${PATTERNS_REL}`);
  const missing = patterns.flatMap(({ id }) =>
    (['deny', 'allow'] as const)
      .filter((kind) => !records.some((r) => r.pattern === id && r.expect === kind))
      .map((kind) => `pattern ${id}: no ${kind} record in the corpus`),
  );
  return [...unknown, ...missing];
};

/** Verdict changes between base and head: a pattern flip over a head record, a removed record, or a record whose expectation moved. */
const changesBetween = (input: ReplayInput): Change[] => {
  const { records, headPatterns, basePatterns, baseRecords } = input;
  const changes = new Map<string, Change>();
  if (basePatterns) {
    for (const record of records) {
      const old = verdict(record, basePatterns);
      const now = verdict(record, headPatterns);
      if (old !== now) changes.set(record.id, { id: record.id, old, new: now });
    }
  }
  const head = new Map(records.map((r) => [r.id, r]));
  for (const before of baseRecords ?? []) {
    const after = head.get(before.id);
    const next = after ? expectedVerdict(after) : 'removed';
    if (next !== expectedVerdict(before) && !changes.has(before.id)) changes.set(before.id, { id: before.id, old: expectedVerdict(before), new: next });
  }
  return [...changes.values()];
};

/** The `Hook-verdict:` lines of a PR body: the listed record ids, and a failure for each malformed line. */
export const parseListed = (prBody: string): { listed: Map<string, { old: string; new: string }>; failures: string[] } => {
  const listed = new Map<string, { old: string; new: string }>();
  const failures: string[] = [];
  for (const line of prBody.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('Hook-verdict:'))) {
    const m = HOOK_VERDICT.exec(line);
    if (m) listed.set(m[1], { old: m[2], new: m[3] });
    else failures.push(`malformed line "${line}": expected "Hook-verdict: <record-id> <old>-><new> - <reason>" with a non-empty reason`);
  }
  return { listed, failures };
};

/** The corpus replayed against head (and base, when given); `failures` is empty when every change is listed and every record holds. */
export const replay = (input: ReplayInput): ReplayResult => {
  const { records, headPatterns } = input;
  const failures = [...coverageFailures(records, headPatterns)];
  const changes = changesBetween(input);
  const { listed, failures: malformed } = parseListed(input.prBody ?? '');
  failures.push(...malformed);
  const changed = new Map(changes.map((c) => [c.id, c]));
  for (const id of listed.keys()) if (!changed.has(id)) failures.push(`${id}: listed as a Hook-verdict but its verdict did not change`);
  const accepted = new Map<string, Change>();
  for (const change of changes) {
    const line = `Hook-verdict: ${change.id} ${change.old}->${change.new} - <reason>`;
    const said = listed.get(change.id);
    if (!said) failures.push(`${change.id}: verdict changed ${change.old}->${change.new} with no "${line}" line in the PR body`);
    else if (said.old !== change.old || said.new !== change.new) failures.push(`${change.id}: the Hook-verdict line says ${said.old}->${said.new} but the verdict changed ${change.old}->${change.new}; expected "${line}"`);
    else accepted.set(change.id, change);
  }
  for (const record of records) {
    const actual = verdict(record, headPatterns);
    if (accepted.get(record.id)?.new === actual) continue;
    if (actual !== expectedVerdict(record)) failures.push(`${record.id}: expected ${expectedVerdict(record)} (${record.expect}) at head, got ${actual}`);
  }
  const lines = [
    `hook replay: ${records.length} records, ${headPatterns.length} pattern ids, ${input.basePatterns || input.baseRecords ? `${changes.length} verdict changes` : 'head only'}`,
    ...headPatterns.map(({ id }) => {
      const count = (kind: string) => records.filter((r) => r.pattern === id && r.expect === kind).length;
      return `  ${id}: ${count('deny')} deny, ${count('allow')} allow`;
    }),
    `  allow-knowingly: ${records.filter((r) => r.expect === 'allow-knowingly').length}`,
  ];
  return { failures, changes, lines };
};

/** A git ref safe to pass as an argument: no leading dash, no whitespace or colon. */
export const isSafeRef = (ref: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._/~^-]*$/.test(ref);

/** The file at `ref` in `root`, or null when git has none (arguments are an array, never a shell). */
export const gitShow = (root: string, ref: string, rel: string): string | null => {
  const shown = spawnSync('git', ['-C', root, 'show', `${ref}:${rel}`], { encoding: 'utf8' });
  return shown.status === 0 ? shown.stdout : null;
};

export const loadCorpus = (root: string): unknown => readJsonFile(path.join(root, CORPUS_REL), CORPUS_REL);
export const loadPatterns = (root: string): PatternEntry[] => (readJsonFile(path.join(root, PATTERNS_REL), PATTERNS_REL) as PatternFile).sensitiveFiles;

/** Corpus problems first (nothing is replayed over a corpus that fails the scrubber), then the replay. */
export const replayCorpus = (corpus: unknown, input: Omit<ReplayInput, 'records'>, canaries: string[] = []): ReplayResult => {
  const problems = validateCorpus(corpus, canaries);
  if (problems.length) return { failures: problems.map((p) => `corpus: ${p}`), changes: [], lines: [] };
  return replay({ ...input, records: (corpus as Corpus).records });
};
