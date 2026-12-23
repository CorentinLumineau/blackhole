import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { findLedgerSchemaDrift } from './checks/ledger-schema.check.ts';
import { coerceRefValue, migrateFindings, resolveLedgerPaths, runMigration } from './migrate-ledger-schema.ts';
import { withTempDir } from './lib/test-fixtures.ts';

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

  test('legacy deferred_to_issue status rewrites to deferred, keeping the issue number and injecting no reason', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-d', issue_ref: 1, pr_ref: null, status: 'deferred_to_issue', deferred_to_issue: 42 },
    ]);
    expect(migrated[0]).toEqual({ id: 'F-d', issue_ref: 1, pr_ref: null, status: 'deferred', deferred_to_issue: 42 });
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

  test('normalizes #N refs, dash placeholders, cross-repo refs, legacy verification_mode, legacy statuses, and same-repo deferred URLs', () => {
    const { migrated, changed } = migrateFindings(
      [
        { id: 'F-12', issue_ref: '#5142', pr_ref: '#5247', verification_mode: 'static' },
        { id: 'F-13', issue_ref: '-', pr_ref: '--', verification_mode: 'read' },
        { id: 'F-14', issue_ref: 'blackhole#1169', pr_ref: 'blackhole#1172', status: 'superseded' },
        { id: 'F-15', issue_ref: 'CorentinLumineau/blackhole#88', pr: 'blackhole#99', status: 'accepted', notes: 'accepted by orchestrator' },
        { id: 'F-16', issue_ref: 100, pr_ref: null, status: 'noted' },
        { id: 'F-17', issue_ref: 100, pr_ref: null, status: 'intentional', accepted_reason: 'expected carry' },
        { id: 'F-18', issue_ref: 100, pr_ref: null, status: 'accepted', reason: 'line one\nline two' },
        {
          id: 'F-19',
          issue_ref: 100,
          pr_ref: null,
          status: 'deferred',
          deferred_to_issue: 'https://github.com/CorentinLumineau/monorepo/issues/5512',
        },
        {
          id: 'F-20',
          issue_ref: 100,
          pr_ref: null,
          status: 'deferred',
          deferred_to_issue: 'https://github.com/corentinlumineau/Monorepo/issues/5513/',
        },
        {
          id: 'F-21',
          issue_ref: 100,
          pr_ref: null,
          status: 'deferred',
          deferred_to_issue: '#5514',
        },
      ],
      { repo: 'CorentinLumineau/monorepo' },
    );
    expect(changed).toBe(10);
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
    expect('reason' in byId['F-14']).toBe(false);
    expect(byId['F-15']).toMatchObject({
      issue_ref: null,
      external_issue_ref: 'CorentinLumineau/blackhole#88',
      pr_ref: null,
      external_pr_ref: 'blackhole#99',
      status: 'intentional',
      reason: 'accepted by orchestrator',
    });
    expect('pr' in byId['F-15']).toBe(false);
    expect(byId['F-16']).toMatchObject({ status: 'not-worth', reason: 'migrated from legacy status "noted"' });
    expect(byId['F-17']).toMatchObject({ status: 'intentional', reason: 'expected carry' });
    expect(byId['F-18']).toMatchObject({ status: 'intentional', reason: 'line one line two' });
    expect(byId['F-19']).toMatchObject({ deferred_to_issue: 5512 });
    expect(byId['F-20']).toMatchObject({ deferred_to_issue: 5513 });
    expect(byId['F-21']).toMatchObject({ deferred_to_issue: 5514 });

    // Migrated output is clean under V-LEDGER-01 and idempotent on re-run.
    expect(findLedgerSchemaDrift(migrated)).toEqual([]);
    const second = migrateFindings(migrated, { repo: 'CorentinLumineau/monorepo' });
    expect(second.changed).toBe(0);
    expect(second.migrated).toEqual(migrated);
  });

  test('leaves other-repo deferred_to_issue URLs, PR URLs, and URLs without repo option untouched', () => {
    const input = [
      {
        id: 'F-other',
        issue_ref: 100,
        pr_ref: null,
        status: 'deferred',
        deferred_to_issue: 'https://github.com/CorentinLumineau/other-repo/issues/99',
      },
      {
        id: 'F-pr-url',
        issue_ref: 100,
        pr_ref: null,
        status: 'deferred',
        deferred_to_issue: 'https://github.com/CorentinLumineau/monorepo/pull/99',
      },
    ];
    const withRepo = migrateFindings(input, { repo: 'CorentinLumineau/monorepo' });
    expect(withRepo.changed).toBe(0);
    expect(withRepo.migrated[0].deferred_to_issue).toBe('https://github.com/CorentinLumineau/other-repo/issues/99');
    expect(withRepo.migrated[1].deferred_to_issue).toBe('https://github.com/CorentinLumineau/monorepo/pull/99');

    const withoutRepo = migrateFindings([
      {
        id: 'F-norepo',
        issue_ref: 100,
        pr_ref: null,
        status: 'deferred',
        deferred_to_issue: 'https://github.com/CorentinLumineau/monorepo/issues/5512',
      },
    ]);
    expect(withoutRepo.changed).toBe(0);
    expect(withoutRepo.migrated[0].deferred_to_issue).toBe('https://github.com/CorentinLumineau/monorepo/issues/5512');
  });

  test('canonical verification_mode values and absent verification_mode are untouched', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-v1', issue_ref: 1, pr_ref: null, verification_mode: 'executed' },
      { id: 'F-v2', issue_ref: 1, pr_ref: null, verification_mode: 'reasoned' },
      { id: 'F-v3', issue_ref: 1, pr_ref: null },
    ]);
    expect(changed).toBe(0);
    expect('verification_mode' in migrated[2]).toBe(false);
  });

  test('fills fallback reason on an outcome status missing reason without alternate notes', () => {
    const { migrated, changed } = migrateFindings([
      { id: 'F-o1', issue_ref: 1, pr_ref: null, status: 'wrong' },
      { id: 'F-o2', issue_ref: 1, pr_ref: null, status: 'not-worth', resolution: 'out of scope' },
    ]);
    expect(changed).toBe(2);
    expect((migrated[0] as Record<string, unknown>).reason).toBe('migrated: missing outcome reason for "wrong"');
    expect((migrated[1] as Record<string, unknown>).reason).toBe('out of scope');
  });
});

describe('coerceRefValue', () => {
  test('normalizes numeric strings, #N, dash placeholders, cross-repo refs, and pass-through values', () => {
    expect(coerceRefValue('F-1', 'issue_ref', undefined)).toEqual({ coerced: undefined });
    expect(coerceRefValue('F-1', 'issue_ref', null)).toEqual({ coerced: null });
    expect(coerceRefValue('F-1', 'issue_ref', 42)).toEqual({ coerced: 42 });
    expect(coerceRefValue('F-1', 'issue_ref', '42')).toEqual({ coerced: 42 });
    expect(coerceRefValue('F-1', 'issue_ref', '#5142')).toEqual({ coerced: 5142 });
    expect(coerceRefValue('F-1', 'pr_ref', ' #5247 ')).toEqual({ coerced: 5247 });
    expect(coerceRefValue('F-1', 'issue_ref', '-')).toEqual({ coerced: null });
    expect(coerceRefValue('F-1', 'pr_ref', ' - ')).toEqual({ coerced: null });
    expect(coerceRefValue('F-1', 'issue_ref', 'blackhole#1169')).toEqual({
      coerced: null,
      externalRef: 'blackhole#1169',
    });
    expect(coerceRefValue('F-1', 'pr_ref', 'CorentinLumineau/blackhole#1172')).toEqual({
      coerced: null,
      externalRef: 'CorentinLumineau/blackhole#1172',
    });
  });

  test.each(['not-a-number', '#abc', '-123', '-#123', 'repo#', '', '   ', 'a/b/c#1', true, {}])(
    'rejects unrecognized value %j',
    (bad) => {
      expect(() => coerceRefValue('F-bad', 'issue_ref', bad)).toThrow(/F-bad.*issue_ref/);
    },
  );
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

  test('reads sibling config.json repo to normalize same-repo deferred_to_issue URLs end-to-end', () => {
    const dir = makeTempDir('migrate-ledger-config-');
    tempDirs.push(dir);
    const livePath = path.join(dir, 'findings-ledger.json');
    const archiveDir = path.join(dir, 'archive');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'CorentinLumineau/monorepo' }));
    fs.writeFileSync(
      livePath,
      JSON.stringify({
        findings: [
          {
            id: 'F-1',
            issue_ref: '#10',
            pr_ref: '-',
            status: 'deferred',
            verification_mode: 'read',
            deferred_to_issue: 'https://github.com/CorentinLumineau/monorepo/issues/5512',
          },
          {
            id: 'F-2',
            issue_ref: 'blackhole#77',
            pr_ref: null,
            status: 'superseded',
          },
        ],
      }),
    );

    const first = runMigration(livePath, archiveDir);
    expect(first).toEqual({ before: 2, changed: 2 });

    const written = JSON.parse(fs.readFileSync(livePath, 'utf-8'));
    expect(written.findings[0]).toMatchObject({
      issue_ref: 10,
      pr_ref: null,
      verification_mode: 'reasoned',
      deferred_to_issue: 5512,
    });
    expect(written.findings[1]).toMatchObject({
      issue_ref: null,
      external_issue_ref: 'blackhole#77',
      status: 'resolved',
    });
    expect(findLedgerSchemaDrift(written.findings)).toEqual([]);

    expect(runMigration(livePath, archiveDir).changed).toBe(0);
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

  test('prints a one-line stderr note when sibling config.json is missing, lacks repo, or is unreadable; silent when repo is set', () => {
    const url = 'https://github.com/CorentinLumineau/monorepo/issues/5512';
    const makeLedger = (dir: string) => {
      const target = path.join(dir, 'findings-ledger.json');
      fs.writeFileSync(
        target,
        JSON.stringify({
          findings: [
            { id: 'F-1', issue_ref: 100, pr_ref: null, status: 'deferred', deferred_to_issue: url },
          ],
        }),
      );
      return target;
    };

    const dirMissing = makeTempDir('migrate-ledger-noconfig-');
    const dirNoRepo = makeTempDir('migrate-ledger-norepo-');
    const dirBlankRepo = makeTempDir('migrate-ledger-blankrepo-');
    const dirBadJson = makeTempDir('migrate-ledger-badconfig-');
    const dirWithRepo = makeTempDir('migrate-ledger-withrepo-');
    try {
      // Missing config.json
      const targetMissing = makeLedger(dirMissing);
      const rMissing = runCli(['--ledger', targetMissing]);
      expect(rMissing.exitCode).toBe(0);
      const missingLines = rMissing.stderr.toString().trim().split('\n');
      expect(missingLines).toHaveLength(1);
      expect(missingLines[0]).toContain('config.json');
      expect(missingLines[0]).toContain('deferred_to_issue');
      expect(JSON.parse(fs.readFileSync(targetMissing, 'utf-8')).findings[0].deferred_to_issue).toBe(url);

      // config.json missing repo key
      fs.writeFileSync(path.join(dirNoRepo, 'config.json'), JSON.stringify({}));
      const targetNoRepo = makeLedger(dirNoRepo);
      const rNoRepo = runCli(['--ledger', targetNoRepo]);
      expect(rNoRepo.exitCode).toBe(0);
      const noRepoLines = rNoRepo.stderr.toString().trim().split('\n');
      expect(noRepoLines).toHaveLength(1);
      expect(noRepoLines[0]).toContain('config.json');
      expect(noRepoLines[0]).toContain('repo');
      expect(noRepoLines[0]).toContain('deferred_to_issue');
      expect(JSON.parse(fs.readFileSync(targetNoRepo, 'utf-8')).findings[0].deferred_to_issue).toBe(url);

      // config.json with whitespace-only repo
      fs.writeFileSync(path.join(dirBlankRepo, 'config.json'), JSON.stringify({ repo: '   ' }));
      const targetBlankRepo = makeLedger(dirBlankRepo);
      const rBlankRepo = runCli(['--ledger', targetBlankRepo]);
      expect(rBlankRepo.exitCode).toBe(0);
      const blankRepoLines = rBlankRepo.stderr.toString().trim().split('\n');
      expect(blankRepoLines).toHaveLength(1);
      expect(blankRepoLines[0]).toContain('repo');
      expect(blankRepoLines[0]).toContain('deferred_to_issue');

      // Malformed config.json
      fs.writeFileSync(path.join(dirBadJson, 'config.json'), '{not-json');
      const targetBadJson = makeLedger(dirBadJson);
      const rBadJson = runCli(['--ledger', targetBadJson]);
      expect(rBadJson.exitCode).toBe(0);
      const badJsonLines = rBadJson.stderr.toString().trim().split('\n');
      expect(badJsonLines).toHaveLength(1);
      expect(badJsonLines[0]).toContain('config.json');
      expect(badJsonLines[0]).toContain('deferred_to_issue');

      // config.json with valid repo -> no stderr note, URL coerced to number
      fs.writeFileSync(path.join(dirWithRepo, 'config.json'), JSON.stringify({ repo: 'CorentinLumineau/monorepo' }));
      const targetWithRepo = makeLedger(dirWithRepo);
      const rWithRepo = runCli(['--ledger', targetWithRepo]);
      expect(rWithRepo.exitCode).toBe(0);
      expect(rWithRepo.stderr.toString().trim()).toBe('');
      expect(rWithRepo.stdout.toString()).toContain('1/1 rows changed');
      expect(JSON.parse(fs.readFileSync(targetWithRepo, 'utf-8')).findings[0].deferred_to_issue).toBe(5512);
    } finally {
      for (const dir of [dirMissing, dirNoRepo, dirBlankRepo, dirBadJson, dirWithRepo]) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('resolveLedgerPaths and config notes', () => {
  test('resolves an absolute ledger file, else the checkout ledger', () => {
    withTempDir('migrate-paths-', (dir) => {
      const ledger = path.join(dir, 'findings-ledger.json');
      fs.writeFileSync(ledger, '{}');
      expect(resolveLedgerPaths(['--ledger', ledger])).toEqual({ livePath: ledger, archiveDir: path.join(dir, 'archive') });
      const checkout = path.resolve(import.meta.dirname, '..');
      expect(resolveLedgerPaths([])).toEqual({
        livePath: path.join(checkout, '.blackhole', 'findings-ledger.json'),
        archiveDir: path.join(checkout, '.blackhole', 'archive'),
      });
      for (const [argv, message] of [
        [['--nope'], 'unknown flag(s): --nope'],
        [['extra'], 'unexpected positional argument'],
        [['--ledger'], '--ledger requires an absolute path'],
        [['--ledger', 'rel.json'], '--ledger must be an absolute path, got "rel.json"'],
        [['--ledger', path.join(dir, 'absent.json')], 'ledger file not found'],
        [['--ledger', dir], 'ledger path is not a file'],
      ] as const) {
        expect(() => resolveLedgerPaths([...argv])).toThrow(message);
      }
    });
  });

  test.each([
    ['absent', null, 'sibling config.json not found'],
    ['without a repo', '{"repo":"  "}', 'lacks a non-empty "repo"'],
    ['unreadable', '{bad', 'could not be read'],
  ])('notes a sibling config.json that is %s', (_name, content, message) => {
    withTempDir('migrate-note-', (dir) => {
      const ledger = path.join(dir, 'findings-ledger.json');
      fs.writeFileSync(ledger, JSON.stringify({ findings: [] }));
      if (content !== null) fs.writeFileSync(path.join(dir, 'config.json'), content);
      const notes: string[] = [];
      expect(runMigration(ledger, path.join(dir, 'archive'), { onNote: (n) => notes.push(n) })).toEqual({ before: 0, changed: 0 });
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain(message);
    });
  });
});
