import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { migrateFindings, runMigration } from './migrate-ledger-schema.ts';

// Fixture-driven coverage for migrateFindings' three-way coercion rule and runMigration's file
// protocol, isolated from the live .blackhole/findings-ledger.json via makeTempDir (never
// touches real campaign state — Codebase Conventions).

describe('migrateFindings', () => {
  // Issue #1439 — read both, write one: legacy NOTE rows are rewritten to INFO.
  // Issue #1455 — mercure-style severities collapse by the V-MPARITY-01 tier map.
  test('mercure HIGH/MEDIUM/LOW severities rewrite to BLOCK/WARN/WARN', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-h', issue_ref: 1, pr_ref: null, severity: 'HIGH' },
      { id: 'F-m', issue_ref: 1, pr_ref: null, severity: 'MEDIUM' },
      { id: 'F-l', issue_ref: 1, pr_ref: null, severity: 'LOW' },
      { id: 'F-c', issue_ref: 1, pr_ref: null, severity: 'CRITICAL' },
    ]);
    expect(migrated.map((f) => f.severity)).toEqual(['BLOCK', 'WARN', 'WARN', 'BLOCK']);
    expect(changed).toBe(4);
  });

  test('legacy NOTE severity rewrites to INFO, row counted as changed', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-n', issue_ref: 1, pr_ref: null, severity: 'NOTE' },
      { id: 'F-i', issue_ref: 1, pr_ref: null, severity: 'INFO' },
    ]);
    expect(migrated.map((f) => f.severity)).toEqual(['INFO', 'INFO']);
    expect(changed).toBe(1);
  });

  test('string issue_ref coerces to a number, row counted as changed', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-1', issue_ref: '715', pr_ref: null },
    ]);
    expect(migrated[0].issue_ref).toBe(715);
    expect(typeof migrated[0].issue_ref).toBe('number');
    expect(changed).toBe(1);
  });

  test('legacy "pr" key renames to pr_ref, row counted as changed', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-2', issue_ref: 100, pr: 745 },
    ]);
    expect(migrated[0].pr_ref).toBe(745);
    expect('pr' in migrated[0]).toBe(false);
    expect(changed).toBe(1);
  });

  test('pr_ref stored as a string coerces to a number, row counted as changed', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-3', issue_ref: 100, pr_ref: '773' },
    ]);
    expect(migrated[0].pr_ref).toBe(773);
    expect(typeof migrated[0].pr_ref).toBe('number');
    expect(changed).toBe(1);
  });

  test('a row already correct (number issue_ref, number|null pr_ref) is left untouched and not counted', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-4', issue_ref: 100, pr_ref: null },
      { id: 'F-5', issue_ref: 101, pr_ref: 200 },
    ]);
    expect(migrated[0]).toEqual({ id: 'F-4', issue_ref: 100, pr_ref: null });
    expect(migrated[1]).toEqual({ id: 'F-5', issue_ref: 101, pr_ref: 200 });
    expect(changed).toBe(0);
  });

  test('a row with pr_ref key entirely absent is left untouched and not counted (out of scope — never through the aggregator)', () => {
    const { migrated, changed } = migrateFindings([{ id: 'F-6', issue_ref: 100 }]);
    expect('pr_ref' in migrated[0]).toBe(false);
    expect(changed).toBe(0);
  });

  test('a row carrying both "pr" and "pr_ref" throws, naming the row id', () => {
    expect(() =>
      migrateFindings([{ id: 'F-7', issue_ref: 100, pr: 745, pr_ref: 745 }]),
    ).toThrow(/F-7/);
  });

  test('a row with a non-numeric issue_ref string throws, naming the row id', () => {
    expect(() =>
      migrateFindings([{ id: 'F-8', issue_ref: 'not-a-number', pr_ref: null }]),
    ).toThrow(/F-8/);
  });

  test('row count is identical before and after on the success path', () => {
    const input = [
      { id: 'F-9', issue_ref: '1', pr_ref: null },
      { id: 'F-10', issue_ref: 2, pr: 3 },
      { id: 'F-11', issue_ref: 4, pr_ref: 5 },
    ];
    const { migrated } = migrateFindings(input);
    expect(migrated).toHaveLength(input.length);
  });

  test('normalizes #N refs, dash placeholders, cross-repo refs, legacy verification_mode, and same-repo deferred URLs', () => {
    const { migrated, changed } = migrateFindings(
      [
        { id: 'F-12', issue_ref: '#5142', pr_ref: '#5247', verification_mode: 'static' },
        { id: 'F-13', issue_ref: '-', pr_ref: '-', verification_mode: 'read' },
        { id: 'F-14', issue_ref: 'blackhole#1169', pr_ref: 'blackhole#1172', status: 'superseded' },
        { id: 'F-15', issue_ref: 100, pr_ref: null, status: 'accepted', notes: 'accepted by orchestrator' },
        { id: 'F-16', issue_ref: 100, pr_ref: null, status: 'noted' },
        { id: 'F-17', issue_ref: 100, pr_ref: null, status: 'intentional', accepted_reason: 'expected carry' },
        {
          id: 'F-18',
          issue_ref: 100,
          pr_ref: null,
          status: 'deferred',
          deferred_to_issue: 'https://github.com/CorentinLumineau/monorepo/issues/5512',
        },
      ],
      { repo: 'CorentinLumineau/monorepo' },
    );
    expect(changed).toBe(7);
    const byId = Object.fromEntries(migrated.map((f) => [f.id, f as Record<string, unknown>]));
    expect(byId['F-12']).toMatchObject({ issue_ref: 5142, pr_ref: 5247, verification_mode: 'reasoned' });
    expect(byId['F-13']).toMatchObject({ issue_ref: null, pr_ref: null, verification_mode: 'reasoned' });
    expect(byId['F-14']).toMatchObject({
      issue_ref: null,
      external_issue_ref: 'blackhole#1169',
      pr_ref: null,
      external_pr_ref: 'blackhole#1172',
      status: 'resolved',
    });
    expect(byId['F-15']).toMatchObject({ status: 'intentional', reason: 'accepted by orchestrator' });
    expect(byId['F-16']).toMatchObject({ status: 'not-worth', reason: 'migrated from legacy status "noted"' });
    expect(byId['F-17']).toMatchObject({ status: 'intentional', reason: 'expected carry' });
    expect(byId['F-18']).toMatchObject({ deferred_to_issue: 5512 });
  });
});

describe('runMigration (file protocol, temp-dir isolated)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('archives a snapshot, writes atomically, and reports before/changed counts', () => {
    const dir = makeTempDir('migrate-ledger-schema-');
    tempDirs.push(dir);
    const livePath = path.join(dir, 'findings-ledger.json');
    const archiveDir = path.join(dir, 'archive');
    fs.writeFileSync(
      livePath,
      JSON.stringify({
        refreshed_at: '2026-01-01T00:00:00.000Z',
        next_id: 3,
        findings: [
          { id: 'F-1', issue_ref: '715', pr_ref: null },
          { id: 'F-2', issue_ref: 100, pr_ref: 200 },
        ],
      }),
    );

    const { before, changed } = runMigration(livePath, archiveDir);

    expect(before).toBe(2);
    expect(changed).toBe(1);

    const written = JSON.parse(fs.readFileSync(livePath, 'utf-8'));
    expect(written.findings).toHaveLength(2);
    expect(written.findings[0].issue_ref).toBe(715);
    expect(typeof written.findings[0].issue_ref).toBe('number');

    const snapshots = fs.readdirSync(archiveDir);
    expect(snapshots).toHaveLength(1);
    const snapshot = JSON.parse(fs.readFileSync(path.join(archiveDir, snapshots[0]), 'utf-8'));
    expect(snapshot.findings[0].issue_ref).toBe('715');
  });

  test('re-running against an already-clean ledger is a no-op (idempotent)', () => {
    const dir = makeTempDir('migrate-ledger-schema-');
    tempDirs.push(dir);
    const livePath = path.join(dir, 'findings-ledger.json');
    const archiveDir = path.join(dir, 'archive');
    fs.writeFileSync(
      livePath,
      JSON.stringify({ findings: [{ id: 'F-1', issue_ref: 715, pr_ref: null }] }),
    );

    const first = runMigration(livePath, archiveDir);
    expect(first.changed).toBe(0);

    const second = runMigration(livePath, archiveDir);
    expect(second.changed).toBe(0);
    expect(second.before).toBe(1);
  });
});

describe('legacy status migration (issue 1734)', () => {
  const legacy = [
    { id: 'F-a', issue_ref: 1, pr_ref: null, status: 'archived' },
    { id: 'F-r', issue_ref: 1, pr_ref: null, status: 'retracted', reason: 'kept reason' },
    { id: 'F-w', issue_ref: 1, pr_ref: null, status: 'wontfix', reason: null },
    { id: 'F-x', issue_ref: 1, pr_ref: null, status: 'fixed' },
    { id: 'F-b', issue_ref: 1, pr_ref: null, status: 'wontfix', reason: '   ' },
  ];

  test('rewrites legacy statuses and fills a blank reason on outcome targets only', () => {
    const { migrated, changed } = migrateFindings(legacy);
    expect(migrated.map((f) => f.status)).toEqual(['resolved', 'wrong', 'not-worth', 'fixed-in-pr', 'not-worth']);
    expect(changed).toBe(5);
    const byId = Object.fromEntries(migrated.map((f) => [f.id, f as Record<string, unknown>]));
    expect(byId['F-r'].reason).toBe('kept reason');
    expect(byId['F-w'].reason).toBe('migrated from legacy status "wontfix"');
    expect(byId['F-b'].reason).toBe('migrated from legacy status "wontfix"');
    expect('reason' in byId['F-a']).toBe(false);
    expect('reason' in byId['F-x']).toBe(false);
  });

  test('a legacy ledger migrates through runMigration without a guard refusal, then is idempotent', () => {
    const dir = makeTempDir('migrate-ledger-status-');
    try {
      const livePath = path.join(dir, 'findings-ledger.json');
      const archiveDir = path.join(dir, 'archive');
      fs.writeFileSync(livePath, JSON.stringify({ findings: legacy }));
      expect(runMigration(livePath, archiveDir).changed).toBe(5);
      expect(runMigration(livePath, archiveDir).changed).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('migrate-ledger-schema CLI (--ledger flag)', () => {
  const scriptPath = path.resolve(import.meta.dir, 'migrate-ledger-schema.ts');
  const repoLedgerPath = path.resolve(import.meta.dir, '..', '.blackhole', 'findings-ledger.json');

  const runCli = (args: string[]) =>
    Bun.spawnSync(['bun', 'run', scriptPath, ...args], {
      cwd: path.resolve(import.meta.dir, '..'),
      stdout: 'pipe',
      stderr: 'pipe',
    });

  test('--ledger <tmp consumer ledger> rewrites legacy statuses and leaves plugin ledger untouched', () => {
    const dir = makeTempDir('migrate-ledger-cli-');
    try {
      const target = path.join(dir, 'findings-ledger.json');
      fs.writeFileSync(
        target,
        JSON.stringify({
          findings: [
            { id: 'F-1', issue_ref: 1, pr_ref: null, status: 'archived' },
            { id: 'F-2', issue_ref: 2, pr_ref: null, status: 'fixed' },
          ],
        }),
      );
      const repoSnapshot = fs.existsSync(repoLedgerPath) ? fs.readFileSync(repoLedgerPath, 'utf-8') : null;

      const res = runCli(['--ledger', target]);
      expect(res.exitCode).toBe(0);
      expect(res.stdout.toString()).toContain('2/2 rows changed');

      const updated = JSON.parse(fs.readFileSync(target, 'utf-8'));
      expect(updated.findings.map((f: { status: string }) => f.status)).toEqual(['resolved', 'fixed-in-pr']);
      expect(fs.readdirSync(path.join(dir, 'archive'))).toHaveLength(1);
      if (repoSnapshot !== null) {
        expect(fs.readFileSync(repoLedgerPath, 'utf-8')).toBe(repoSnapshot);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('missing, unreadable, relative, or malformed --ledger exits non-zero with one line', () => {
    const dir = makeTempDir('migrate-ledger-cli-err-');
    try {
      const missing = path.join(dir, 'absent.json');
      const rMissing = runCli(['--ledger', missing]);
      expect(rMissing.exitCode).not.toBe(0);
      expect(rMissing.stderr.toString().trim().split('\n')).toHaveLength(1);

      const unreadable = path.join(dir, 'unreadable.json');
      fs.writeFileSync(unreadable, JSON.stringify({ findings: [] }));
      fs.chmodSync(unreadable, 0o000);
      try {
        // root bypasses file mode bits, so there the file stays readable and the case does not apply
        let modeEnforced = true;
        try {
          fs.accessSync(unreadable, fs.constants.R_OK);
          modeEnforced = false;
        } catch {
          modeEnforced = true;
        }
        if (modeEnforced) {
          const rUnreadable = runCli(['--ledger', unreadable]);
          expect(rUnreadable.exitCode).not.toBe(0);
          expect(rUnreadable.stderr.toString().trim().split('\n')).toHaveLength(1);
        }
      } finally {
        fs.chmodSync(unreadable, 0o644);
      }

      const rRelative = runCli(['--ledger', 'relative/findings-ledger.json']);
      expect(rRelative.exitCode).not.toBe(0);
      expect(rRelative.stderr.toString().trim().split('\n')).toHaveLength(1);

      const rMissingVal = runCli(['--ledger']);
      expect(rMissingVal.exitCode).not.toBe(0);
      expect(rMissingVal.stderr.toString().trim().split('\n')).toHaveLength(1);

      const rUnknown = runCli(['--bogus']);
      expect(rUnknown.exitCode).not.toBe(0);
      expect(rUnknown.stderr.toString().trim().split('\n')).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
