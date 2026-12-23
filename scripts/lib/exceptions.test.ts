import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { MIGRATION, REGISTER_PATH, expiryTitle, fileExpired, registerFindings, type ExceptionRow, type LiveList } from './exceptions.ts';
import type { ForgeIssue, IssueCreateParams } from './forge-adapter/types.ts';
import { withTempDir } from './test-fixtures.ts';

const TODAY = '2026-12-23';
const row = (over: Partial<ExceptionRow> = {}): ExceptionRow => ({ list: 'A_ALLOWLIST', key: 'a.ts', 'approved-by': 'a person', until: '2027-01-31', ...over });
const lists: LiveList[] = [{ list: 'A_ALLOWLIST', file: 'x.ts', keys: ['a.ts'] }];
const findings = (exceptions: ExceptionRow[], over: Partial<Parameters<typeof registerFindings>[1]> = {}, not_exceptions: { list: string; file: string; reason: string }[] = []): string[] =>
  registerFindings({ exceptions, not_exceptions }, { lists, filled: ['x.ts A_ALLOWLIST'], today: TODAY, ...over });

describe('registerFindings', () => {
  test('an exception with an approver and a day to come is no finding, its last day included', () => {
    expect(findings([row()])).toEqual([]);
    expect(findings([row({ until: TODAY })])).toEqual([]);
  });

  test.each([
    [{ 'approved-by': undefined }, 'no approved-by'],
    [{ 'approved-by': ' ' }, 'no approved-by'],
    [{ until: undefined }, 'until is not a date'],
    [{ until: 'next spring' }, 'until is not a date'],
    [{ until: '2027-02-30' }, 'until is not a date'],
    [{ until: '2027-1-31' }, 'until is not a date'],
    [{ until: '2026-12-22' }, 'ended on 2026-12-22'],
  ] as const)('a row with %j is a finding', (over, message) => {
    expect(findings([row(over as Partial<ExceptionRow>)])).toEqual([expect.stringContaining(`A_ALLOWLIST "a.ts": ${message}`)]);
  });

  test('an entry without a row, a row without an entry and a row written twice are findings', () => {
    expect(findings([])).toEqual([`A_ALLOWLIST "a.ts": no row in ${REGISTER_PATH}`]);
    expect(findings([row(), row({ key: 'gone.ts' })])).toEqual(['A_ALLOWLIST "gone.ts": the exception is gone, remove its row']);
    expect(findings([row(), row()])).toEqual(['A_ALLOWLIST "a.ts": registered twice']);
  });

  test('a filled list must be registered or named as no exception, with a reason and only while it exists', () => {
    const filled = ['x.ts A_ALLOWLIST', 'y.ts B_BASELINE'];
    const other = { list: 'B_BASELINE', file: 'y.ts', reason: 'a measurement' };
    expect(findings([row()], { filled })).toEqual([expect.stringContaining('y.ts B_BASELINE: a new list')]);
    expect(findings([row()], { filled }, [other])).toEqual([]);
    expect(findings([row()], { filled }, [{ ...other, reason: '' }])).toEqual(['y.ts B_BASELINE: not_exceptions gives no reason']);
    expect(findings([row()], {}, [other])).toEqual([expect.stringContaining('y.ts B_BASELINE: named in not_exceptions but not in the code')]);
  });

  test('a second file cannot hide a list behind a known name', () => {
    expect(findings([row()], { filled: ['x.ts A_ALLOWLIST', 'z.ts A_ALLOWLIST'] })).toEqual([expect.stringContaining('z.ts A_ALLOWLIST: a new list')]);
  });

  test('a migration row cannot be extended', () => {
    expect(findings([row({ 'approved-by': MIGRATION.approver, until: MIGRATION.until })])).toEqual([]);
    expect(findings([row({ 'approved-by': MIGRATION.approver, until: '2027-03-24' })])).toEqual([expect.stringContaining('a migration row ends on 2027-03-23 at the latest')]);
    expect(findings([row({ until: '2027-03-24' })])).toEqual([]);
  });
});

describe('fileExpired', () => {
  const past = { until: '2026-12-01' };
  const fake = (existing: ForgeIssue[] = []) => {
    const created: IssueCreateParams[] = [];
    let opened = 0;
    const openAdapter = () => {
      opened++;
      return {
        issueList: async ({ state = 'open' }: { state?: string } = {}) => existing.filter((i) => state === 'all' || i.state === state.toUpperCase()),
        issueCreate: async (params: IssueCreateParams) => {
          created.push(params);
          const issue: ForgeIssue = { number: 50 + created.length, title: params.title, body: params.body, state: 'CLOSED', labels: [], milestone: null };
          existing.push(issue);
          return issue;
        },
      };
    };
    return { created, openAdapter, opened: () => opened };
  };
  const file = (exceptions: ExceptionRow[], openAdapter: ReturnType<typeof fake>['openAdapter']) =>
    fileExpired({ exceptions, not_exceptions: [] }, { today: TODAY, config: { issue_labels: { campaign: 'team/x' } }, openAdapter });

  test('two expired entries of one list and day make one issue that names both, and a rerun makes none', async () => {
    const { created, openAdapter } = fake();
    const rows = [row(past), row({ ...past, key: 'b.ts' }), row({ key: 'c.ts' })];
    const title = expiryTitle('A_ALLOWLIST', past.until);
    expect(await file(rows, openAdapter)).toEqual([{ title, number: 51, reused: false }]);
    expect(created).toHaveLength(1);
    expect(created[0]!.body).toContain('- `a.ts`\n- `b.ts`\n');
    expect(created[0]!.body).not.toContain('c.ts');
    expect(created[0]!.body).toEndWith('Pareto: gain=5 effort=2 priority=45');
    expect(created[0]!.labels).toEqual(['team/x', 'pareto:P3']);
    expect(await file(rows, openAdapter)).toEqual([{ title, number: 51, reused: true }]);
    expect(created).toHaveLength(1);
  });

  test('another list or another day is another issue', async () => {
    const { created, openAdapter } = fake();
    await file([row(past), row({ ...past, list: 'B_BASELINE' }), row({ until: '2026-12-02' })], openAdapter);
    expect(created).toHaveLength(3);
  });

  test('with nothing expired no forge is called', async () => {
    const { openAdapter, opened } = fake();
    expect(await file([row()], openAdapter)).toEqual([]);
    expect(opened()).toBe(0);
  });
});

describe('the command', () => {
  const run = (args: string[]) => {
    const p = Bun.spawnSync([process.execPath, path.join(import.meta.dirname, 'exceptions.ts'), ...args], { stdout: 'pipe', stderr: 'pipe' });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };

  test('does nothing without a register, and without an expired entry', () => {
    withTempDir('exceptions', (dir) => {
      const campaign = path.join(dir, '.blackhole');
      fs.mkdirSync(campaign);
      fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify({ repo: 'owner/consumer', forge: 'github' }));
      const args = ['--file-expired', '--campaign-dir', campaign];
      expect(run(args)).toEqual({ code: 0, out: `No ${REGISTER_PATH} in this repository.\n`, err: '' });
      fs.mkdirSync(path.join(dir, path.dirname(REGISTER_PATH)), { recursive: true });
      fs.writeFileSync(path.join(dir, REGISTER_PATH), JSON.stringify({ exceptions: [row({ until: '9999-12-31' })], not_exceptions: [] }));
      expect(run(args)).toEqual({ code: 0, out: 'No exception has expired.\n', err: '' });
      fs.writeFileSync(path.join(dir, REGISTER_PATH), '{}');
      expect(run(args)).toMatchObject({ code: 1, err: expect.stringContaining(REGISTER_PATH) });
    });
  });

  test.each([[[]], [['--file-expired']], [['--file-expired', '--campaign-dir', '.blackhole']], [['--file-expired', '--campaign-dir', '/x', '--dry-run']]])('refuses %j', (args) => {
    expect(run(args).code).toBe(2);
  });
});
