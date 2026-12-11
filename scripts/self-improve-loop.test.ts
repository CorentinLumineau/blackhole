import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { ForgeIssue, ForgePr } from './lib/forge-adapter/types.ts';
import { parseParetoLine } from './lib/pareto.ts';
import {
  collectTestCoverageAudit,
  computeHealthVerdict,
  DEFAULT_BACKLOG_LABEL,
  DEFAULT_READY_LABEL,
  evaluateAuditSnapshot,
  extractHighPressureContentGateEntries,
  findExistingOpenPr,
  formatKaizenIssueBody,
  formatManagedKeyMarker,
  formatMarkdownSummary,
  formatStatusUpdateComment,
  normalizeRepoSlug,
  parseManagedKey,
  reconcileFindings,
  runSelfImproveLoop,
  STATUS_COMMENT_MARKER,
  type AuditCollectors,
  type BuildAuditResult,
  type SelfImproveFinding,
  type TestCoverageAuditResult,
} from './self-improve-loop.ts';
import type { DocHealthSignal } from './doc-health-signal.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const FIXED_NOW = new Date('2026-12-11T07:23:00.000Z');

const cleanDocHealth = (): DocHealthSignal => ({
  version: 1,
  refreshed_at: FIXED_NOW.toISOString(),
  doc_debt: 'no',
  detail: null,
  decision_log_silent_prs: 0,
  lifecycle_debt: 0,
  doc_contract: { source: 'default', path: null, schema_version: 1, fellBackBecause: null },
  doc_contract_hash: 'abc123',
});

const cleanBuild = (): BuildAuditResult => ({ ok: true, output: '', dirtyFiles: [] });

const cleanTestCoverage = (): TestCoverageAuditResult => ({
  scriptsTotal: 100,
  scriptsPaired: 90,
  pairingPct: 90,
  unpairedScripts: [],
  skippedTestsCount: 0,
  skippedTestEntries: [],
});

const makePr = (overrides: Partial<ForgePr> & { number: number; title: string }): ForgePr => ({
  body: '',
  headRefName: `fix/pr-${overrides.number}`,
  state: 'OPEN',
  mergedAt: null,
  ...overrides,
});

const makeIssue = (overrides: Partial<ForgeIssue> & { number: number; title: string }): ForgeIssue => ({
  body: '',
  labels: [{ name: DEFAULT_BACKLOG_LABEL }],
  milestone: null,
  state: 'OPEN',
  ...overrides,
});

const makeFinding = (overrides: Partial<SelfImproveFinding> = {}): SelfImproveFinding => ({
  key: 'self-improve:verify-fail:V-CODEX-02',
  category: 'verify',
  title: '[Kaizen] Verify check V-CODEX-02 failing on main',
  summary: 'Check V-CODEX-02 failed.',
  affectedFiles: ['scripts/checks/codex-build.check.ts'],
  evidence: ['V-CODEX-02: missing .codex-plugin/plugin.json'],
  rationale: 'Codex parity must remain intact.',
  failureScenario: 'Codex users get broken manifests.',
  fixDirection: 'Run bun run build and verify.',
  gain: 8,
  effort: 3,
  ...overrides,
});

describe('slug and managed marker helpers', () => {
  test('normalizeRepoSlug strips GitHub URL prefix, .git suffix, and trailing slash', () => {
    expect(normalizeRepoSlug('https://github.com/CorentinLumineau/blackhole.git')).toBe('CorentinLumineau/blackhole');
    expect(normalizeRepoSlug('https://github.com/CorentinLumineau/blackhole/')).toBe('CorentinLumineau/blackhole');
    expect(normalizeRepoSlug('CorentinLumineau/blackhole')).toBe('CorentinLumineau/blackhole');
  });

  test('formatManagedKeyMarker and parseManagedKey round-trip cleanly', () => {
    const marker = formatManagedKeyMarker('self-improve:build-drift');
    expect(parseManagedKey(`${marker}\n\n## Summary\nHello`)).toBe('self-improve:build-drift');
    expect(parseManagedKey('No marker here')).toBeNull();
    expect(parseManagedKey('<!-- blackhole-self-improve:key= -->')).toBeNull();
  });

  test('extractHighPressureContentGateEntries filters entries at or above threshold', () => {
    const detail = [
      'src/agents/coordinator.md — ## Role: 184/186 LOC (99% of section budget)',
      'src/agents/router.md — whole file: 285/323 LOC (88% of file budget)',
      'scripts/checks/agents.check.ts — whole file: 218/218 LOC (100% of file budget)',
    ].join('; ');
    expect(extractHighPressureContentGateEntries(detail, 98)).toEqual([
      'src/agents/coordinator.md — ## Role: 184/186 LOC (99% of section budget)',
      'scripts/checks/agents.check.ts — whole file: 218/218 LOC (100% of file budget)',
    ]);
  });
});

describe('evaluateAuditSnapshot', () => {
  test('healthy snapshot yields zero findings and skips expected D-CONFIG-01 and D-VERIFY-01', () => {
    const { signals, findings } = evaluateAuditSnapshot({
      build: cleanBuild(),
      verify: [
        { id: 'V-BUILD-01', ok: true },
        { id: 'V-MPARITY-01', ok: true },
      ],
      doctor: [
        { id: 'D-VERIFY-01', severity: 'BLOCK', ok: true },
        { id: 'D-CONFIG-01', severity: 'BLOCK', ok: false, detail: 'config.json not found' },
        { id: 'D-AGENTS-01', severity: 'BLOCK', ok: true },
        { id: 'D-SKILL-01', severity: 'WARN', ok: true },
      ],
      installVerify: [
        { platform: 'Cursor', status: 'PASS' },
        { platform: 'Claude', status: 'PASS' },
        { platform: 'Codex', status: 'PASS' },
      ],
      docHealth: cleanDocHealth(),
      hasCampaignConfig: false,
      now: FIXED_NOW,
    });

    expect(findings).toEqual([]);
    expect(signals.build_ok).toBe(true);
    expect(signals.verify_passed).toBe(2);
    expect(signals.verify_failed).toBe(0);
    expect(signals.doctor_block_passed).toBe(1);
    expect(signals.doctor_block_failed).toBe(0);
    expect(signals.doctor_skipped_checks).toEqual(['D-VERIFY-01', 'D-CONFIG-01']);
    expect(signals.install_verify_pass).toBe(3);
    expect(signals.actionable_findings).toBe(0);
  });

  test('detects build drift, verify failures, kaizen advisories, doctor failures, and install parity drift', () => {
    const { signals, findings } = evaluateAuditSnapshot({
      build: { ok: true, output: '', dirtyFiles: [' M .cursor/agents/orchestrator.md', ' M codex-marketplace.json'] },
      verify: [
        { id: 'V-MPARITY-01', ok: false, detail: 'missing mirror in codex-skills' },
        { id: 'V-WATCH-01', ok: true, detail: 'ADR-007 — src/references/implementer-schemas.md: measured 194, exceeds 80-LOC' },
        { id: 'V-CONTENTGATE-02', ok: true, detail: 'scripts/checks/agents.check.ts — whole file: 218/218 LOC (100% of file budget)' },
        { id: 'V-DOCHEALTH-03', ok: true, detail: 'INDEX.md row count 635 exceeds 200' },
      ],
      doctor: [
        { id: 'D-AGENTS-01', severity: 'BLOCK', ok: false, detail: 'missing agent file' },
        { id: 'D-SKILL-01', severity: 'WARN', ok: false, detail: 'stale skill' },
      ],
      installVerify: [
        { platform: 'Cursor', status: 'PASS' },
        { platform: 'Claude', status: 'PARTIAL', detail: 'missing marketplace.json' },
        { platform: 'Codex', status: 'FAIL', detail: 'no Codex artifacts committed' },
      ],
      docHealth: { ...cleanDocHealth(), doc_debt: 'yes', lifecycle_debt: 3 },
      hasCampaignConfig: false,
      now: FIXED_NOW,
    });

    const keys = findings.map((f) => f.key);
    expect(keys).toEqual([
      'self-improve:build-drift',
      'self-improve:verify-fail:V-MPARITY-01',
      'self-improve:kaizen-adr-watch',
      'self-improve:kaizen-content-gate-pressure',
      'self-improve:kaizen-doc-health',
      'self-improve:doctor:D-AGENTS-01',
      'self-improve:doctor:D-SKILL-01',
      'self-improve:install-verify:claude',
      'self-improve:install-verify:codex',
    ]);
    expect(signals.dirty_build_files).toBe(2);
    expect(signals.verify_failed).toBe(1);
    expect(signals.verify_advisories).toBe(3);
    expect(signals.doctor_block_failed).toBe(1);
    expect(signals.doctor_warn_failed).toBe(1);
    expect(signals.install_verify_partial).toBe(1);
    expect(signals.install_verify_fail).toBe(1);
    expect(signals.doc_debt).toBe('yes');
    expect(signals.doc_lifecycle_debt).toBe(3);
  });

  test('reports build failure separately from dirty build files', () => {
    const { findings } = evaluateAuditSnapshot({
      build: { ok: false, output: 'SyntaxError in build.ts', dirtyFiles: [] },
      verify: [],
      doctor: [],
      installVerify: [],
      docHealth: cleanDocHealth(),
      hasCampaignConfig: false,
      now: FIXED_NOW,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].key).toBe('self-improve:build-failure');
    expect(findings[0].title.startsWith('[Kaizen] ')).toBe(true);
  });

  test('detects skipped tests and test-pairing coverage below floor', () => {
    const { signals, findings } = evaluateAuditSnapshot({
      build: cleanBuild(),
      verify: [],
      doctor: [],
      installVerify: [],
      docHealth: cleanDocHealth(),
      testCoverage: {
        scriptsTotal: 20,
        scriptsPaired: 14,
        pairingPct: 70,
        unpairedScripts: ['scripts/a.ts', 'scripts/b.ts'],
        skippedTestsCount: 2,
        skippedTestEntries: ['scripts/foo.test.ts:10: test.skip("flaky", () => {})'],
      },
      hasCampaignConfig: false,
      now: FIXED_NOW,
    });

    expect(findings.map((f) => f.key)).toEqual([
      'self-improve:reliability-skipped-tests',
      'self-improve:coverage-test-pairing',
    ]);
    expect(signals.test_pairing_pct).toBe(70);
    expect(signals.skipped_tests_count).toBe(2);
    expect(computeHealthVerdict(signals)).toBe('DEGRADED');
  });

  test('collectTestCoverageAudit inspects live scripts/ directory cleanly', () => {
    const live = collectTestCoverageAudit(REPO_ROOT);
    expect(live.scriptsTotal).toBeGreaterThan(50);
    expect(live.scriptsPaired).toBeGreaterThan(0);
    expect(live.pairingPct).toBeGreaterThanOrEqual(80);
    expect(live.skippedTestsCount).toBe(0);
  });
});

describe('issue body and status comment formatting', () => {
  test('formatKaizenIssueBody includes filing.md sections, managed marker, and valid Pareto footer', () => {
    const finding = makeFinding();
    const { signals } = evaluateAuditSnapshot({
      build: cleanBuild(),
      verify: [{ id: 'V-CODEX-02', ok: false, detail: 'missing' }],
      doctor: [],
      installVerify: [],
      docHealth: cleanDocHealth(),
      hasCampaignConfig: false,
      now: FIXED_NOW,
    });
    const body = formatKaizenIssueBody(finding, signals, 'https://github.com/CorentinLumineau/blackhole/actions/runs/99');

    expect(parseManagedKey(body)).toBe(finding.key);
    expect(body).toContain('## Summary');
    expect(body).toContain('## Affected files');
    expect(body).toContain('## Verbatim evidence');
    expect(body).toContain('## Rationale');
    expect(body).toContain('## Failure scenario');
    expect(body).toContain('## Fix direction');
    expect(body).toContain('## Health signals');
    expect(body).toContain('actions/runs/99');
    expect(parseParetoLine(body)).toEqual({ gain: 8, effort: 3, priority: 64 });
  });

  test('formatStatusUpdateComment embeds the idempotent status marker', () => {
    const finding = makeFinding();
    const { signals } = evaluateAuditSnapshot({
      build: cleanBuild(),
      verify: [],
      doctor: [],
      installVerify: [],
      docHealth: cleanDocHealth(),
      hasCampaignConfig: false,
      now: FIXED_NOW,
    });
    const comment = formatStatusUpdateComment(finding, signals, null);
    expect(comment.startsWith(STATUS_COMMENT_MARKER)).toBe(true);
    expect(comment).toContain('V-CODEX-02: missing .codex-plugin/plugin.json');
  });
});

describe('reconcileFindings', () => {
  const baseSignals = evaluateAuditSnapshot({
    build: cleanBuild(),
    verify: [],
    doctor: [],
    installVerify: [],
    docHealth: cleanDocHealth(),
    hasCampaignConfig: false,
    now: FIXED_NOW,
  }).signals;

  test('deduplicates by marker and title, enforces cap and Pareto floor, and auto-closes resolved managed issues', async () => {
    const calls: string[] = [];
    let nextNumber = 200;
    const fakeAdapter = {
      issueCreate: async (params: { title: string; body: string; labels?: string[] }) => {
        calls.push(`create:${params.title}:${(params.labels ?? []).join(',')}`);
        return makeIssue({ number: nextNumber++, title: params.title, body: params.body });
      },
      upsertStateComment: async (issue: number, marker: string) => {
        calls.push(`upsert:${issue}:${marker}`);
        return 'updated' as const;
      },
      issueComment: async (issue: number) => {
        calls.push(`comment:${issue}`);
      },
      issueClose: async (issue: number, reason: 'completed' | 'not_planned' | 'duplicate') => {
        calls.push(`close:${issue}:${reason}`);
      },
    };

    const findings: SelfImproveFinding[] = [
      // Matched by marker on #101 -> update
      makeFinding({ key: 'self-improve:existing-marker', title: '[Kaizen] Existing by marker', gain: 7, effort: 3 }),
      // Matched by title (case-insensitive) on #102 -> update
      makeFinding({ key: 'self-improve:existing-title', title: '[Kaizen] Existing By Title', gain: 7, effort: 3 }),
      // Highest priority new -> create (cap=1)
      makeFinding({ key: 'self-improve:new-high', title: '[Kaizen] New high priority', gain: 9, effort: 2 }),
      // Lower priority new -> capped
      makeFinding({ key: 'self-improve:new-low', title: '[Kaizen] New lower priority', gain: 5, effort: 4 }),
      // Below V-PARETO-03 floor (2 * (11 - 8) = 6 < 30) -> skipped
      makeFinding({ key: 'self-improve:too-low', title: '[Kaizen] Below floor', gain: 2, effort: 8 }),
    ];

    const openIssues: ForgeIssue[] = [
      makeIssue({ number: 101, title: '[Kaizen] Old title', body: formatManagedKeyMarker('self-improve:existing-marker') }),
      makeIssue({ number: 102, title: '[kaizen] existing by title', body: 'Manual body without marker' }),
      // Managed issue whose key is resolved -> close
      makeIssue({ number: 103, title: '[Kaizen] Resolved drift', body: formatManagedKeyMarker('self-improve:resolved-key') }),
      // Unmanaged open issue -> untouched
      makeIssue({ number: 104, title: '[Kaizen] Human-filed issue', body: 'No marker' }),
    ];

    const actions = await reconcileFindings({
      findings,
      signals: baseSignals,
      openIssues,
      adapter: fakeAdapter,
      dryRun: false,
      maxIssues: 1,
      runUrl: 'https://github.com/CorentinLumineau/blackhole/actions/runs/42',
    });

    expect(actions).toEqual([
      {
        action: 'create',
        key: 'self-improve:new-high',
        title: '[Kaizen] New high priority',
        priority: 81,
        labels: [DEFAULT_BACKLOG_LABEL, DEFAULT_READY_LABEL, 'pareto:P1'],
        number: 200,
      },
      { action: 'update', key: 'self-improve:existing-marker', title: '[Kaizen] Existing by marker', priority: 56, number: 101 },
      { action: 'update', key: 'self-improve:existing-title', title: '[Kaizen] Existing By Title', priority: 56, number: 102 },
      { action: 'capped', key: 'self-improve:new-low', title: '[Kaizen] New lower priority', priority: 35 },
      { action: 'skipped-below-floor', key: 'self-improve:too-low', title: '[Kaizen] Below floor', priority: 6 },
      { action: 'close', key: 'self-improve:resolved-key', title: '[Kaizen] Resolved drift', number: 103 },
    ]);

    expect(calls).toEqual([
      'create:[Kaizen] New high priority:blackhole/backlog,ready,pareto:P1',
      `upsert:101:${STATUS_COMMENT_MARKER}`,
      `upsert:102:${STATUS_COMMENT_MARKER}`,
      'comment:103',
      'close:103:completed',
    ]);
  });

  test('deduplicates against open PRs by marker, title, or check ID and supports readyLabel: null', async () => {
    const openPrs: ForgePr[] = [
      makePr({ number: 301, title: 'fix: resolve V-CODEX-02 manifest drift' }),
      makePr({ number: 302, title: 'chore: sync build', body: formatManagedKeyMarker('self-improve:build-drift') }),
    ];

    const fByCheckId = makeFinding({ key: 'self-improve:verify-fail:V-CODEX-02' });
    const fByMarker = makeFinding({ key: 'self-improve:build-drift', title: '[Kaizen] Build drift' });
    const fNew = makeFinding({ key: 'self-improve:fresh', title: '[Kaizen] Fresh finding', gain: 7, effort: 3 });

    expect(findExistingOpenPr(openPrs, fByCheckId)?.number).toBe(301);
    expect(findExistingOpenPr(openPrs, fByMarker)?.number).toBe(302);
    expect(findExistingOpenPr(openPrs, fNew)).toBeUndefined();

    const actions = await reconcileFindings({
      findings: [fByCheckId, fByMarker, fNew],
      signals: baseSignals,
      openIssues: [],
      openPrs,
      dryRun: true,
      maxIssues: 5,
      readyLabel: null,
      runUrl: null,
    });

    expect(actions).toEqual([
      { action: 'skip-open-pr', key: 'self-improve:verify-fail:V-CODEX-02', title: fByCheckId.title, priority: 64, prNumber: 301 },
      { action: 'skip-open-pr', key: 'self-improve:build-drift', title: fByMarker.title, priority: 64, prNumber: 302 },
      { action: 'create', key: 'self-improve:fresh', title: fNew.title, priority: 56, labels: [DEFAULT_BACKLOG_LABEL, 'pareto:P2'] },
    ]);
  });

  test('dryRun plans actions without calling any write method on the adapter', async () => {
    let writeCount = 0;
    const fakeAdapter = {
      issueCreate: async () => {
        writeCount++;
        return makeIssue({ number: 999, title: 'nope' });
      },
      upsertStateComment: async () => {
        writeCount++;
        return 'created' as const;
      },
      issueComment: async () => {
        writeCount++;
      },
      issueClose: async () => {
        writeCount++;
      },
    };

    const actions = await reconcileFindings({
      findings: [makeFinding({ key: 'self-improve:new-one' })],
      signals: baseSignals,
      openIssues: [makeIssue({ number: 50, title: '[Kaizen] Old', body: formatManagedKeyMarker('self-improve:old') })],
      adapter: fakeAdapter,
      dryRun: true,
      maxIssues: 5,
      runUrl: null,
    });

    expect(writeCount).toBe(0);
    expect(actions.map((a) => a.action)).toEqual(['create', 'close']);
  });
});

describe('runSelfImproveLoop and markdown summary', () => {
  test('executes end-to-end with injected collectors in offline dry-run mode', async () => {
    const collectors: AuditCollectors = {
      runBuild: () => cleanBuild(),
      runVerify: async () => [{ id: 'V-BUILD-01', ok: true }],
      runDoctor: () => [{ id: 'D-AGENTS-01', severity: 'BLOCK', ok: true }],
      runInstallVerify: () => [{ platform: 'Cursor', status: 'PASS' }],
      runDocHealth: () => cleanDocHealth(),
      runTestCoverage: () => cleanTestCoverage(),
    };

    const report = await runSelfImproveLoop({
      repo: 'CorentinLumineau/blackhole',
      repoRoot: REPO_ROOT,
      dryRun: true,
      offline: true,
      maxIssues: 5,
      now: FIXED_NOW,
      collectors,
    });

    expect(report.signals.actionable_findings).toBe(0);
    expect(report.actions).toEqual([]);
    const md = formatMarkdownSummary(report);
    expect(md).toContain('(Dry Run)');
    expect(md).toContain('**Verdict**: `HEALTHY`');
    expect(md).toContain('No actionable gaps or drift detected');
    expect(md).toContain('### Reflection & Next Priorities');
  });

  test('CLI rejects unknown flags and invalid --max-issues with exit code 2', () => {
    const unknown = spawnSync('bun', ['run', 'scripts/self-improve-loop.ts', '--bogus'], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('Unknown flag(s): --bogus');

    const badMax = spawnSync('bun', ['run', 'scripts/self-improve-loop.ts', '--max-issues', '-1'], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    });
    expect(badMax.status).toBe(2);
    expect(badMax.stderr).toContain('--max-issues must be a non-negative integer');
  });
});

describe('.github/workflows/self-improve.yml contract', () => {
  const workflowPath = path.join(REPO_ROOT, '.github', 'workflows', 'self-improve.yml');
  const yaml = fs.readFileSync(workflowPath, 'utf-8');

  test('declares schedule + workflow_dispatch with dry_run and max_issues inputs', () => {
    expect(yaml).toContain('schedule:');
    expect(yaml).toContain('cron:');
    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('dry_run:');
    expect(yaml).toContain('max_issues:');
  });

  test('enforces least-privilege permissions, pinned checkout SHA, kill switch, and concurrency', () => {
    expect(yaml).toContain('permissions: {}');
    expect(yaml).toContain('contents: read');
    expect(yaml).toContain('issues: write');
    expect(yaml).toContain('pull-requests: read');
    expect(yaml).not.toContain('contents: write');
    expect(yaml).not.toContain('pull-requests: write');
    expect(yaml).toContain('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
    expect(yaml).toContain('persist-credentials: false');
    expect(yaml).toContain('SELF_IMPROVE_ENABLED');
    expect(yaml).toContain('group: self-improve');
    expect(yaml).toContain('cancel-in-progress: false');
    expect(yaml).toContain('timeout-minutes:');
  });

  test('is 100% self-contained with zero dependency on monorepo or any consumer repo', () => {
    const files = [
      path.join(REPO_ROOT, 'scripts', 'self-improve-loop.ts'),
      path.join(REPO_ROOT, '.github', 'workflows', 'self-improve.yml'),
      path.join(REPO_ROOT, 'documentation', 'runbooks', 'self-improvement-loop.md'),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf-8').toLowerCase();
      expect(content).not.toContain('monorepo');
    }
  });
});
