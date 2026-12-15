import * as fs from 'fs';
import * as path from 'path';
import { findHostDependent, GOLDEN_FILES } from '../lib/e2e/golden.ts';
import { root, type CheckResult } from './check-utils.ts';

// A committed golden must hold no clock reading, commit id or host path (ADR-053 D1): the pattern
// list lives in scripts/lib/e2e/golden.ts so this check and `updateGolden` can never disagree.

const scenariosDir = path.join(root, 'e2e', 'scenarios');

/** `file:line: <what>` for every host-dependent value in one golden file's text. */
export const goldenLeaks = (file: string, text: string): string[] =>
  findHostDependent(text).map(({ line, name }) => `${file}:${line}: contains ${name}`);

const committedGoldenFiles = (): string[] =>
  !fs.existsSync(scenariosDir)
    ? []
    : fs
        .readdirSync(scenariosDir)
        .sort()
        .flatMap((id) => GOLDEN_FILES.map((f) => path.posix.join('e2e', 'scenarios', id, 'golden', f)))
        .filter((rel) => fs.existsSync(path.join(root, rel)));

const readCommitted = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');

/** The check, with the golden file list and reader injectable so the failing branch is testable. */
export const checkGoldenHygiene = (files: string[] = committedGoldenFiles(), read: (rel: string) => string = readCommitted): CheckResult => {
  const leaks = files.flatMap((rel) => goldenLeaks(rel, read(rel)));
  return leaks.length
    ? { id: 'e2e-golden-hygiene', ok: false, detail: `goldens must be host-independent (extend scripts/lib/e2e/normalize.ts): ${leaks.join('; ')}` }
    : { id: 'e2e-golden-hygiene', ok: true };
};

export const runChecks = (): CheckResult[] => [checkGoldenHygiene()];
