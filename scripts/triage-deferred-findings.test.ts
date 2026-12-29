import { afterEach, beforeEach, describe, expect, test, spyOn } from 'bun:test';
import type { ForgeIssue } from './lib/forge-adapter/types.ts';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import * as forgeCli from './lib/forge-adapter/cli.ts';
import { findLedgerSchemaDrift } from './checks/ledger-schema.check.ts';
import { planRecordReview } from './lib/record-review.ts';
import {
  classifyDeferredFinding,
  fetchUntrackedIssue,
  installTriagedLedger,
  manualTriageBatch,
  reconcileLedgerFromQueue,
  reconcileOpenFindings,
  resolveClosureInfo,
  resolveOnlineRepo,
  runPatternMode,
  triageFindings,
  type FetchedIssue,
  type LedgerFinding,
  type QueueIssues,
} from './triage-deferred-findings.ts';

// Issue #809 — one-time triage of the existing `deferred` backlog whose `deferred_to_issue`
// target has closed with no `reconciled_at` recorded. Pure-function tests only: this script is
// deliberately never run against the live ledger by the implementer (single-writer invariant,
// `blackhole-state.md`) — the orchestrator runs it post-merge as a separate step. Fixture-only
// coverage here proves the classification/write-shape logic without touching live campaign state.

const finding = (overrides: Partial<LedgerFinding>): LedgerFinding => ({
  id: 'F-00001',
  vcode: 'V-CONTENTGATE-01',
  file: 'scripts/checks/plan-quality-gate.check.ts',
  status: 'deferred',
  deferred_to_issue: 545,
  ...overrides,
});

describe('resolveClosureInfo (pure)', () => {
  test('target present in queueIssues with status merged resolves tracked+closed, carrying its title', () => {
    const queueIssues: QueueIssues = { '545': { status: 'merged', title: 'Fix ceiling exhaustion' } };
    expect(resolveClosureInfo(545, queueIssues, () => null)).toEqual({
      kind: 'tracked',
      closed: true,
      merged: true,
      title: 'Fix ceiling exhaustion',
    });
  });

  test('target present in queueIssues with status ready resolves tracked+open — no gh call made', () => {
    let called = false;
    const queueIssues: QueueIssues = { '305': { status: 'ready' } };
    const result = resolveClosureInfo(305, queueIssues, () => {
      called = true;
      return null;
    });
    expect(result).toEqual({ kind: 'tracked', closed: false, merged: false, title: undefined });
    expect(called).toBe(false);
  });

  test('target absent from queueIssues falls back to the fetch function — untracked+closed', () => {
    const fetched: FetchedIssue = { state: 'CLOSED', title: 'Some title', body: 'Some body' };
    const result = resolveClosureInfo(624, {}, () => fetched);
    expect(result).toEqual({ kind: 'untracked', closed: true, title: 'Some title', body: 'Some body' });
  });

  test('target absent from queueIssues and fetch fails resolves unreachable', () => {
    expect(resolveClosureInfo(624, {}, () => null)).toEqual({ kind: 'unreachable' });
  });
});

describe('classifyDeferredFinding (pure)', () => {
  test('unreachable closure yields outcome unreachable', () => {
    expect(classifyDeferredFinding(finding({}), { kind: 'unreachable' })).toEqual({ outcome: 'unreachable' });
  });

  test('target still open yields outcome still-open, regardless of tracked/untracked', () => {
    expect(classifyDeferredFinding(finding({}), { kind: 'tracked', closed: false })).toEqual({ outcome: 'still-open' });
  });

  test('closed target whose title mentions the finding vcode resolves via title match', () => {
    const closure = { kind: 'tracked' as const, closed: true, title: 'Fix V-CONTENTGATE-01 ceiling exhaustion' };
    expect(classifyDeferredFinding(finding({}), closure)).toEqual({ outcome: 'resolved', rule: 'closed-pr-title-match' });
  });

  test('closed target whose title mentions the finding file basename resolves via title match', () => {
    const closure = { kind: 'tracked' as const, closed: true, title: 'Fix plan-quality-gate.check.ts overflow' };
    expect(classifyDeferredFinding(finding({}), closure)).toEqual({ outcome: 'resolved', rule: 'closed-pr-title-match' });
  });

  test('untracked closed target with no title match but a body match resolves via body match', () => {
    const closure = { kind: 'untracked' as const, closed: true, title: 'Unrelated title', body: 'Addresses V-CONTENTGATE-01' };
    expect(classifyDeferredFinding(finding({}), closure)).toEqual({ outcome: 'resolved', rule: 'closed-pr-body-match' });
  });

  test('closed target with no title/body reference to vcode or file reopens as manual-triage', () => {
    const closure = { kind: 'tracked' as const, closed: true, title: 'Totally unrelated fix' };
    expect(classifyDeferredFinding(finding({}), closure)).toEqual({ outcome: 'reopen', rule: 'manual-triage' });
  });

  test('tracked merged deferral target with a title naming neither vcode nor file resolves as merged-deferral-target', () => {
    const f = finding({ vcode: 'V-HUNT-09', file: 'workflows/campaign-chains.js' });
    const closure = {
      kind: 'tracked' as const,
      closed: true,
      merged: true,
      title: 'campaign-chains decide-mode investigator prompt omits computed_at_revision',
    };
    expect(classifyDeferredFinding(f, closure)).toEqual({ outcome: 'resolved', rule: 'merged-deferral-target' });
  });

  test('tracked merged target resolves for an extension-less module title (state-write-guard vs state-write-guard.ts)', () => {
    const f = finding({ vcode: 'V-STATE-04', file: 'scripts/lib/state-write-guard.ts' });
    const closure = {
      kind: 'tracked' as const,
      closed: true,
      merged: true,
      title: 'state-write-guard: decide-round freshness wording',
    };
    expect(classifyDeferredFinding(f, closure)).toEqual({ outcome: 'resolved', rule: 'merged-deferral-target' });
  });

  test('tracked closed-but-not-merged target with an unmatched title still reopens as manual-triage', () => {
    const closure = { kind: 'tracked' as const, closed: true, merged: false, title: 'wontfix: unrelated' };
    expect(classifyDeferredFinding(finding({}), closure)).toEqual({ outcome: 'reopen', rule: 'manual-triage' });
  });

  test('a title match on a merged target keeps the closed-pr-title-match rule', () => {
    const closure = { kind: 'tracked' as const, closed: true, merged: true, title: 'V-CONTENTGATE-01 fix' };
    expect(classifyDeferredFinding(finding({}), closure)).toEqual({ outcome: 'resolved', rule: 'closed-pr-title-match' });
  });

  // Direct AC3-shaped requirement, mirrored here for the triage script: proves the classifier is
  // not vacuously "always reopen" or "always resolved" — a stub returning a fixed outcome would
  // fail one of the two assertions above and this one together.
  test('is not vacuously true — matching and non-matching titles produce different outcomes', () => {
    const matching = classifyDeferredFinding(finding({}), { kind: 'tracked', closed: true, title: 'V-CONTENTGATE-01 fix' });
    const nonMatching = classifyDeferredFinding(finding({}), { kind: 'tracked', closed: true, title: 'unrelated' });
    expect(matching.outcome).not.toBe(nonMatching.outcome);
  });
});

describe('triageFindings (pure orchestration over an in-memory fixture set)', () => {
  test('classifies a mixed batch: resolved, reopened, still-open (untouched), already-reconciled (untouched)', () => {
    const findings: LedgerFinding[] = [
      finding({ id: 'F-00001', deferred_to_issue: 545 }), // closed target, title matches -> resolved
      finding({ id: 'F-00002', deferred_to_issue: 305, vcode: 'V-DRY-01', file: 'a.ts' }), // closed, no match -> reopen
      finding({ id: 'F-00003', deferred_to_issue: 999 }), // still open -> untouched
      finding({ id: 'F-00004', deferred_to_issue: 545, reconciled_at: '2026-08-01T00:00:00.000Z' }), // already reconciled -> untouched
      { id: 'F-00005', vcode: 'V-DOC-01', status: 'open', deferred_to_issue: null } as LedgerFinding, // not deferred -> untouched
    ];
    const queueIssues: QueueIssues = {
      '545': { status: 'merged', title: 'Fix V-CONTENTGATE-01 ceiling exhaustion' },
      '305': { status: 'closed', title: 'Unrelated cleanup' },
      '999': { status: 'ready' },
    };

    const { findings: out, summary } = triageFindings(findings, queueIssues, () => null);

    expect(summary).toEqual({ examined: 3, resolved: 1, reopened: 1, untrackedOrUnreachable: 0, aborted: false });

    const byId = Object.fromEntries(out.map((f) => [f.id, f]));
    expect(byId['F-00001'].status).toBe('resolved');
    expect(byId['F-00001'].reconciliation_rule).toBe('closed-pr-title-match');
    expect(byId['F-00001'].reconciled_at).toBeDefined();

    expect(byId['F-00002'].status).toBe('open');
    expect(byId['F-00002'].reconciliation_rule).toBe('manual-triage');
    expect(byId['F-00002'].reconciled_at).toBeDefined();

    expect(byId['F-00003'].status).toBe('deferred');
    expect(byId['F-00003'].reconciled_at).toBeUndefined();

    expect(byId['F-00004'].status).toBe('deferred');
    expect(byId['F-00004'].reconciliation_rule).toBeUndefined();

    expect(byId['F-00005'].status).toBe('open');
  });

  test('a target untracked (absent from queue.json) and resolved via gh counts in untrackedOrUnreachable', () => {
    const findings: LedgerFinding[] = [finding({ id: 'F-00006', deferred_to_issue: 624 })];
    const fetch = (n: number): FetchedIssue | null => (n === 624 ? { state: 'CLOSED', title: 'unrelated title', body: 'no mention' } : null);

    const { findings: out, summary } = triageFindings(findings, {}, fetch);
    expect(summary).toEqual({ examined: 1, resolved: 0, reopened: 1, untrackedOrUnreachable: 1, aborted: false });
    expect(out[0].status).toBe('open');
    expect(out[0].reconciliation_rule).toBe('manual-triage');
  });

  test('an unreachable target (gh fetch fails) aborts the run — remaining findings pass through untouched', () => {
    const findings: LedgerFinding[] = [
      finding({ id: 'F-00007', deferred_to_issue: 624 }),
      finding({ id: 'F-00008', deferred_to_issue: 545 }),
    ];
    const queueIssues: QueueIssues = { '545': { status: 'merged', title: 'V-CONTENTGATE-01 fix' } };

    const { findings: out, summary } = triageFindings(findings, queueIssues, () => null);

    expect(summary.aborted).toBe(true);
    expect(summary.abortedAt).toBe(624);
    // Never trust an unreachable target as resolved — F-00008 (which WOULD have resolved) must
    // remain untouched because the run stopped before reaching it.
    const byId = Object.fromEntries(out.map((f) => [f.id, f]));
    expect(byId['F-00007'].status).toBe('deferred');
    expect(byId['F-00008'].status).toBe('deferred');
    expect(byId['F-00008'].reconciled_at).toBeUndefined();
  });
});

describe('installTriagedLedger (file protocol, temp-dir isolated)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('archives a timestamped snapshot of the live ledger to archive/ before installing the update, and installs the update at the live path', () => {
    const dir = makeTempDir('triage-install-');
    tempDirs.push(dir);
    const livePath = path.join(dir, 'findings-ledger.json');
    const archiveDir = path.join(dir, 'archive');
    const original = { refreshed_at: '2026-08-01T00:00:00.000Z', next_id: 2, findings: [finding({ id: 'F-00001', deferred_to_issue: 545 })] };
    fs.writeFileSync(livePath, JSON.stringify(original));

    const updated = { refreshed_at: '2026-09-07T00:00:00.000Z', next_id: 2, findings: [finding({ id: 'F-00001', deferred_to_issue: 545, status: 'resolved', reconciled_at: '2026-09-07T00:00:00.000Z', reconciliation_rule: 'closed-pr-title-match' })] };

    const result = installTriagedLedger(livePath, archiveDir, updated);
    expect(result).toEqual({ ok: true });

    const snapshots = fs.readdirSync(archiveDir);
    expect(snapshots).toHaveLength(1);
    const snapshot = JSON.parse(fs.readFileSync(path.join(archiveDir, snapshots[0]), 'utf-8'));
    expect(snapshot).toEqual(original);

    const installed = JSON.parse(fs.readFileSync(livePath, 'utf-8'));
    expect(installed).toEqual(updated);
  });

  test('refuses and leaves the live file untouched when validateStateWrite would reject the write', () => {
    const dir = makeTempDir('triage-install-');
    tempDirs.push(dir);
    const livePath = path.join(dir, 'findings-ledger.json');
    const archiveDir = path.join(dir, 'archive');
    const original = { refreshed_at: '2026-08-01T00:00:00.000Z', next_id: 2, findings: [finding({ id: 'F-00001', deferred_to_issue: 545 })] };
    fs.writeFileSync(livePath, JSON.stringify(original));
    const before = fs.readFileSync(livePath, 'utf-8');

    const updated = { refreshed_at: '2026-09-07T00:00:00.000Z', next_id: 2, findings: [] as LedgerFinding[] };

    const result = installTriagedLedger(livePath, archiveDir, updated);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBeDefined();

    expect(fs.readFileSync(livePath, 'utf-8')).toBe(before);
    expect(fs.existsSync(`${livePath}.tmp`)).toBe(false);
  });
});

describe('triage-deferred-findings CLI (subprocess, temp-dir fixtures)', () => {
  const scriptPath = path.join(import.meta.dirname, 'triage-deferred-findings.ts');
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir('triage-cli-');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = (args: string[]) => Bun.spawn(['bun', 'run', scriptPath, ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });

  test('--dry-run against a violating fixture prints the summary and writes nothing back', async () => {
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const queuePath = path.join(dir, 'queue.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        refreshed_at: '2026-08-01T00:00:00.000Z',
        next_id: 2,
        findings: [finding({ id: 'F-00001', deferred_to_issue: 545 })],
      }),
    );
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '545': { status: 'merged', title: 'V-CONTENTGATE-01 fix' } } }));
    const before = fs.readFileSync(ledgerPath, 'utf-8');

    const proc = run(['--dry-run', '--ledger', ledgerPath, '--queue', queuePath]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);

    expect(code).toBe(0);
    expect(stdout).toContain('Resolved: 1');
    expect(stdout).toContain('Dry run');
    expect(fs.readFileSync(ledgerPath, 'utf-8')).toBe(before);
  });

  test.each([
    [['--manual-batch=5', '--offline'], '--manual-batch=5'],
    [['-dry-run', '--offline'], '-dry-run'],
    [['manual-batch', '5', '--offline'], 'manual-batch, 5'],
    [['--offline', '-dry-run'], '--offline'],
    // `bun run <script> -- ...` consumes a leading `--` as its own option terminator;
    // passing a second `--` forwards a literal leading `--` into `process.argv`.
    [['--', '--'], '--'],
    [['--', '--', '--dry-run'], '--, --dry-run'],
    [['--', '--', '--offline'], '--, --offline'],
    [['--foo', '--', '--dry-run'], '--foo, --, --dry-run'],
  ])('%j is refused before anything is written', async (args, named) => {
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const queuePath = path.join(dir, 'queue.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ next_id: 2, findings: [finding({ id: 'F-00001', deferred_to_issue: 545 })] }));
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '545': { status: 'merged', title: 'V-CONTENTGATE-01 fix' } } }));
    const before = fs.readFileSync(ledgerPath, 'utf-8');

    const proc = run([...args, '--ledger', ledgerPath, '--queue', queuePath]);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);

    expect(code).toBe(2);
    expect(stderr.split('\n')[0]).toContain(named);
    expect(fs.readFileSync(ledgerPath, 'utf-8')).toBe(before);
  });

  test.each([
    [['--'], '--'],
    [['--', '--dry-run'], '--, --dry-run'],
    [['--', '--offline'], '--, --offline'],
    [['--foo', '--', '--dry-run'], '--foo, --, --dry-run'],
  ])('trailing %j after --ledger/--queue is refused before anything is written', async (trailing, named) => {
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const queuePath = path.join(dir, 'queue.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ next_id: 2, findings: [finding({ id: 'F-00001', deferred_to_issue: 545 })] }));
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '545': { status: 'merged', title: 'V-CONTENTGATE-01 fix' } } }));
    const before = fs.readFileSync(ledgerPath, 'utf-8');

    const proc = run(['--ledger', ledgerPath, '--queue', queuePath, ...trailing]);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);

    expect(code).toBe(2);
    expect(stderr.split('\n')[0]).toContain(named);
    expect(fs.readFileSync(ledgerPath, 'utf-8')).toBe(before);
  });

  test('a real (non-dry-run) run writes the reconciled ledger back through the write-guard', async () => {
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const queuePath = path.join(dir, 'queue.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        refreshed_at: '2026-08-01T00:00:00.000Z',
        next_id: 2,
        findings: [finding({ id: 'F-00001', deferred_to_issue: 545 })],
      }),
    );
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '545': { status: 'merged', title: 'V-CONTENTGATE-01 fix' } } }));

    const proc = run(['--ledger', ledgerPath, '--queue', queuePath]);
    const code = await proc.exited;

    expect(code).toBe(0);
    const updated = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8'));
    expect(updated.findings[0].status).toBe('resolved');
    expect(updated.findings[0].reconciled_at).toBeDefined();
    expect(fs.existsSync(`${ledgerPath}.tmp`)).toBe(false);
  });

  test('missing ledger file exits 1 with a clear message on stderr', async () => {
    const proc = run(['--ledger', path.join(dir, 'missing.json'), '--queue', path.join(dir, 'queue.json')]);
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).toBe(1);
    expect(stderr).toContain('not found');
  });

  test('--offline reconciles deferred and open rows from queue.json alone without network calls and skips untracked targets', async () => {
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const queuePath = path.join(dir, 'queue.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        refreshed_at: '2026-08-01T00:00:00.000Z',
        next_id: 6,
        findings: [
          finding({ id: 'F-00001', deferred_to_issue: 545, issue_ref: 100, severity: 'WARN' }), // deferred matched -> resolved
          finding({ id: 'F-00002', deferred_to_issue: 9999, issue_ref: 100, severity: 'WARN' }), // deferred untracked -> skipped offline
          finding({ id: 'F-00003', status: 'open', issue_ref: 545, deferred_to_issue: null, severity: 'WARN' }), // open, its issue's title matches -> manual-triage
          finding({ id: 'F-00004', status: 'open', issue_ref: 546, deferred_to_issue: null, severity: 'WARN', vcode: 'V-DRY-01', file: 'lib/a.ts' }), // open unmatched -> manual-triage
          finding({ id: 'F-00005', status: 'open', issue_ref: 546, deferred_to_issue: null, severity: 'BLOCK', vcode: 'V-SEC-01', file: 'lib/auth.ts' }), // open unmatched BLOCK -> stays open
        ],
      }),
    );
    fs.writeFileSync(
      queuePath,
      JSON.stringify({
        issues: {
          '545': { status: 'merged', title: 'Fix V-CONTENTGATE-01 ceiling exhaustion' },
          '546': { status: 'closed', title: 'Unrelated docs tweak' },
        },
      }),
    );

    const proc = run(['--offline', '--ledger', ledgerPath, '--queue', queuePath]);
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);

    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(stdout).toContain('Resolved (deferred): 1');
    expect(stdout).toContain('Untracked (deferred, skipped offline): 1');
    expect(stdout).toContain('Resolved (open): 0');
    expect(stdout).toContain('Flagged manual-triage (open): 3');

    const updated = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8'));
    expect(findLedgerSchemaDrift(updated.findings)).toEqual([]);
    const byId = Object.fromEntries(updated.findings.map((f: LedgerFinding) => [f.id, f]));
    expect(byId['F-00001']).toMatchObject({ status: 'resolved', reconciliation_rule: 'closed-pr-title-match' });
    expect(byId['F-00002'].status).toBe('deferred');
    expect(byId['F-00002'].reconciled_at).toBeUndefined();
    expect(byId['F-00003']).toMatchObject({ status: 'open', reconciliation_rule: 'manual-triage' });
    expect(byId['F-00004']).toMatchObject({ status: 'open', reconciliation_rule: 'manual-triage' });
    expect(byId['F-00005']).toMatchObject({ status: 'open', severity: 'BLOCK', reconciliation_rule: 'manual-triage' });
    expect(byId['F-00005'].reconciled_at).toBeDefined();
  });

  test('--offline with no changes leaves the ledger untouched and writes no archive snapshot', async () => {
    const ledgerPath = path.join(dir, 'findings-ledger.json');
    const queuePath = path.join(dir, 'queue.json');
    const raw = JSON.stringify({
      refreshed_at: '2026-08-01T00:00:00.000Z',
      next_id: 2,
      findings: [finding({ id: 'F-00001', status: 'open', issue_ref: 700, deferred_to_issue: null })],
    });
    fs.writeFileSync(ledgerPath, raw);
    fs.writeFileSync(queuePath, JSON.stringify({ issues: { '700': { status: 'ready', title: 'Still open' } } }));

    const proc = run(['--offline', '--ledger', ledgerPath, '--queue', queuePath]);
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);

    expect(code).toBe(0);
    expect(stdout).toContain('No changes');
    expect(fs.readFileSync(ledgerPath, 'utf-8')).toBe(raw);
    expect(fs.existsSync(path.join(dir, 'archive'))).toBe(false);
  });
});

describe('reconcileOpenFindings (pure)', () => {
  const NOW = '2026-12-12T12:00:00.000Z';

  test('parks every open row of a closed issue, also when the title of that issue names its file or V-code', () => {
    const findings: LedgerFinding[] = [
      finding({ id: 'F-00010', status: 'open', severity: 'WARN', issue_ref: 545, deferred_to_issue: null }), // title names the vcode
      finding({ id: 'F-00011', status: 'open', severity: 'INFO', vcode: 'V-OTHER-01', file: 'scripts/plan-gate.ts', issue_ref: 546, deferred_to_issue: null }), // title names the file
      finding({ id: 'F-00012', status: 'open', severity: 'WARN', vcode: 'V-DRY-01', file: 'lib/a.ts', issue_ref: 547, deferred_to_issue: null }), // title names neither
      finding({ id: 'F-00013', status: 'open', severity: 'BLOCK', vcode: 'V-SEC-01', file: 'lib/auth.ts', issue_ref: 547, deferred_to_issue: null }), // BLOCK
      finding({ id: 'F-00014', status: 'open', severity: 'BLOCK', issue_ref: 548, deferred_to_issue: null }), // issue still open -> untouched
      finding({ id: 'F-00015', status: 'open', severity: 'WARN', issue_ref: 545, deferred_to_issue: null, reconciled_at: '2026-11-01T00:00:00.000Z', reconciliation_rule: 'manual-triage' }), // parked earlier, title names the vcode -> stays parked
      finding({ id: 'F-00016', status: 'open', severity: 'WARN', issue_ref: null, deferred_to_issue: null }), // null issue_ref -> untouched
      finding({ id: 'F-00017', status: 'open', severity: 'WARN', issue_ref: 'owner/other#545' as unknown as number, deferred_to_issue: null }), // external/non-numeric ref -> untouched
      finding({ id: 'F-00018', status: 'open', severity: 'WARN', issue_ref: 9999, deferred_to_issue: null }), // untracked in queue -> untouched
    ];
    const queueIssues: QueueIssues = {
      '545': { status: 'merged', title: 'Fix V-CONTENTGATE-01 ceiling exhaustion' },
      '546': { status: 'closed', title: 'Harden plan-gate.ts validation' },
      '547': { status: 'closed', title: 'Totally unrelated cleanup' },
      '548': { status: 'in-flight', title: 'V-CONTENTGATE-01 in progress' },
    };

    const { findings: out, summary } = reconcileOpenFindings(findings, queueIssues, NOW);
    expect(summary).toEqual({ examined: 4, resolved: 0, manualTriage: 4, restored: 0 });

    const byId = Object.fromEntries(out.map((f) => [f.id, f]));
    expect(byId['F-00010']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00011']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00012']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00013']).toMatchObject({ status: 'open', severity: 'BLOCK', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00014'].reconciled_at).toBeUndefined();
    expect(byId['F-00015']).toBe(findings[5]!);
    expect(byId['F-00016'].reconciled_at).toBeUndefined();
    expect(byId['F-00017'].reconciled_at).toBeUndefined();
    expect(byId['F-00018'].reconciled_at).toBeUndefined();

    // Schema check on normalized rows (excluding the intentionally malformed F-00017 test fixture)
    expect(findLedgerSchemaDrift(out.filter((f) => f.id !== 'F-00017'))).toEqual([]);
  });
});

describe('reconcileLedgerFromQueue (pure offline reconciliation)', () => {
  const NOW = '2026-12-12T12:00:00.000Z';

  test('reconciles deferred and open rows from queue.json alone, does not double-process reopened deferrals, and is idempotent', () => {
    const findings: LedgerFinding[] = [
      finding({ id: 'F-00020', status: 'deferred', severity: 'WARN', deferred_to_issue: 545, issue_ref: 100 }), // deferred matched -> resolved
      finding({ id: 'F-00021', status: 'deferred', severity: 'BLOCK', deferred_to_issue: 546, issue_ref: 545 }), // deferred unmatched -> reopened open (must NOT be auto-resolved against issue_ref 545 in pass 2)
      finding({ id: 'F-00022', status: 'deferred', severity: 'WARN', deferred_to_issue: 9999, issue_ref: 100 }), // deferred untracked -> skipped offline
      finding({ id: 'F-00023', status: 'open', severity: 'WARN', issue_ref: 545, deferred_to_issue: null }), // open, its issue's title matches -> stays open + manual-triage
      finding({ id: 'F-00024', status: 'open', severity: 'BLOCK', issue_ref: 546, deferred_to_issue: null, vcode: 'V-SEC-01', file: 'auth.ts' }), // open unmatched BLOCK -> stays open + manual-triage
    ];
    const queueIssues: QueueIssues = {
      '545': { status: 'merged', title: 'Fix V-CONTENTGATE-01 ceiling exhaustion' },
      '546': { status: 'closed', title: 'Unrelated housekeeping' },
    };

    const first = reconcileLedgerFromQueue(findings, queueIssues, NOW);
    expect(first.summary).toEqual({
      deferredExamined: 2,
      deferredResolved: 1,
      deferredReopened: 1,
      deferredUntracked: 1,
      openExamined: 2,
      openResolved: 0,
      openManualTriage: 2,
      openRestored: 0,
      changed: 4,
    });
    expect(findLedgerSchemaDrift(first.findings)).toEqual([]);

    const byId = Object.fromEntries(first.findings.map((f) => [f.id, f]));
    expect(byId['F-00020']).toMatchObject({ status: 'resolved', reconciled_at: NOW, reconciliation_rule: 'closed-pr-title-match' });
    expect(byId['F-00021']).toMatchObject({ status: 'open', severity: 'BLOCK', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00022'].status).toBe('deferred');
    expect(byId['F-00022'].reconciled_at).toBeUndefined();
    expect(byId['F-00023']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00024']).toMatchObject({ status: 'open', severity: 'BLOCK', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });

    const second = reconcileLedgerFromQueue(first.findings, queueIssues, '2026-12-12T12:05:00.000Z');
    expect(second.summary.changed).toBe(0);
    expect(second.summary.deferredUntracked).toBe(1);
    expect(second.findings).toEqual(first.findings);
  });

  test('resolves a deferred row whose target merged with an unmatched title, while an open row with a merged unmatched issue_ref still stamps manual-triage', () => {
    const findings: LedgerFinding[] = [
      finding({ id: 'F-00030', status: 'deferred', severity: 'WARN', vcode: 'V-STATE-04', file: 'scripts/lib/state-write-guard.ts', deferred_to_issue: 700, issue_ref: 100 }),
      finding({ id: 'F-00031', status: 'deferred', severity: 'WARN', vcode: 'V-STATE-04', file: 'scripts/lib/state-write-guard.ts', deferred_to_issue: 701, issue_ref: 100 }),
      finding({ id: 'F-00032', status: 'open', severity: 'WARN', vcode: 'V-STATE-04', file: 'scripts/lib/state-write-guard.ts', issue_ref: 700, deferred_to_issue: null }),
    ];
    const queueIssues: QueueIssues = {
      '700': { status: 'merged', title: 'state-write-guard: decide-round freshness wording' },
      '701': { status: 'closed', title: 'state-write-guard: decide-round freshness wording' },
    };

    const result = reconcileLedgerFromQueue(findings, queueIssues, NOW);
    const byId = Object.fromEntries(result.findings.map((f) => [f.id, f]));
    expect(byId['F-00030']).toMatchObject({ status: 'resolved', reconciled_at: NOW, reconciliation_rule: 'merged-deferral-target' });
    expect(byId['F-00031']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(byId['F-00032']).toMatchObject({ status: 'open', reconciled_at: NOW, reconciliation_rule: 'manual-triage' });
    expect(findLedgerSchemaDrift(result.findings)).toEqual([]);
  });
});

describe('rows parked as manual-triage are examined on every pass', () => {
  const NOW = '2026-12-23T12:00:00.000Z';
  const AT = '2026-12-14T11:24:45.677Z';
  const parked = (over: Partial<LedgerFinding>): LedgerFinding =>
    finding({ status: 'open', vcode: 'V-STATE-04', file: 'scripts/lib/a.ts', issue_ref: 100, deferred_to_issue: null, reconciled_at: AT, reconciliation_rule: 'manual-triage', ...over });
  const queueIssues: QueueIssues = {
    '100': { status: 'merged', title: 'Where a.ts was found' },
    '700': { status: 'merged', title: 'Unrelated wording' },
    '701': { status: 'closed', title: 'Unrelated wording' },
    '702': { status: 'ready', title: 'Unrelated wording' },
  };

  test('a deferral is judged by its own target: merged resolves, live is restored, closed or unknown stays parked', () => {
    const rows = [
      parked({ id: 'F-00040', deferred_to_issue: 700 }),
      parked({ id: 'F-00041', severity: 'BLOCK', deferred_to_issue: 701 }),
      parked({ id: 'F-00042', deferred_to_issue: 702 }),
      parked({ id: 'F-00043', deferred_to_issue: 9999 }),
      parked({ id: 'F-00044', issue_ref: 702 }),
    ];
    const { findings: out, summary } = reconcileLedgerFromQueue(rows, queueIssues, NOW);
    const byId = Object.fromEntries(out.map((f) => [f.id, f]));
    expect(byId['F-00040']).toMatchObject({ status: 'resolved', reconciled_at: NOW, reconciliation_rule: 'merged-deferral-target' });
    expect(byId['F-00042']).toMatchObject({ status: 'deferred', deferred_to_issue: 702 });
    expect(byId['F-00042']).not.toHaveProperty('reconciled_at');
    expect(byId['F-00042']).not.toHaveProperty('reconciliation_rule');
    // F-00041 and F-00043 name an issue_ref whose title does match: that must not settle a deferral.
    for (const i of [1, 3, 4]) expect(out[i]).toBe(rows[i]!);
    expect(summary).toMatchObject({ openExamined: 2, openResolved: 1, openRestored: 1, openManualTriage: 0, changed: 2 });
    expect(findLedgerSchemaDrift(out)).toEqual([]);
    expect(reconcileLedgerFromQueue(out, queueIssues, NOW).summary.changed).toBe(0);
  });

  test('a parked row deferred to a new issue is reconciled when that issue merges', () => {
    const row = parked({ id: 'F-00045', status: 'deferred', deferred_to_issue: 700 });
    expect(reconcileLedgerFromQueue([row], queueIssues, NOW).findings[0]).toMatchObject({ status: 'resolved', reconciled_at: NOW });
    expect(triageFindings([row], queueIssues, () => null, NOW).findings[0]).toMatchObject({ status: 'resolved', reconciled_at: NOW });
  });

  test('a finding a reviewer reopened as not fixed stays open, whatever its issues say', () => {
    const queue = { refreshed_at: AT, issues: { ...queueIssues, '7': { status: 'in-flight', phase: 'review', pr: 12 } } };
    const reopen = (row: LedgerFinding): LedgerFinding => {
      const plan = planRecordReview({
        aggregate: { status: 'changes_requested', findings: [] },
        reviewer: { recheck: [{ finding_id: row.id, verdict: 'not_fixed', evidence: 'still there' }] },
        ledger: { next_id: 90, findings: [row] },
        queue, issue: 7, pr: 12, head: 'a'.repeat(40), reviewerAgent: 'reviewer', now: NOW,
      } as never);
      if (!plan.ok || !plan.recorded) throw new Error(JSON.stringify(plan));
      return (plan.ledger as { findings: LedgerFinding[] }).findings[0]!;
    };
    const closed = { ...queue.issues, '7': { status: 'merged', title: 'Fix a.ts' } };
    // Parked before, or resolved by a rule the reviewer refutes: both had been reconciled.
    const before = [
      ...[700, 702, null].map((deferred_to_issue) => ({ status: 'fixed-in-pr', deferred_to_issue })),
      { status: 'resolved', reconciliation_rule: 'merged-deferral-target', deferred_to_issue: 700 },
    ];
    for (const over of before) {
      const row = reopen(parked({ id: 'F-00046', severity: 'BLOCK', issue_ref: 7, pr_ref: 12, ...over }));
      expect(row.status).toBe('open');
      expect(row).not.toHaveProperty('reconciled_at');
      expect(row).not.toHaveProperty('reconciliation_rule');
      expect(reconcileLedgerFromQueue([row], queue.issues, NOW).findings[0]).toBe(row);

      // The title of its closed issue names the file: still parked for a look, never resolved.
      const first = reconcileLedgerFromQueue([row], closed, NOW).findings;
      expect(manualTriageBatch(first, 9)).toHaveLength(1);
      expect(reconcileLedgerFromQueue(first, closed, NOW).summary.changed).toBe(0);
    }
  });

  test.each([
    ['names no issue', { issue_ref: null }],
    ['names an issue the queue does not hold', { issue_ref: 999 }],
    ['kept a rule from before', { issue_ref: 702, reconciled_at: AT, reconciliation_rule: 'closed-pr-title-match' }],
  ])('an open row last rechecked as not fixed that %s is parked once', (_name, over) => {
    const recheck = [{ verdict: 'not_fixed', evidence: 'still there' }];
    const queue = { ...queueIssues, '702': { status: 'merged', title: 'Fix plan-quality-gate.check.ts' } };
    const row = finding({ id: 'F-00048', severity: 'BLOCK', status: 'open', recheck, ...over } as Partial<LedgerFinding>);
    const first = reconcileLedgerFromQueue([row], queue, NOW);
    expect(first.summary.changed).toBe(1);
    expect(manualTriageBatch(first.findings, 9)).toHaveLength(1);
    expect(reconcileLedgerFromQueue(first.findings, queue, NOW).summary.changed).toBe(0);
    const { recheck: _recheck, ...unchecked } = row;
    if (!('reconciled_at' in over)) expect(reconcileLedgerFromQueue([unchecked as LedgerFinding], queue, NOW).summary.changed).toBe(0);
  });

  test('the batch lists parked rows only, BLOCK first, then the oldest id', () => {
    const rows = [
      parked({ id: 'F-01000', severity: 'WARN' }),
      parked({ id: 'F-00200', severity: 'WARN' }),
      parked({ id: 'F-01500', severity: 'BLOCK' }),
      parked({ id: 'F-00001', severity: 'BLOCK', status: 'resolved' }),
      finding({ id: 'F-00002', severity: 'BLOCK', status: 'open' }),
    ];
    expect(manualTriageBatch(rows, 2).map((f) => f.id)).toEqual(['F-01500', 'F-00200']);
    expect(manualTriageBatch(rows, 9)).toHaveLength(3);
  });
});

describe('pattern modes (--tag-pattern, --promote)', () => {
  const scriptPath = path.join(import.meta.dirname, 'triage-deferred-findings.ts');
  let dir: string;
  let ledgerPath: string;

  beforeEach(() => {
    dir = makeTempDir('pattern-cli-');
    fs.mkdirSync(path.join(dir, '.blackhole'));
    ledgerPath = path.join(dir, '.blackhole', 'findings-ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ next_id: 3, findings: [finding({ id: 'F-00001', status: 'open' }), finding({ id: 'F-00002', status: 'open' })] }));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = async (args: string[]) => {
    const proc = Bun.spawn(['bun', 'run', scriptPath, ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code, stdout, stderr };
  };
  const ledger = () => fs.readFileSync(ledgerPath, 'utf-8');
  const config = (value: object) => fs.writeFileSync(path.join(dir, '.blackhole', 'config.json'), JSON.stringify(value));

  test('--tag-pattern writes the field on the listed ids', async () => {
    const { code } = await run(['--tag-pattern', 'copied-parser', '--ids', 'F-00001,F-00002', '--ledger', ledgerPath]);
    expect(code).toBe(0);
    expect(JSON.parse(ledger()).findings.map((f: LedgerFinding) => f.pattern)).toEqual(['copied-parser', 'copied-parser']);
  });

  test('--manual-batch prints the parked rows with the total, and writes nothing', async () => {
    const parked = { status: 'open', reconciled_at: '2026-12-14T00:00:00.000Z', reconciliation_rule: 'manual-triage' };
    fs.writeFileSync(ledgerPath, JSON.stringify({ findings: ['F-00001', 'F-00002', 'F-00003'].map((id) => finding({ id, ...parked })) }));
    const before = ledger();
    const { code, stdout } = await run(['--manual-batch', '2', '--ledger', ledgerPath]);
    expect(code).toBe(0);
    const { parked: total, rows } = JSON.parse(stdout);
    expect({ total, ids: rows.map((r: LedgerFinding) => r.id) }).toEqual({ total: 3, ids: ['F-00001', 'F-00002'] });
    expect(ledger()).toBe(before);
  });

  test('a refused invocation exits non-zero and writes nothing', async () => {
    const before = ledger();
    const relativeLedger = path.relative(process.cwd(), ledgerPath);
    expect(path.isAbsolute(relativeLedger)).toBe(false);
    expect(fs.existsSync(relativeLedger)).toBe(true);
    const relativeLedgerArgs = ['--tag-pattern', 'copied-parser', '--ids', 'F-00001', '--ledger', relativeLedger];
    const refused = [
      ['--tag-pattern', 'copied-parser', '--ids', 'F-00001,F-00099', '--ledger', ledgerPath],
      ['--tag-pattern', 'Bad_Slug', '--ids', 'F-00001', '--ledger', ledgerPath],
      ['--tag-pattern', 'copied-parser', '--ids', 'F-00001'],
      relativeLedgerArgs,
      ['--tag-pattern', 'copied-parser', '--ledger', ledgerPath],
      ['--ids', 'F-00001', '--ledger', ledgerPath],
      ['--promote', '--tag-pattern', 'copied-parser', '--ids', 'F-00001', '--ledger', ledgerPath],
      ['--promote', '--ledger', ledgerPath],
      ['--manual-batch', '0', '--ledger', ledgerPath],
      ['--manual-batch', '--ledger', ledgerPath],
      ['--manual-batch', '5', '--promote', '--ledger', ledgerPath],
    ];
    config({ forge: 'github' });
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const args of refused) {
        error.mockClear();
        const code = await runPatternMode(args);
        const stderr = error.mock.calls.flat().join('\n');
        expect({ args, code, silent: stderr === '' }).toEqual({ args, code: 1, silent: false });
        if (args === relativeLedgerArgs) {
          expect(stderr).toContain('--ledger <absolute path> is required');
        }
      }
    } finally {
      error.mockRestore();
    }
    // Keep one real CLI subprocess check to prove the entrypoint propagates non-zero exit + stderr.
    const cli = await run(refused[0]!);
    expect({ args: refused[0], code: cli.code, silent: cli.stderr === '' }).toEqual({
      args: refused[0],
      code: 1,
      silent: false,
    });
    expect(ledger()).toBe(before);
  });

  test('--promote reads the repository from the config beside the ledger, not from the working directory', async () => {
    config({ repo: 'owner/consumer', forge: 'github' });
    const seen: unknown[] = [];
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const code = await runPatternMode(['--promote', '--ledger', ledgerPath], (target) => {
        seen.push(target);
        return { issueList: async () => [], issueCreate: async () => { throw new Error('nothing is due'); } };
      });
      expect(code).toBe(0);
      expect(seen).toEqual([{ repo: 'owner/consumer', forge: 'github', checkout: path.dirname(path.dirname(ledgerPath)) }]);
    } finally {
      log.mockRestore();
    }
  });

  test('--promote files nothing when an argument is not one it takes, and names the milestone to set when it files or reuses', async () => {
    config({ repo: 'owner/consumer', forge: 'github', scope_milestone: 'v2' });
    const filed: string[] = [];
    const existing: ForgeIssue[] = [];
    const promote = (...extra: string[]) =>
      runPatternMode(['--promote', ...extra], () => ({
        issueList: async () => existing,
        issueCreate: async ({ title, body, labels }) => {
          filed.push(title);
          return { number: 7, title, body, labels: labels ?? [], state: 'OPEN', milestone: null };
        },
      }));
    const log = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runPatternMode(['--tag-pattern', 'copied-parser', '--ids', 'F-00001,F-00002', '--ledger', ledgerPath])).toBe(0);
      for (const slip of [['--dryrun'], ['dry-run'], ['-dry-run'], ['-n'], ['--'], ['--', '--dry-run']]) {
        expect({ slip, code: await promote(...slip, '--ledger', ledgerPath) }).toEqual({ slip, code: 1 });
        expect({ slip, code: await promote('--ledger', ledgerPath, ...slip) }).toEqual({ slip, code: 1 });
      }
      expect(filed).toEqual([]);

      const untouched = ledger();
      log.mockClear();
      expect(await promote('--ledger', ledgerPath)).toBe(0);
      expect(filed).toEqual(['[Kaizen] promote: copied-parser']);
      expect(log.mock.calls.flat()).toEqual(['Filed #7 to promote copied-parser.', 'Set milestone v2 on #7.']);

      log.mockClear();
      fs.writeFileSync(ledgerPath, untouched);
      existing.push({ number: 8, title: filed[0]!, body: '', labels: [], state: 'CLOSED', milestone: null });
      expect(await promote('--ledger', ledgerPath)).toBe(0);
      expect(filed).toHaveLength(1);
      expect(log.mock.calls.flat()).toEqual(['Promotion of copied-parser reuses #8.', 'Set milestone v2 on #8.']);
    } finally {
      error.mockRestore();
      log.mockRestore();
    }
  });

  test('--promote with an unusable forge says why', async () => {
    config({ repo: 'owner/consumer', forge: 'svn' });
    const { code, stderr } = await run(['--promote', '--ledger', ledgerPath]);
    expect(code).toBe(1);
    expect(stderr).toContain('invalid forge "svn"');
  });

  test('--promote --dry-run names the due pattern and writes nothing', async () => {
    config({ repo: 'owner/consumer', forge: 'github' });
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await runPatternMode(['--tag-pattern', 'copied-parser', '--ids', 'F-00001,F-00002', '--ledger', ledgerPath])).toBe(0);
    } finally {
      log.mockRestore();
    }
    const before = ledger();
    const { code, stdout } = await run(['--promote', '--dry-run', '--ledger', ledgerPath]);
    expect(code).toBe(0);
    expect(stdout).toContain('Due (dry run): copied-parser');
    expect(ledger()).toBe(before);
  });
});

describe('fetchUntrackedIssue and --tag-pattern', () => {
  test('reads the issue over REST, and null without a repo or on a forge error', () => {
    const get = spyOn(forgeCli, 'runGhApiRestJson').mockReturnValue({ number: 9, state: 'open', title: 'T', body: 'B', labels: [] } as never);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(fetchUntrackedIssue(9, null)).toBeNull();
      expect(get).not.toHaveBeenCalled();
      expect(fetchUntrackedIssue(9, 'acme/widgets')).toEqual({ state: 'OPEN', title: 'T', body: 'B' });
      expect(get.mock.calls[0]!.slice(0, 2)).toEqual(['GET', 'repos/acme/widgets/issues/9']);
      get.mockImplementation(() => {
        throw new Error('rate limited');
      });
      expect(error).not.toHaveBeenCalled();
      expect(fetchUntrackedIssue(9, 'acme/widgets')).toBeNull();
      expect(error.mock.calls).toEqual([['issue #9 of acme/widgets not read: rate limited']]);
    } finally {
      error.mockRestore();
      get.mockRestore();
    }
  });

  test('tags the listed findings and leaves the others', async () => {
    const dir = makeTempDir('triage-tag');
    const log = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ledger = path.join(dir, 'findings-ledger.json');
      fs.writeFileSync(ledger, JSON.stringify({ findings: [{ id: 'f1' }, { id: 'f2' }] }));
      expect(await runPatternMode(['--tag-pattern', 'silent-catch', '--ids', ' f1 ,', '--ledger', ledger])).toBe(0);
      const rows = JSON.parse(fs.readFileSync(ledger, 'utf-8')).findings;
      expect(rows.map((r: { pattern?: string }) => r.pattern)).toEqual(['silent-catch', undefined]);
      expect(log.mock.calls.map((c) => c[0])).toContain('Tagged f1 as silent-catch.');
      expect(await runPatternMode(['--tag-pattern', 'x', '--ledger', ledger])).toBe(1);
      expect(String(error.mock.calls.at(-1)![0])).toContain('--tag-pattern <slug> and --ids <a>,<b> go together');
    } finally {
      log.mockRestore();
      error.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveOnlineRepo (issue #3746)', () => {
  let dir: string;
  let campaignDir: string;
  let ledgerPath: string;
  let queuePath: string;

  beforeEach(() => {
    dir = makeTempDir('triage-online-repo');
    campaignDir = path.join(dir, '.blackhole');
    fs.mkdirSync(campaignDir, { recursive: true });
    ledgerPath = path.join(campaignDir, 'findings-ledger.json');
    queuePath = path.join(campaignDir, 'queue.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ findings: [finding({ deferred_to_issue: 545 })] }));
    fs.writeFileSync(queuePath, JSON.stringify({ issues: {} }));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('prefers config.repo beside --ledger over process.cwd() origin', () => {
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: ' acme/consumer ', forge: 'github' }));
    expect(resolveOnlineRepo(ledgerPath)).toBe('acme/consumer');
  });

  test('fails closed without falling back to git origin on malformed or non-github config.json', () => {
    spawnSync('git', ['init', dir], { stdio: 'ignore' });
    spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/fallback-org/fallback-repo.git'], { stdio: 'ignore' });
    const configPath = path.join(campaignDir, 'config.json');
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const bad of [
        '{broken json',
        'null',
        '[]',
        JSON.stringify({ repo: 'acme/consumer', forge: 'gitea' }),
        JSON.stringify({ forge: 'gitea' }),
        JSON.stringify({ repo: 'acme/consumer', forge: 123 }),
        JSON.stringify({ repo: 'acme/consumer', forge: true }),
        JSON.stringify({ repo: 123, forge: 'github' }),
        JSON.stringify({ repo: {}, forge: 'github' }),
        JSON.stringify({ repo: 'not-a-slug', forge: 'github' }),
      ]) {
        fs.writeFileSync(configPath, bad);
        expect(resolveOnlineRepo(ledgerPath)).toBeNull();
      }
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });

  test('fails closed on non-github git origin when forge is omitted or repo is omitted', () => {
    spawnSync('git', ['init', dir], { stdio: 'ignore' });
    spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://gitlab.com/consumer-org/consumer-app.git'], { stdio: 'ignore' });
    const configPath = path.join(campaignDir, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ repo: 'consumer-org/consumer-app' }));
    expect(resolveOnlineRepo(ledgerPath)).toBeNull();
    fs.writeFileSync(configPath, JSON.stringify({ forge: 'github' }));
    expect(resolveOnlineRepo(ledgerPath)).toBeNull();
  });

  test('falls back to the git origin of the --ledger repo, not process.cwd()', () => {
    spawnSync('git', ['init', dir], { stdio: 'ignore' });
    spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/consumer-org/consumer-app.git'], { stdio: 'ignore' });
    expect(resolveOnlineRepo(ledgerPath)).toBe('consumer-org/consumer-app');
  });

  test('returns null and aborts online CLI without touching cwd origin when --ledger is in a non-git dir', () => {
    expect(resolveOnlineRepo(ledgerPath)).toBeNull();
    const cwdDir = makeTempDir('triage-wrong-cwd');
    try {
      spawnSync('git', ['init', cwdDir], { stdio: 'ignore' });
      spawnSync('git', ['-C', cwdDir, 'remote', 'add', 'origin', 'https://github.com/wrong-org/wrong-repo.git'], { stdio: 'ignore' });
      const scriptPath = path.resolve(import.meta.dir, 'triage-deferred-findings.ts');
      const res = spawnSync(
        'bun',
        ['run', scriptPath, '--dry-run', '--ledger', ledgerPath, '--queue', queuePath],
        { cwd: cwdDir, encoding: 'utf-8' },
      );
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('Aborted: reading issue #545');
      expect(res.stderr).not.toContain('not read:');
      expect(res.stderr).not.toContain('wrong-org/wrong-repo');
    } finally {
      fs.rmSync(cwdDir, { recursive: true, force: true });
    }
  });
});
