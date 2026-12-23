import * as fs from 'fs';
import * as path from 'path';
import { declaredLists } from '../lib/baseline-launch.ts';
import { CONTENT_GATE_GRANDFATHERED } from '../lib/build/content-gate-facts.ts';
import { CURSOR_AGENT_PATH_EXEMPT_FILES } from '../lib/check-common.ts';
import { listId, readRegister, registerFindings, utcDay, type LiveList } from '../lib/exceptions.ts';
import { isTestPath } from '../lib/merge-gate/merge-risk.ts';
import { KNOWN_VCODE_PARITY_DIVERGENCES } from '../lib/vcode-parity.ts';
import { root, type CheckResult } from './check-utils.ts';
import { EXEMPTIONS } from './claude-leak.check.ts';
import { TEST_HYGIENE_ALLOWLIST } from './test-hygiene.check.ts';
import { KNOWN_CITATION_EXEMPTIONS } from './vcode-citation.check.ts';
import { KNOWN_SEVERITY_EXEMPTIONS } from './vcode-severity-sync.check.ts';

// V-EXCEPT-01: every exception to a check has an approver and an end date (ADR-141 says what an exception is).

/** The lists of exceptions, by the name the code gives them. */
export const LIVE_LISTS: readonly LiveList[] = [
  { list: 'TEST_HYGIENE_ALLOWLIST', file: 'scripts/checks/test-hygiene.check.ts', keys: TEST_HYGIENE_ALLOWLIST.map((e) => `${e.file} ${e.rule}`) },
  { list: 'EXEMPTIONS', file: 'scripts/checks/claude-leak.check.ts', keys: EXEMPTIONS.map((e) => `${e.relFile} ${e.token}`) },
  { list: 'KNOWN_VCODE_PARITY_DIVERGENCES', file: 'scripts/lib/vcode-parity.ts', keys: KNOWN_VCODE_PARITY_DIVERGENCES.map((d) => d.code) },
  { list: 'CONTENT_GATE_GRANDFATHERED', file: 'scripts/lib/build/content-gate-facts.ts', keys: CONTENT_GATE_GRANDFATHERED.map((g) => g.file) },
  { list: 'CURSOR_AGENT_PATH_EXEMPT_FILES', file: 'scripts/lib/check-common.ts', keys: [...CURSOR_AGENT_PATH_EXEMPT_FILES] },
  { list: 'KNOWN_CITATION_EXEMPTIONS', file: 'scripts/checks/vcode-citation.check.ts', keys: KNOWN_CITATION_EXEMPTIONS },
  { list: 'KNOWN_SEVERITY_EXEMPTIONS', file: 'scripts/checks/vcode-severity-sync.check.ts', keys: KNOWN_SEVERITY_EXEMPTIONS },
];

/** The `listId` of every list under `scripts/` that has the name of a baseline and entries, tests excluded. */
export const filledLists = (repoRoot: string): string[] =>
  [...new Bun.Glob('scripts/**/*.{ts,js,mjs}').scanSync({ cwd: repoRoot })]
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => !isTestPath(file) && !file.includes('/node_modules/'))
    .flatMap((file) => [...declaredLists(fs.readFileSync(path.join(repoRoot, file), 'utf-8'))].flatMap(([list, isFilled]) => (isFilled ? [listId({ file, list })] : [])));

export const findExceptionErrors = (repoRoot: string, today: string, lists: readonly LiveList[] = LIVE_LISTS): string[] =>
  registerFindings(readRegister(repoRoot), { lists, filled: filledLists(repoRoot), today });

const checkExceptions = (): CheckResult => {
  const errors = findExceptionErrors(root, utcDay());
  return errors.length ? { id: 'V-EXCEPT-01', ok: false, detail: errors.join('; ') } : { id: 'V-EXCEPT-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkExceptions()];
