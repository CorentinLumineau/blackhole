import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './argv-flags.ts';
import { readJsonFile } from './fs.ts';

/** The journal of differences chosen on purpose (`schemas/deviations.json`), relative to the repository root. */
export const DEVIATIONS_PATH = 'documentation/reference/deviations.json';

/** One recorded choice: what differs from which reference, why, and the paths and keywords that recognise a finding about it. */
export type Deviation = {
  id: string;
  topic: string;
  reference: string;
  reason: string;
  paths: string[];
  keywords: string[];
  decided_on: string;
  source: string;
};

/** The fields of a hunter finding the match reads. */
export type HuntFinding = { file: string; line: number; summary: string; rationale: string; severity: string; verification: string };

/** A finding not to file: where it is, the entry that covers it, and the reason its ledger row states. */
export type CoveredFinding = { file: string; line: number; summary: string; deviation: string; reason: string };

const isText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
const isTextList = (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(isText);
const matches = (pattern: RegExp) => (value: unknown): boolean => typeof value === 'string' && pattern.test(value);

const FIELDS: Record<keyof Deviation, (value: unknown) => boolean> = {
  id: matches(/^D-\d{3,}$/),
  topic: matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  reference: isText,
  reason: isText,
  paths: isTextList,
  keywords: isTextList,
  decided_on: matches(/^\d{4}-\d{2}-\d{2}$/),
  source: isText,
};

/** The entries of a journal. A malformed one throws: read as "nothing recorded", it would file every recorded topic again. */
export const parseDeviations = (journal: unknown): Deviation[] => {
  const { schema_version: version, deviations } = (journal ?? {}) as { schema_version?: unknown; deviations?: unknown };
  if (version !== 1 || !Array.isArray(deviations)) throw new Error('expected {"schema_version": 1, "deviations": [...]}');
  const ids = new Set<string>();
  for (const [i, entry] of deviations.entries()) {
    const bad = Object.entries(FIELDS).flatMap(([field, isValid]) => (isValid(entry?.[field]) ? [] : [field]));
    if (bad.length) throw new Error(`deviations[${i}]: invalid ${bad.join(', ')}`);
    if (ids.has(entry.id)) throw new Error(`deviations[${i}]: ${entry.id} is used twice`);
    ids.add(entry.id);
  }
  return deviations;
};

/**
 * A severe finding of any kind and one withheld as a security matter are always filed: a choice about style or
 * structure cannot have meant them. An unconfirmed one is not a finding yet, so no ledger row may name it.
 */
const isNeverCovered = (f: HuntFinding): boolean =>
  ['BLOCK', 'HIGH'].includes(f.severity) || /^withheld:/i.test(f.rationale) || f.verification !== 'CONFIRMED';

const covers = (deviation: Deviation, finding: HuntFinding): boolean => {
  const text = `${finding.summary}\n${finding.rationale}`.toLowerCase();
  return deviation.paths.some((glob) => new Bun.Glob(glob).match(finding.file)) && deviation.keywords.some((word) => text.includes(word.toLowerCase()));
};

/** The findings a recorded deviation covers, each with the reason its ledger row needs. */
export const coveredFindings = (findings: readonly HuntFinding[], deviations: readonly Deviation[]): CoveredFinding[] =>
  findings.flatMap((finding) => {
    const deviation = isNeverCovered(finding) ? undefined : deviations.find((d) => covers(d, finding));
    if (!deviation) return [];
    const { file, line, summary } = finding;
    return [{ file, line, summary, deviation: deviation.id, reason: `deliberate deviation ${deviation.id}: ${deviation.reason.replace(/\s+/g, ' ').trim()}` }];
  });

const USAGE = 'Usage: bun run scripts/lib/deviations.ts --repo-root <abs path> --findings <abs path to {"findings": [...]}>';

const main = (argv: string[]): number => {
  const flags = parseFlags(argv);
  const { 'repo-root': repoRoot, findings: findingsPath } = flags;
  if (typeof repoRoot !== 'string' || typeof findingsPath !== 'string' || unknownFlagKeys(flags, ['repo-root', 'findings']).length > 0) {
    console.error(USAGE);
    return 2;
  }
  try {
    const { findings } = readJsonFile(findingsPath, findingsPath) as { findings?: HuntFinding[] };
    if (!Array.isArray(findings)) throw new Error(`${findingsPath}: no findings array`);
    const journalPath = path.join(repoRoot, DEVIATIONS_PATH);
    const deviations = fs.existsSync(journalPath) ? parseDeviations(readJsonFile(journalPath, DEVIATIONS_PATH)) : [];
    console.log(JSON.stringify({ covered: coveredFindings(findings, deviations) }, null, 2));
    return 0;
  } catch (error) {
    console.error(`deviations: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};

if (import.meta.main) process.exit(main(process.argv.slice(2)));
