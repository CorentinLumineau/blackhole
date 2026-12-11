import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { createForgeAdapter, type ForgeAdapter, type ForgeIssue, type ForgePr } from './lib/forge-adapter/index.ts';
import { formatParetoLine, PARETO_FILING_FLOOR, paretoLabel, paretoPriority } from './lib/pareto.ts';
import { detectBuildOutputDrift } from './checks/build.check.ts';
import { computeDocHealthSignal, type DocHealthSignal } from './doc-health-signal.ts';
import { runDoctorChecks, type DoctorCheck } from './doctor.ts';
import { checkClaudeRow, checkCodexRow, checkCursorRow, type InstallCheck } from './install-verify.ts';
import { projectIdentity } from './project-identity.ts';
import { runVerifyChecks } from './verify.ts';

export type VerifyCheckResult = Awaited<ReturnType<typeof runVerifyChecks>>[number];

// Autonomous self-improvement loop (scheduled + workflow_dispatch):
// Runs blackhole's unattended self-audit checks (build sync, verify, doctor, install:verify,
// doc-health), records measurable health signals, deduplicates against open forge issues, and
// creates, updates, or auto-closes `[Kaizen]` / `blackhole/backlog` issues.

const USAGE = [
  'Usage: bun run scripts/self-improve-loop.ts [--repo <owner/name>] [--repo-root <dir>]',
  '       [--dry-run] [--offline] [--max-issues <n>] [--ready-label <name> | --no-ready-label]',
  '       [--json] [--summary-file <path>]',
].join('\n');

export const MANAGED_KEY_PREFIX = '<!-- blackhole-self-improve:key=';
export const MANAGED_KEY_SUFFIX = ' -->';
export const STATUS_COMMENT_MARKER = '<!-- blackhole-self-improve:status -->';
export const DEFAULT_BACKLOG_LABEL = 'blackhole/backlog';
export const DEFAULT_READY_LABEL = 'ready';
export const DEFAULT_MAX_ISSUES = 5;
export const CONTENT_GATE_HOTSPOT_THRESHOLD_PCT = 98;
export const TEST_PAIRING_FLOOR_PCT = 80;
const ISSUE_LIST_LIMIT = 500;
const PR_LIST_LIMIT = 200;
const MAX_EVIDENCE_LINES = 8;

export type SelfImproveCategory =
  | 'build-sync'
  | 'verify'
  | 'doctor'
  | 'install-verify'
  | 'test-coverage'
  | 'reliability'
  | 'kaizen';

export type SelfImproveFinding = {
  key: string;
  category: SelfImproveCategory;
  title: string;
  summary: string;
  affectedFiles: string[];
  evidence: string[];
  rationale: string;
  failureScenario: string;
  fixDirection: string;
  gain: number;
  effort: number;
};

export type BuildAuditResult = {
  ok: boolean;
  output: string;
  dirtyFiles: string[];
};

export type TestCoverageAuditResult = {
  scriptsTotal: number;
  scriptsPaired: number;
  pairingPct: number;
  unpairedScripts: string[];
  skippedTestsCount: number;
  skippedTestEntries: string[];
};

export type HealthSignals = {
  collected_at: string;
  build_ok: boolean;
  dirty_build_files: number;
  verify_total: number;
  verify_passed: number;
  verify_failed: number;
  verify_advisories: number;
  doctor_block_passed: number;
  doctor_block_failed: number;
  doctor_warn_failed: number;
  doctor_skipped_checks: string[];
  install_verify_pass: number;
  install_verify_partial: number;
  install_verify_fail: number;
  doc_debt: 'yes' | 'no';
  doc_lifecycle_debt: number;
  test_scripts_total: number;
  test_scripts_paired: number;
  test_pairing_pct: number;
  skipped_tests_count: number;
  open_issues_checked: number;
  open_prs_checked: number;
  actionable_findings: number;
};

export type ReconcileAction =
  | { action: 'create'; key: string; title: string; priority: number; labels: string[]; number?: number }
  | { action: 'update'; key: string; title: string; priority: number; number: number }
  | { action: 'skip-open-pr'; key: string; title: string; priority: number; prNumber: number }
  | { action: 'close'; key: string; title: string; number: number }
  | { action: 'capped'; key: string; title: string; priority: number }
  | { action: 'skipped-below-floor'; key: string; title: string; priority: number };

export type SelfImproveReport = {
  repo: string;
  dry_run: boolean;
  offline: boolean;
  run_url: string | null;
  signals: HealthSignals;
  findings: SelfImproveFinding[];
  actions: ReconcileAction[];
};

export type AuditCollectors = {
  runBuild: (repoRoot: string) => BuildAuditResult;
  runVerify: () => Promise<VerifyCheckResult[]>;
  runDoctor: (repoRoot: string) => DoctorCheck[];
  runInstallVerify: (repoRoot: string) => InstallCheck[];
  runDocHealth: (repoRoot: string, now: Date) => DocHealthSignal;
  runTestCoverage: (repoRoot: string) => TestCoverageAuditResult;
};

/** Extracts `owner/name` from a GitHub repository URL or returns an existing slug unchanged. */
export const normalizeRepoSlug = (raw: string): string =>
  raw.replace(/^https?:\/\/[^/]+\//, '').replace(/\.git$/, '').replace(/\/+$/, '');

/** Builds the hidden HTML dedup marker stored in managed issue bodies. */
export const formatManagedKeyMarker = (key: string): string =>
  `${MANAGED_KEY_PREFIX}${key}${MANAGED_KEY_SUFFIX}`;

/** Parses the managed finding key from an issue body, or returns null for unmanaged issues. */
export const parseManagedKey = (body: string): string | null => {
  const start = body.indexOf(MANAGED_KEY_PREFIX);
  if (start === -1) return null;
  const valueStart = start + MANAGED_KEY_PREFIX.length;
  const end = body.indexOf(MANAGED_KEY_SUFFIX, valueStart);
  if (end === -1) return null;
  const key = body.slice(valueStart, end).trim();
  return key.length > 0 ? key : null;
};

const clipEvidence = (lines: string[]): string[] =>
  lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_EVIDENCE_LINES);

/** Extracts V-CONTENTGATE-02 entries at or above `minPct`% of their LOC ceiling. */
export const extractHighPressureContentGateEntries = (
  detail: string,
  minPct: number = CONTENT_GATE_HOTSPOT_THRESHOLD_PCT,
): string[] => {
  const matches: string[] = [];
  for (const part of detail.split(';')) {
    const trimmed = part.trim();
    const pctMatch = trimmed.match(/\((\d+)% of (?:section|file) budget\)/);
    if (pctMatch && Number(pctMatch[1]) >= minPct) {
      matches.push(trimmed);
    }
  }
  return matches;
};

/** Walks `dir` recursively and returns relative POSIX paths of files matching `predicate`. */
const walkFiles = (rootDir: string, predicate: (relPosix: string) => boolean, relPrefix = ''): string[] => {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(abs, predicate, rel));
    } else if (entry.isFile() && predicate(rel)) {
      results.push(rel);
    }
  }
  return results;
};

const SKIPPED_TEST_RE = /^\s*(?:test|it|describe)\.skip\s*\(/;

/** Audits top-level `scripts/*.ts` test-pairing coverage and disabled `.skip(` tests across `scripts/`. */
export function collectTestCoverageAudit(repoRoot: string): TestCoverageAuditResult {
  const scriptsDir = path.join(repoRoot, 'scripts');
  if (!fs.existsSync(scriptsDir)) {
    return {
      scriptsTotal: 0,
      scriptsPaired: 0,
      pairingPct: 100,
      unpairedScripts: [],
      skippedTestsCount: 0,
      skippedTestEntries: [],
    };
  }

  const topEntries = fs.readdirSync(scriptsDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  const topTests = new Set(topEntries.filter((f) => f.endsWith('.test.ts')));
  const topSources = topEntries.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts')).sort();
  const unpairedScripts = topSources
    .filter((f) => !topTests.has(f.replace(/\.ts$/, '.test.ts')))
    .map((f) => `scripts/${f}`);
  const scriptsTotal = topSources.length;
  const scriptsPaired = scriptsTotal - unpairedScripts.length;
  const pairingPct = scriptsTotal === 0 ? 100 : Math.round((scriptsPaired / scriptsTotal) * 100);

  const testFiles = walkFiles(scriptsDir, (rel) => rel.endsWith('.test.ts')).sort();
  const skippedTestEntries: string[] = [];
  for (const rel of testFiles) {
    const abs = path.join(scriptsDir, rel);
    const lines = fs.readFileSync(abs, 'utf-8').split('\n');
    lines.forEach((line, idx) => {
      if (SKIPPED_TEST_RE.test(line)) {
        skippedTestEntries.push(`scripts/${rel}:${idx + 1}: ${line.trim()}`);
      }
    });
  }

  return {
    scriptsTotal,
    scriptsPaired,
    pairingPct,
    unpairedScripts,
    skippedTestsCount: skippedTestEntries.length,
    skippedTestEntries,
  };
}

/** Evaluates raw audit outputs into measurable health signals and actionable Kaizen findings. */
export function evaluateAuditSnapshot(input: {
  build: BuildAuditResult;
  verify: VerifyCheckResult[];
  doctor: DoctorCheck[];
  installVerify: InstallCheck[];
  docHealth: DocHealthSignal;
  testCoverage?: TestCoverageAuditResult;
  hasCampaignConfig: boolean;
  now?: Date;
}): { signals: HealthSignals; findings: SelfImproveFinding[] } {
  const now = input.now ?? new Date();
  const findings: SelfImproveFinding[] = [];

  // 1. Build sync & harness artifact parity
  if (!input.build.ok) {
    findings.push({
      key: 'self-improve:build-failure',
      category: 'build-sync',
      title: '[Kaizen] `bun run build` fails during autonomous self-audit',
      summary: 'The unattended `bun run build` check exited non-zero on main.',
      affectedFiles: ['scripts/build.ts'],
      evidence: clipEvidence(input.build.output.split('\n')),
      rationale: 'All harness distributions (Cursor, Claude, Codex, Gemini) are compiled from `src/` via `bun run build`.',
      failureScenario: 'Harness bundles drift from `src/`, breaking `verify.yml` and downstream plugin installs.',
      fixDirection: 'Reproduce locally with `bun run build`, fix the build error, and commit regenerated artifacts.',
      gain: 9,
      effort: 3,
    });
  } else if (input.build.dirtyFiles.length > 0) {
    findings.push({
      key: 'self-improve:build-drift',
      category: 'build-sync',
      title: '[Kaizen] Generated harness build artifacts are out of sync with `src/`',
      summary: `Running \`bun run build\` left ${input.build.dirtyFiles.length} modified build-output path(s).`,
      affectedFiles: input.build.dirtyFiles.map((line) => line.slice(3).trim()).filter(Boolean).slice(0, 10),
      evidence: clipEvidence(input.build.dirtyFiles),
      rationale: 'Committed harness mirrors must match compiled `src/` outputs so every harness receives identical rules and prompts.',
      failureScenario: 'Users installing from main receive stale compiled skills/agents and PRs fail `V-BUILD-01`.',
      fixDirection: 'Run `bun run build` locally, verify `git diff` is expected, and commit the regenerated artifacts.',
      gain: 8,
      effort: 2,
    });
  }

  // 2. Verify checks (failures + high-signal Kaizen advisories)
  const verifyFailed = input.verify.filter((c) => !c.ok);
  const verifyAdvisories = input.verify.filter((c) => c.ok && Boolean(c.detail));

  for (const check of verifyFailed) {
    findings.push({
      key: `self-improve:verify-fail:${check.id}`,
      category: 'verify',
      title: `[Kaizen] Verify check ${check.id} failing on main`,
      summary: `Protocol conformance check \`${check.id}\` failed during autonomous self-audit.`,
      affectedFiles: ['scripts/verify.ts', 'scripts/checks/'],
      evidence: clipEvidence([`${check.id}: ${check.detail ?? 'failed without detail'}`]),
      rationale: 'Verify checks enforce cross-harness parity, schema contracts, and guardrails across blackhole.',
      failureScenario: 'Broken protocol invariants degrade agent reliability and block subsequent PRs on main.',
      fixDirection: `Run \`bun run verify\` locally, inspect \`${check.id}\`, and fix the root cause with a regression test.`,
      gain: 8,
      effort: 3,
    });
  }

  for (const advisory of verifyAdvisories) {
    if (advisory.id === 'V-WATCH-01' && advisory.detail) {
      findings.push({
        key: 'self-improve:kaizen-adr-watch',
        category: 'kaizen',
        title: '[Kaizen] ADR watch threshold exceeded (V-WATCH-01)',
        summary: 'One or more ADR watch thresholds declared in `documentation/decisions/` are currently exceeded.',
        affectedFiles: ['scripts/checks/adr-watch.check.ts', 'documentation/decisions/'],
        evidence: clipEvidence(advisory.detail.split(';')),
        rationale: 'ADR watch thresholds surface architectural assumptions that have crossed their planned revisit trigger.',
        failureScenario: 'Unchecked growth past an ADR watch threshold accumulates structural complexity until a hard gate fails.',
        fixDirection: 'Inspect the cited file(s) and ADR watch rule, then either split/refactor below threshold or amend the ADR.',
        gain: 6,
        effort: 4,
      });
    } else if (advisory.id === 'V-CONTENTGATE-02' && advisory.detail) {
      const hotspots = extractHighPressureContentGateEntries(advisory.detail);
      if (hotspots.length > 0) {
        findings.push({
          key: 'self-improve:kaizen-content-gate-pressure',
          category: 'kaizen',
          title: `[Kaizen] ${hotspots.length} file(s) at >=${CONTENT_GATE_HOTSPOT_THRESHOLD_PCT}% of content-gate LOC budget`,
          summary: `${hotspots.length} tracked file(s)/section(s) are at >=${CONTENT_GATE_HOTSPOT_THRESHOLD_PCT}% of their V-CONTENTGATE-01 budget.`,
          affectedFiles: ['scripts/lib/build/content-gate-facts.ts'],
          evidence: clipEvidence(hotspots),
          rationale: 'Files at 98–100% of their content-gate ceiling force unplanned emergency extractions on the next unrelated PR.',
          failureScenario: 'Routine bugfixes or feature PRs get blocked by `V-CONTENTGATE-01` due to zero remaining LOC headroom.',
          fixDirection: 'Extract cohesive helpers or sub-modules from the highest-utilization files without raising class ceilings.',
          gain: 6,
          effort: 4,
        });
      }
    } else if (advisory.id === 'V-DOCHEALTH-03' && advisory.detail) {
      findings.push({
        key: 'self-improve:kaizen-doc-health',
        category: 'kaizen',
        title: '[Kaizen] Documentation tree health warnings require curation (V-DOCHEALTH-03)',
        summary: 'The documentation health audit reported ceiling, index, lifecycle, or review-trigger debt.',
        affectedFiles: ['documentation/INDEX.md', 'scripts/checks/doc-health.check.ts'],
        evidence: clipEvidence(advisory.detail.split(';')),
        rationale: 'Oversized docs, stale deprecated files, and malformed `review_trigger` metadata erode agent context quality.',
        failureScenario: 'Agents load bloated or stale documentation, wasting context budget and following outdated guidance.',
        fixDirection: 'Run `bun run scripts/doc-curate.ts` / `bun run scripts/doc-lifecycle-sweep.ts`, fix invalid `review_trigger` fields, and archive expired deprecated docs.',
        gain: 5,
        effort: 4,
      });
    }
  }

  // 3. Doctor checks (skipping expected D-CONFIG-01 when no local campaign exists, and D-VERIFY-01 already covered above)
  const doctorSkipped: string[] = [];
  let doctorBlockPassed = 0;
  let doctorBlockFailed = 0;
  let doctorWarnFailed = 0;

  for (const check of input.doctor) {
    if (check.id === 'D-CONFIG-01' && !check.ok && !input.hasCampaignConfig) {
      doctorSkipped.push(check.id);
      continue;
    }
    if (check.id === 'D-VERIFY-01') {
      doctorSkipped.push(check.id);
      continue;
    }
    if (check.severity === 'BLOCK') {
      if (check.ok) doctorBlockPassed++;
      else doctorBlockFailed++;
    } else if (!check.ok) {
      doctorWarnFailed++;
    }

    if (!check.ok) {
      findings.push({
        key: `self-improve:doctor:${check.id}`,
        category: 'doctor',
        title: `[Kaizen] Doctor check ${check.id} (${check.severity}) failed`,
        summary: `Checkout doctor check \`${check.id}\` reported a ${check.severity} failure.`,
        affectedFiles: ['scripts/doctor.ts'],
        evidence: clipEvidence([`${check.id} [${check.severity}]: ${check.detail ?? 'failed without detail'}`]),
        rationale: 'Doctor checks validate repo-local health invariants required for safe campaign execution.',
        failureScenario: 'Campaign runs on this checkout encounter misconfigured agents, hooks, or state guards.',
        fixDirection: `Run \`bun run doctor\` locally and resolve \`${check.id}\`.`,
        gain: check.severity === 'BLOCK' ? 8 : 5,
        effort: 3,
      });
    }
  }

  // 4. Multi-harness install/artifact parity
  const installPass = input.installVerify.filter((r) => r.status === 'PASS').length;
  const installPartial = input.installVerify.filter((r) => r.status === 'PARTIAL').length;
  const installFail = input.installVerify.filter((r) => r.status === 'FAIL').length;

  for (const row of input.installVerify) {
    if (row.status !== 'PASS') {
      const slug = row.platform.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      findings.push({
        key: `self-improve:install-verify:${slug}`,
        category: 'install-verify',
        title: `[Kaizen] Harness artifact parity ${row.status} for ${row.platform}`,
        summary: `\`install:verify\` reported \`${row.status}\` for ${row.platform}.`,
        affectedFiles: ['scripts/install-verify.ts', 'scripts/build.ts'],
        evidence: clipEvidence([`${row.platform}: ${row.status}${row.detail ? ` — ${row.detail}` : ''}`]),
        rationale: 'Blackhole promises first-class multi-harness parity across Cursor, Claude, and Codex artifacts.',
        failureScenario: `Users on ${row.platform} experience missing or broken plugin artifacts after install.`,
        fixDirection: `Run \`bun run build && bun run install:verify\` and restore missing ${row.platform} artifacts.`,
        gain: row.status === 'FAIL' ? 8 : 6,
        effort: 3,
      });
    }
  }

  // 5. Test-coverage & reliability self-audit
  const testCoverage: TestCoverageAuditResult = input.testCoverage ?? {
    scriptsTotal: 0,
    scriptsPaired: 0,
    pairingPct: 100,
    unpairedScripts: [],
    skippedTestsCount: 0,
    skippedTestEntries: [],
  };

  if (testCoverage.skippedTestsCount > 0) {
    findings.push({
      key: 'self-improve:reliability-skipped-tests',
      category: 'reliability',
      title: `[Kaizen] ${testCoverage.skippedTestsCount} skipped test(s) detected in scripts/`,
      summary: `Found ${testCoverage.skippedTestsCount} disabled \`.skip(\` test declaration(s) across \`scripts/**/*.test.ts\`.`,
      affectedFiles: testCoverage.skippedTestEntries
        .map((e) => e.split(':')[0])
        .filter((v, i, arr) => arr.indexOf(v) === i)
        .slice(0, 10),
      evidence: clipEvidence(testCoverage.skippedTestEntries),
      rationale: 'Skipped tests silently mask regressions and violate test-integrity guarantees (V-TEST-10).',
      failureScenario: 'Broken behavior ships to main unnoticed because its regression test is skipped.',
      fixDirection: 'Re-enable the skipped test(s) and fix the underlying flakiness or bug, or remove obsolete dead tests.',
      gain: 6,
      effort: 3,
    });
  }

  if (testCoverage.scriptsTotal > 0 && testCoverage.pairingPct < TEST_PAIRING_FLOOR_PCT) {
    findings.push({
      key: 'self-improve:coverage-test-pairing',
      category: 'test-coverage',
      title: `[Kaizen] Script test-pairing coverage dropped to ${testCoverage.pairingPct}% (<${TEST_PAIRING_FLOOR_PCT}% floor)`,
      summary: `${testCoverage.scriptsPaired}/${testCoverage.scriptsTotal} top-level \`scripts/*.ts\` files have paired \`*.test.ts\` suites (${testCoverage.unpairedScripts.length} unpaired).`,
      affectedFiles: testCoverage.unpairedScripts.slice(0, 10),
      evidence: clipEvidence(testCoverage.unpairedScripts.map((f) => `unpaired: ${f}`)),
      rationale: 'Paired unit tests keep blackhole CLI helpers and protocol scripts regression-tested across platforms.',
      failureScenario: 'Unpaired scripts accumulate silent behavioral drift and fail only when invoked in live campaigns.',
      fixDirection: 'Add focused unit tests (`<name>.test.ts`) for the highest-risk unpaired scripts listed above.',
      gain: 6,
      effort: 4,
    });
  }

  const signals: HealthSignals = {
    collected_at: now.toISOString(),
    build_ok: input.build.ok,
    dirty_build_files: input.build.dirtyFiles.length,
    verify_total: input.verify.length,
    verify_passed: input.verify.length - verifyFailed.length,
    verify_failed: verifyFailed.length,
    verify_advisories: verifyAdvisories.length,
    doctor_block_passed: doctorBlockPassed,
    doctor_block_failed: doctorBlockFailed,
    doctor_warn_failed: doctorWarnFailed,
    doctor_skipped_checks: doctorSkipped,
    install_verify_pass: installPass,
    install_verify_partial: installPartial,
    install_verify_fail: installFail,
    doc_debt: input.docHealth.doc_debt,
    doc_lifecycle_debt: input.docHealth.lifecycle_debt,
    test_scripts_total: testCoverage.scriptsTotal,
    test_scripts_paired: testCoverage.scriptsPaired,
    test_pairing_pct: testCoverage.pairingPct,
    skipped_tests_count: testCoverage.skippedTestsCount,
    open_issues_checked: 0,
    open_prs_checked: 0,
    actionable_findings: findings.length,
  };

  return { signals, findings };
}

/** Formats a `[Kaizen]` issue body following `src/references/hunt/filing.md` plus a dedup marker. */
export function formatKaizenIssueBody(
  finding: SelfImproveFinding,
  signals: HealthSignals,
  runUrl: string | null,
): string {
  const evidenceBlock = finding.evidence.length > 0 ? finding.evidence.join('\n') : '(no verbatim output captured)';
  const affectedList = finding.affectedFiles.map((f) => `- \`${f}\``).join('\n');
  const signalLines = [
    `- Collected at: \`${signals.collected_at}\``,
    `- Verify: \`${signals.verify_passed}/${signals.verify_total}\` passed (\`${signals.verify_failed}\` failed, \`${signals.verify_advisories}\` advisories)`,
    `- Build sync: \`${signals.build_ok ? 'ok' : 'failed'}\` (\`${signals.dirty_build_files}\` dirty build files)`,
    `- Install parity: \`${signals.install_verify_pass}\` PASS, \`${signals.install_verify_partial}\` PARTIAL, \`${signals.install_verify_fail}\` FAIL`,
    `- Doc health: \`doc_debt=${signals.doc_debt}\`, \`lifecycle_debt=${signals.doc_lifecycle_debt}\``,
    `- Test coverage & reliability: \`${signals.test_scripts_paired}/${signals.test_scripts_total}\` paired (\`${signals.test_pairing_pct}%\`), \`${signals.skipped_tests_count}\` skipped tests`,
  ];
  if (runUrl) signalLines.push(`- Audit run: ${runUrl}`);

  return [
    formatManagedKeyMarker(finding.key),
    '',
    '## Summary',
    finding.summary,
    '',
    '## Affected files',
    affectedList,
    '',
    '## Verbatim evidence',
    '```text',
    evidenceBlock,
    '```',
    '',
    '## Rationale',
    finding.rationale,
    '',
    '## Failure scenario',
    finding.failureScenario,
    '',
    '## Fix direction',
    finding.fixDirection,
    '',
    '## Health signals',
    ...signalLines,
    '',
    formatParetoLine({ gain: finding.gain, effort: finding.effort }),
  ].join('\n');
}

/** Formats the idempotent status comment updated in place when a finding remains open. */
export function formatStatusUpdateComment(
  finding: SelfImproveFinding,
  signals: HealthSignals,
  runUrl: string | null,
): string {
  const evidenceBlock = finding.evidence.length > 0 ? finding.evidence.join('\n') : '(no verbatim output captured)';
  return [
    STATUS_COMMENT_MARKER,
    `Autonomous self-audit still observes this finding as of \`${signals.collected_at}\`.`,
    runUrl ? `Latest run: ${runUrl}` : '',
    '',
    '```text',
    evidenceBlock,
    '```',
    '',
    `Health snapshot: verify \`${signals.verify_passed}/${signals.verify_total}\`, dirty build files \`${signals.dirty_build_files}\`, doc debt \`${signals.doc_debt}\` (lifecycle \`${signals.doc_lifecycle_debt}\`).`,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

const findExistingOpenIssue = (openIssues: ForgeIssue[], finding: SelfImproveFinding): ForgeIssue | undefined => {
  const byMarker = openIssues.find((issue) => parseManagedKey(issue.body) === finding.key);
  if (byMarker) return byMarker;
  const normalizedTitle = finding.title.trim().toLowerCase();
  return openIssues.find((issue) => issue.title.trim().toLowerCase() === normalizedTitle);
};

const CHECK_ID_RE = /\b(?:V|D)-[A-Z0-9]+-\d+\b/i;

/** Finds an open PR that already addresses `finding` by managed marker, title, or explicit check ID. */
export const findExistingOpenPr = (openPrs: ForgePr[], finding: SelfImproveFinding): ForgePr | undefined => {
  const byMarker = openPrs.find((pr) => parseManagedKey(pr.body ?? '') === finding.key);
  if (byMarker) return byMarker;

  const normalizedTitle = finding.title.trim().toLowerCase();
  const byTitle = openPrs.find((pr) => pr.title.trim().toLowerCase() === normalizedTitle);
  if (byTitle) return byTitle;

  const checkIdMatch = finding.key.match(CHECK_ID_RE) ?? finding.title.match(CHECK_ID_RE);
  if (checkIdMatch) {
    const escaped = checkIdMatch[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const idRe = new RegExp(`\\b${escaped}\\b`, 'i');
    return openPrs.find((pr) => idRe.test(pr.title) || idRe.test(pr.body ?? ''));
  }
  return undefined;
};

/** Reconciles findings against open forge issues & PRs with deduplication, Pareto floor, cap, and auto-close. */
export async function reconcileFindings(input: {
  findings: SelfImproveFinding[];
  signals: HealthSignals;
  openIssues: ForgeIssue[];
  openPrs?: ForgePr[];
  adapter?: Pick<ForgeAdapter, 'issueCreate' | 'issueClose' | 'issueComment' | 'upsertStateComment'>;
  dryRun: boolean;
  maxIssues: number;
  readyLabel?: string | null;
  runUrl: string | null;
}): Promise<ReconcileAction[]> {
  const actions: ReconcileAction[] = [];
  const activeKeys = new Set<string>();
  const openPrs = input.openPrs ?? [];
  const readyLabel = input.readyLabel === undefined ? DEFAULT_READY_LABEL : input.readyLabel;
  let createdCount = 0;

  // Sort highest Pareto priority first so --max-issues always files the highest-value findings.
  const ranked = [...input.findings].sort(
    (a, b) => paretoPriority(b.gain, b.effort) - paretoPriority(a.gain, a.effort),
  );

  for (const finding of ranked) {
    const priority = paretoPriority(finding.gain, finding.effort);
    activeKeys.add(finding.key);

    if (priority < PARETO_FILING_FLOOR) {
      actions.push({ action: 'skipped-below-floor', key: finding.key, title: finding.title, priority });
      continue;
    }

    const existing = findExistingOpenIssue(input.openIssues, finding);
    if (existing) {
      if (!input.dryRun && input.adapter) {
        const comment = formatStatusUpdateComment(finding, input.signals, input.runUrl);
        await input.adapter.upsertStateComment(existing.number, STATUS_COMMENT_MARKER, comment);
      }
      actions.push({ action: 'update', key: finding.key, title: finding.title, priority, number: existing.number });
      continue;
    }

    const existingPr = findExistingOpenPr(openPrs, finding);
    if (existingPr) {
      actions.push({
        action: 'skip-open-pr',
        key: finding.key,
        title: finding.title,
        priority,
        prNumber: existingPr.number,
      });
      continue;
    }

    if (createdCount >= input.maxIssues) {
      actions.push({ action: 'capped', key: finding.key, title: finding.title, priority });
      continue;
    }

    const labels = Array.from(
      new Set([DEFAULT_BACKLOG_LABEL, ...(readyLabel ? [readyLabel] : []), paretoLabel(priority)]),
    );
    createdCount++;
    if (!input.dryRun && input.adapter) {
      const body = formatKaizenIssueBody(finding, input.signals, input.runUrl);
      const created = await input.adapter.issueCreate({ title: finding.title, body, labels });
      actions.push({ action: 'create', key: finding.key, title: finding.title, priority, labels, number: created.number });
    } else {
      actions.push({ action: 'create', key: finding.key, title: finding.title, priority, labels });
    }
  }

  // Auto-close managed issues whose finding key is no longer present in this run.
  for (const issue of input.openIssues) {
    const managedKey = parseManagedKey(issue.body);
    if (!managedKey || activeKeys.has(managedKey)) continue;
    if (!input.dryRun && input.adapter) {
      const closeBody = [
        `Autonomous self-audit confirmed \`${managedKey}\` is resolved as of \`${input.signals.collected_at}\`.`,
        input.runUrl ? `Run: ${input.runUrl}` : '',
        'Closing automatically.',
      ]
        .filter(Boolean)
        .join('\n\n');
      await input.adapter.issueComment(issue.number, closeBody);
      await input.adapter.issueClose(issue.number, 'completed');
    }
    actions.push({ action: 'close', key: managedKey, title: issue.title, number: issue.number });
  }

  return actions;
}

const paretoBand = (priority: number): string => {
  if (priority >= 80) return 'top priority';
  if (priority >= 60) return 'strong candidate';
  if (priority >= 40) return 'moderate';
  if (priority >= PARETO_FILING_FLOOR) return 'borderline';
  return 'below floor';
};

export const computeHealthVerdict = (signals: HealthSignals): 'HEALTHY' | 'DEGRADED' | 'FAILING' => {
  if (
    !signals.build_ok ||
    signals.dirty_build_files > 0 ||
    signals.verify_failed > 0 ||
    signals.doctor_block_failed > 0 ||
    signals.install_verify_fail > 0
  ) {
    return 'FAILING';
  }
  return signals.actionable_findings > 0 ? 'DEGRADED' : 'HEALTHY';
};

/** Renders a concise Markdown report + reflection suitable for `$GITHUB_STEP_SUMMARY` or terminal output. */
export function formatMarkdownSummary(report: SelfImproveReport): string {
  const s = report.signals;
  const verdict = computeHealthVerdict(s);
  const lines = [
    `## Blackhole Autonomous Self-Improvement Audit${report.dry_run ? ' (Dry Run)' : ''}`,
    '',
    `- **Repository**: \`${report.repo}\``,
    `- **Verdict**: \`${verdict}\``,
    `- **Collected at**: \`${s.collected_at}\``,
    `- **Mode**: \`${report.dry_run ? 'dry-run' : 'live'}\`${report.offline ? ' (offline)' : ''}`,
    '',
    '### Measurable Health Signals',
    '',
    '| Signal | Value |',
    '|--------|-------|',
    `| Build sync | ${s.build_ok ? 'PASS' : 'FAIL'} (${s.dirty_build_files} dirty build files) |`,
    `| Verify checks | ${s.verify_passed}/${s.verify_total} passed (${s.verify_failed} failed, ${s.verify_advisories} advisories) |`,
    `| Doctor checks | ${s.doctor_block_passed} BLOCK passed, ${s.doctor_block_failed} BLOCK failed, ${s.doctor_warn_failed} WARN failed |`,
    `| Install parity | ${s.install_verify_pass} PASS, ${s.install_verify_partial} PARTIAL, ${s.install_verify_fail} FAIL |`,
    `| Doc health | doc_debt=${s.doc_debt}, lifecycle_debt=${s.doc_lifecycle_debt} |`,
    `| Test pairing & reliability | ${s.test_scripts_paired}/${s.test_scripts_total} paired (${s.test_pairing_pct}%), ${s.skipped_tests_count} skipped tests |`,
    `| Deduplication scope | ${s.open_issues_checked} open issues, ${s.open_prs_checked} open PRs |`,
    `| Actionable findings | ${s.actionable_findings} |`,
    '',
    '### Issue Reconciliation Actions',
    '',
  ];

  if (report.actions.length === 0) {
    lines.push('No actionable gaps or drift detected; no issue changes required.');
  } else {
    for (const a of report.actions) {
      if (a.action === 'create') {
        const ref = a.number ? ` (#${a.number})` : '';
        lines.push(`- **CREATE**${ref}: ${a.title} (\`${a.key}\`, priority=${a.priority}, labels=${a.labels.join(', ')})`);
      } else if (a.action === 'update') {
        lines.push(`- **UPDATE** (#${a.number}): ${a.title} (\`${a.key}\`, priority=${a.priority})`);
      } else if (a.action === 'skip-open-pr') {
        lines.push(`- **SKIP-OPEN-PR** (PR #${a.prNumber}): ${a.title} (\`${a.key}\`, priority=${a.priority})`);
      } else if (a.action === 'close') {
        lines.push(`- **CLOSE** (#${a.number}): ${a.title} (\`${a.key}\`)`);
      } else if (a.action === 'capped') {
        lines.push(`- **CAPPED**: ${a.title} (\`${a.key}\`, priority=${a.priority})`);
      } else {
        lines.push(`- **SKIPPED (<${PARETO_FILING_FLOOR})**: ${a.title} (\`${a.key}\`, priority=${a.priority})`);
      }
    }
  }

  const counts = {
    create: report.actions.filter((a) => a.action === 'create').length,
    update: report.actions.filter((a) => a.action === 'update').length,
    skipOpenPr: report.actions.filter((a) => a.action === 'skip-open-pr').length,
    capped: report.actions.filter((a) => a.action === 'capped').length,
    belowFloor: report.actions.filter((a) => a.action === 'skipped-below-floor').length,
    close: report.actions.filter((a) => a.action === 'close').length,
  };

  lines.push('', '### Reflection & Next Priorities', '');
  lines.push(
    `- **Action summary**: ${counts.create} created, ${counts.update} updated, ${counts.skipOpenPr} deduped by open PR, ${counts.capped} capped, ${counts.belowFloor} below floor, ${counts.close} auto-closed.`,
  );

  if (report.findings.length === 0) {
    lines.push('- **Next focus**: All self-audit checks are green. Maintain harness parity and test-pairing coverage on upcoming PRs.');
  } else {
    const topFindings = [...report.findings]
      .sort((a, b) => paretoPriority(b.gain, b.effort) - paretoPriority(a.gain, a.effort))
      .slice(0, 3);
    lines.push('- **Top ranked priorities**:');
    for (const f of topFindings) {
      const p = paretoPriority(f.gain, f.effort);
      lines.push(`  1. \`${f.category}\` — ${f.title} (Priority \`${p}\`, ${paretoBand(p)})`);
    }
    lines.push(`- **Next focus**: Prioritize \`${topFindings[0].category}\` (\`${topFindings[0].key}\`) first — ${topFindings[0].fixDirection}`);
  }

  return `${lines.join('\n')}\n`;
}

export const defaultCollectors = (): AuditCollectors => ({
  runBuild: (repoRoot: string): BuildAuditResult => {
    const build = spawnSync('bun', ['run', 'build'], { cwd: repoRoot, encoding: 'utf-8' });
    const output = `${build.stdout ?? ''}${build.stderr ?? ''}`.trim();
    if (build.status !== 0) return { ok: false, output, dirtyFiles: [] };
    const status = spawnSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf-8' });
    const dirtyFiles = detectBuildOutputDrift(status.stdout ?? '');
    return { ok: true, output, dirtyFiles };
  },
  runVerify: async (): Promise<VerifyCheckResult[]> => {
    const prev = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      return await runVerifyChecks();
    } finally {
      if (prev === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = prev;
    }
  },
  runDoctor: (repoRoot: string): DoctorCheck[] => {
    const prev = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      return runDoctorChecks(repoRoot);
    } finally {
      if (prev === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = prev;
    }
  },
  runInstallVerify: (repoRoot: string): InstallCheck[] => [
    checkCursorRow(repoRoot),
    checkClaudeRow(repoRoot),
    checkCodexRow(repoRoot),
  ],
  runDocHealth: (repoRoot: string, now: Date): DocHealthSignal =>
    computeDocHealthSignal(path.join(repoRoot, 'documentation'), now),
  runTestCoverage: (repoRoot: string): TestCoverageAuditResult => collectTestCoverageAudit(repoRoot),
});

export type RunSelfImproveOptions = {
  repo: string;
  repoRoot: string;
  dryRun: boolean;
  offline: boolean;
  maxIssues: number;
  readyLabel?: string | null;
  runUrl?: string | null;
  now?: Date;
  collectors?: AuditCollectors;
  adapter?: Pick<ForgeAdapter, 'issueList' | 'issueCreate' | 'issueClose' | 'issueComment' | 'upsertStateComment'> &
    Partial<Pick<ForgeAdapter, 'prList'>>;
};

/** Executes the full self-improvement audit and reconciles issues against the forge. */
export async function runSelfImproveLoop(opts: RunSelfImproveOptions): Promise<SelfImproveReport> {
  const now = opts.now ?? new Date();
  const collectors = opts.collectors ?? defaultCollectors();
  const build = collectors.runBuild(opts.repoRoot);
  const verify = await collectors.runVerify();
  const doctor = collectors.runDoctor(opts.repoRoot);
  const installVerify = collectors.runInstallVerify(opts.repoRoot);
  const docHealth = collectors.runDocHealth(opts.repoRoot, now);
  const testCoverage = collectors.runTestCoverage(opts.repoRoot);
  const hasCampaignConfig = fs.existsSync(path.join(opts.repoRoot, '.blackhole', 'config.json'));

  const { signals, findings } = evaluateAuditSnapshot({
    build,
    verify,
    doctor,
    installVerify,
    docHealth,
    testCoverage,
    hasCampaignConfig,
    now,
  });

  const adapter = opts.offline
    ? undefined
    : opts.adapter ?? createForgeAdapter({ repo: opts.repo, forge: 'github' });
  const openIssues = adapter
    ? await adapter.issueList({ state: 'open', limit: ISSUE_LIST_LIMIT })
    : [];
  const openPrs = adapter?.prList
    ? await adapter.prList({ state: 'open', limit: PR_LIST_LIMIT })
    : [];

  signals.open_issues_checked = openIssues.length;
  signals.open_prs_checked = openPrs.length;

  const runUrl = opts.runUrl ?? null;
  const actions = await reconcileFindings({
    findings,
    signals,
    openIssues,
    openPrs,
    adapter,
    dryRun: opts.dryRun,
    maxIssues: opts.maxIssues,
    readyLabel: opts.readyLabel,
    runUrl,
  });

  return {
    repo: opts.repo,
    dry_run: opts.dryRun,
    offline: opts.offline,
    run_url: runUrl,
    signals,
    findings,
    actions,
  };
}

const resolveRunUrl = (env: NodeJS.ProcessEnv = process.env): string | null => {
  if (!env.GITHUB_SERVER_URL || !env.GITHUB_REPOSITORY || !env.GITHUB_RUN_ID) return null;
  return `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
};

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, [
    'repo',
    'repo-root',
    'dry-run',
    'offline',
    'max-issues',
    'ready-label',
    'no-ready-label',
    'json',
    'summary-file',
  ]);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${USAGE}`);
    process.exit(2);
  }

  const maxIssuesRaw = flags['max-issues'];
  let maxIssues = DEFAULT_MAX_ISSUES;
  if (maxIssuesRaw !== undefined) {
    const parsed = typeof maxIssuesRaw === 'string' ? Number(maxIssuesRaw) : NaN;
    if (!Number.isInteger(parsed) || parsed < 0) {
      console.error(`--max-issues must be a non-negative integer, got: ${String(maxIssuesRaw)}\n${USAGE}`);
      process.exit(2);
    }
    maxIssues = parsed;
  }

  const repoRaw =
    typeof flags.repo === 'string'
      ? flags.repo
      : process.env.GITHUB_REPOSITORY || projectIdentity.repository;
  const repo = normalizeRepoSlug(repoRaw);
  const repoRoot = path.resolve(
    typeof flags['repo-root'] === 'string' ? flags['repo-root'] : path.resolve(import.meta.dirname, '..'),
  );
  const dryRun = flags['dry-run'] === true;
  const offline = flags.offline === true;
  const readyLabel =
    flags['no-ready-label'] === true
      ? null
      : typeof flags['ready-label'] === 'string'
        ? flags['ready-label'].trim() || null
        : DEFAULT_READY_LABEL;
  const jsonOutput = flags.json === true;
  const summaryFile = typeof flags['summary-file'] === 'string' ? flags['summary-file'] : null;

  const report = await runSelfImproveLoop({
    repo,
    repoRoot,
    dryRun,
    offline,
    maxIssues,
    readyLabel,
    runUrl: resolveRunUrl(),
  });

  const markdown = formatMarkdownSummary(report);
  if (summaryFile) {
    fs.appendFileSync(summaryFile, `${markdown}\n`);
  }

  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    process.stdout.write(markdown);
  }
}

if (import.meta.main) {
  await main();
}
