import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { walkFilesAbs, readJsonFile } from '../lib/fs.ts';
import { CONTRACT_PATH } from '../lib/audit-findings.ts';

// V-AUDIT-03: blackhole consumes the vendored Mercure audit contract and has no dependency on any
// Mercure auto mode. Blocking, because every input is in-repo and fixable by the offending diff.
// The PHILOSOPHY.md leg is a SKIP while the file is absent (same precedent as parity-matrix.check.ts).

type SourceFile = { path: string; content: string };

const SCAN_DIRS = ['src', 'scripts', 'documentation'];
const SCAN_FILES = ['PHILOSOPHY.md', 'README.md', 'AGENTS.md', 'ARCHITECTURE.md'];
const SCAN_EXT = /\.(md|ts|json|sh)$/;

// Historical analysis snapshots that discuss Mercure's former --auto, plus this check's own sources.
export const AUDIT_CONFORMANCE_EXEMPT_PATHS: string[] = [
  'documentation/audits/',
  'scripts/checks/audit-conformance.check.ts',
  'scripts/verify.audit-conformance.test.ts',
];

// `--auto-merge` is a flag of the GitLab CLI, not Mercure's.
const AUTO_MODE = /AUTO_MODE|--auto\b(?!-merge\b)/;
const NON_DEPENDENCY = /\b(no|never|without|not|non-dependency|does not|sans|jamais)\b/i;

export const findAutoModeCoupling = (files: SourceFile[]): { path: string; line: number; text: string }[] => {
  const out: { path: string; line: number; text: string }[] = [];
  for (const f of files) {
    if (AUDIT_CONFORMANCE_EXEMPT_PATHS.some((p) => f.path === p || f.path.startsWith(p))) continue;
    f.content.split('\n').forEach((text, i) => {
      if (AUTO_MODE.test(text) && !NON_DEPENDENCY.test(text)) out.push({ path: f.path, line: i + 1, text: text.trim() });
    });
  }
  return out;
};

export const checkContractVersion = (contract: { contract_version?: unknown }): { ok: boolean; detail?: string } =>
  typeof contract.contract_version === 'string' && /^1\.\d+\.\d+$/.test(contract.contract_version)
    ? { ok: true }
    : { ok: false, detail: `contract_version ${JSON.stringify(contract.contract_version)} is not major 1` };

const PHILOSOPHY_SECTIONS: { name: string; pattern: RegExp }[] = [
  { name: 'version marker', pattern: /^Version: \d+\.\d+\.\d+/m },
  { name: 'role', pattern: /^#+ .*\b(role|rôle)\b/im },
  { name: 'why', pattern: /^#+ .*\b(why|pourquoi)\b/im },
  { name: 'features', pattern: /^#+ .*\b(features?|inventory|fonctionnalit\w*)\b/im },
  { name: 'coding procedures', pattern: /^#+ .*\b(coding|procedures?|procédures?)\b/im },
  { name: 'goals/scope/non-goals', pattern: /^#+ .*\b(goals?|scope|non-goals?|objectifs?|périmètre)\b/im },
  { name: 'Mercure boundary', pattern: /^#+ .*\b(autonomous|executors?|exécuteurs?)\b/im },
  { name: 'consumer boundary', pattern: /^#+ .*\bconsumers?\b/im },
];

export const findMissingPhilosophySections = (text: string): string[] =>
  PHILOSOPHY_SECTIONS.filter((s) => !s.pattern.test(text)).map((s) => s.name);

export const checkAuditConformance = (input: {
  files: SourceFile[];
  contract: { contract_version?: unknown };
  philosophy: string | null;
}): CheckResult => {
  const problems: string[] = [];
  for (const v of findAutoModeCoupling(input.files)) problems.push(`${v.path}:${v.line} auto-mode coupling: ${v.text}`);
  const version = checkContractVersion(input.contract);
  if (!version.ok) problems.push(version.detail as string);
  let detail: string | undefined;
  if (input.philosophy === null) detail = 'SKIP: PHILOSOPHY.md absent';
  else for (const m of findMissingPhilosophySections(input.philosophy)) problems.push(`PHILOSOPHY.md missing section: ${m}`);
  if (problems.length > 0) return { id: 'V-AUDIT-03', ok: false, detail: problems.join('; ') };
  return detail ? { id: 'V-AUDIT-03', ok: true, detail } : { id: 'V-AUDIT-03', ok: true };
};

const collectFiles = (): SourceFile[] => {
  const abs = [
    ...SCAN_DIRS.flatMap((d) => walkFilesAbs(path.join(root, d))),
    ...SCAN_FILES.map((f) => path.join(root, f)).filter((p) => fs.existsSync(p)),
  ];
  return abs
    .filter((p) => SCAN_EXT.test(p))
    .map((p) => ({ path: path.relative(root, p).split(path.sep).join('/'), content: fs.readFileSync(p, 'utf-8') }));
};

export const runChecks = (): CheckResult[] => {
  const philosophyPath = path.join(root, 'PHILOSOPHY.md');
  return [
    checkAuditConformance({
      files: collectFiles(),
      contract: readJsonFile(CONTRACT_PATH, CONTRACT_PATH) as { contract_version?: unknown },
      philosophy: fs.existsSync(philosophyPath) ? fs.readFileSync(philosophyPath, 'utf-8') : null,
    }),
  ];
};
