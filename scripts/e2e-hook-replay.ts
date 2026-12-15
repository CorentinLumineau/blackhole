import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import type { Corpus } from './lib/e2e/corpus-guard.ts';
import { CORPUS_REL, gitShow, isSafeRef, loadCorpus, loadPatterns, PATTERNS_REL, replayCorpus, type PatternFile } from './lib/e2e/hook-replay.ts';

// `bun run scripts/e2e-hook-replay.ts [--repo-root <dir>] [--base-ref <git ref> | --base-patterns <file>] [--pr-body-file <file>]`
// replays e2e/hook-corpus/records.json against the sensitive-filename patterns at head and, with a base, at the
// base: a verdict change not listed as `Hook-verdict: <record-id> <old>-><new> - <reason>` in the PR body fails.
// Exit 0 clean, 1 on a failure (one line each, record id first), 2 on usage. Corpus and verdict rules: lib/e2e/hook-replay.ts.

const USAGE = 'Usage: bun run scripts/e2e-hook-replay.ts [--repo-root <dir>] [--base-ref <git ref> | --base-patterns <file>] [--pr-body-file <file>]';
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const parseJson = <T>(text: string | null): T | undefined => (text === null ? undefined : (JSON.parse(text) as T));

export const runCli = (argv: string[], root: string = REPO_ROOT): number => {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['repo-root', 'base-ref', 'base-patterns', 'pr-body-file']);
  const usage = (message: string): number => {
    console.error(`${message}\n${USAGE}`);
    return 2;
  };
  if (unknown.length) return usage(`Unknown flag(s): ${unknown.join(', ')}`);
  for (const name of ['repo-root', 'base-ref', 'base-patterns', 'pr-body-file']) {
    if (name in flags && typeof flags[name] !== 'string') return usage(`--${name} needs a value`);
  }
  const baseRef = flags['base-ref'] as string | undefined;
  const basePatternsFile = flags['base-patterns'] as string | undefined;
  if (baseRef !== undefined && basePatternsFile !== undefined) return usage('--base-ref and --base-patterns are mutually exclusive');
  if (baseRef !== undefined && !isSafeRef(baseRef)) return usage(`--base-ref "${baseRef}" is not a plain git ref`);
  const repoRoot = typeof flags['repo-root'] === 'string' ? path.resolve(flags['repo-root']) : root;

  let basePatterns;
  let baseRecords;
  if (baseRef !== undefined) {
    const patterns = parseJson<PatternFile>(gitShow(repoRoot, baseRef, PATTERNS_REL));
    if (!patterns) {
      console.error(`hook replay: ${PATTERNS_REL} is not readable at ${baseRef}`);
      return 1;
    }
    basePatterns = patterns.sensitiveFiles;
    baseRecords = parseJson<Corpus>(gitShow(repoRoot, baseRef, CORPUS_REL))?.records;
  } else if (basePatternsFile !== undefined) {
    basePatterns = (readJsonFile(basePatternsFile, '--base-patterns') as PatternFile).sensitiveFiles;
  }
  const prBody = typeof flags['pr-body-file'] === 'string' ? fs.readFileSync(flags['pr-body-file'], 'utf8') : '';

  const result = replayCorpus(loadCorpus(repoRoot), { headPatterns: loadPatterns(repoRoot), basePatterns, baseRecords, prBody });
  if (result.failures.length) {
    for (const failure of result.failures) console.error(failure);
    return 1;
  }
  for (const line of result.lines) console.log(line);
  return 0;
};

if (import.meta.main) process.exit(runCli(process.argv.slice(2)));
