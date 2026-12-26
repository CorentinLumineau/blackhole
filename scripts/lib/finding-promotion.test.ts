import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { promoteFindings, promotionTitle, tagPattern, titleFiler, type PatternRow, type PromotionAdapter } from './finding-promotion.ts';
import type { ForgeIssue, IssueCreateParams, IssueListFilter } from './forge-adapter/types.ts';

const row = (overrides: Partial<PatternRow> & { id: string }): PatternRow => ({
  vcode: 'V-DRY-01',
  status: 'open',
  file: 'src/a.ts',
  line: 3,
  summary: `free text of ${overrides.id}`,
  pattern: 'copied-parser',
  ...overrides,
});

const issue = (number: number, title: string, state: 'OPEN' | 'CLOSED' = 'OPEN'): ForgeIssue => ({ number, title, state, body: '', labels: [], milestone: null });

const fakeAdapter = (existing: ForgeIssue[] = []) => {
  const created: IssueCreateParams[] = [];
  const adapter: PromotionAdapter = {
    issueList: async (filter: IssueListFilter = {}) => {
      const state = filter.state ?? 'open';
      return existing.filter((i) => state === 'all' || i.state === state.toUpperCase()).slice(0, filter.limit);
    },
    issueCreate: async (params) => {
      created.push(params);
      return issue(900 + created.length, params.title);
    },
  };
  return { adapter, created };
};

let dir: string;
let ledgerPath: string;

beforeEach(() => {
  dir = makeTempDir('promotion-');
  ledgerPath = path.join(dir, 'findings-ledger.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (findings: PatternRow[]) => fs.writeFileSync(ledgerPath, JSON.stringify({ next_id: 100, findings }));
const read = (): PatternRow[] => JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')).findings;
const promote = (adapter: PromotionAdapter, extra: { dryRun?: boolean; config?: object } = {}) => promoteFindings({ ledgerPath, adapter, config: {}, ...extra });

describe('recurrence rule', () => {
  test('two distinct findings of one vcode and pattern file exactly one issue and stamp both rows', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const { adapter, created } = fakeAdapter();
    await promote(adapter);
    expect(created.map((c) => c.title)).toEqual(['[Kaizen] promote: copied-parser']);
    expect(read().map((f) => f.promotion_issue)).toEqual([901, 901]);
  });

  test('one finding alone, or the same id twice, files nothing', async () => {
    for (const findings of [[row({ id: 'F-00001' })], [row({ id: 'F-00001' }), row({ id: 'F-00001' })]]) {
      write(findings);
      const { adapter, created } = fakeAdapter();
      await promote(adapter);
      expect(created).toEqual([]);
      expect(read()).toEqual(findings);
    }
  });

  test('a different vcode or a different pattern is not the same lesson', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002', vcode: 'V-KISS-01' }), row({ id: 'F-00003', pattern: 'other-lesson', vcode: 'V-SOLID-01' })]);
    const { adapter, created } = fakeAdapter();
    await promote(adapter);
    expect(created).toEqual([]);

    write([row({ id: 'F-00001' }), row({ id: 'F-00002', pattern: 'other-lesson' })]);
    await promote(adapter);
    expect(created).toEqual([]);
  });

  test('rows without a pattern are never grouped', async () => {
    write([row({ id: 'F-00001', pattern: undefined }), row({ id: 'F-00002', pattern: undefined })]);
    const { adapter, created } = fakeAdapter();
    await promote(adapter);
    expect(created).toEqual([]);
  });

  test('a third finding files no second issue and carries the same number', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const { adapter, created } = fakeAdapter();
    await promote(adapter);
    write([...read(), row({ id: 'F-00003' })]);
    await promote(adapter);
    expect(created).toHaveLength(1);
    expect(read().map((f) => f.promotion_issue)).toEqual([901, 901, 901]);
  });

  test('a second vcode of a promoted pattern is stamped with the existing number', async () => {
    write([row({ id: 'F-00001', promotion_issue: 7 }), row({ id: 'F-00002', vcode: 'V-KISS-01' }), row({ id: 'F-00003', vcode: 'V-KISS-01' })]);
    const { adapter, created } = fakeAdapter();
    await promote(adapter);
    expect(created).toEqual([]);
    expect(read().map((f) => f.promotion_issue)).toEqual([7, 7, 7]);
  });

  test('a closed issue with the exact title is reused: no second issue after a lost stamp', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const { adapter, created } = fakeAdapter([issue(12, promotionTitle('copied-parser'), 'CLOSED')]);
    await promote(adapter);
    expect(created).toEqual([]);
    expect(read().map((f) => f.promotion_issue)).toEqual([12, 12]);
  });

  test('a title that only starts with the pattern is another lesson', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const { adapter, created } = fakeAdapter([issue(12, promotionTitle('copied-parser-longer'))]);
    await promote(adapter);
    expect(created).toHaveLength(1);
  });

  test('a finding judged wrong, intentional or not worth it does not count', async () => {
    for (const status of ['wrong', 'intentional', 'not-worth', 'retracted']) {
      write([row({ id: 'F-00001' }), row({ id: 'F-00002', status, reason: 'judged' })]);
      const { adapter, created } = fakeAdapter();
      await promote(adapter);
      expect(created).toEqual([]);
    }
  });

  test('a dry run names the due pattern, calls no forge and writes nothing', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const before = fs.readFileSync(ledgerPath, 'utf-8');
    const { adapter, created } = fakeAdapter();
    const result = await promote(adapter, { dryRun: true });
    expect(result.due).toEqual(['copied-parser']);
    expect(created).toEqual([]);
    expect(fs.readFileSync(ledgerPath, 'utf-8')).toBe(before);
  });
});

describe('a ledger that changes during a promotion', () => {
  const change = (patch: (ledger: { next_id: number; findings: PatternRow[] }) => void) => {
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8'));
    patch(ledger);
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  };

  test('keeps what another writer changed or added between the read and the stamp', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' }), row({ id: 'F-00003', pattern: undefined })]);
    const { adapter } = fakeAdapter();
    await promote({
      issueList: async (filter) => {
        change((ledger) => { ledger.next_id = 142; ledger.findings[2]!.status = 'resolved'; });
        return adapter.issueList(filter);
      },
      issueCreate: async (params) => {
        change((ledger) => { ledger.findings.push(row({ id: 'F-00004' })); });
        return adapter.issueCreate(params);
      },
    });
    expect(read().map((f) => [f.id, f.status, f.promotion_issue])).toEqual([
      ['F-00001', 'open', 901],
      ['F-00002', 'open', 901],
      ['F-00003', 'resolved', undefined],
      ['F-00004', 'open', 901],
    ]);
    expect(JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')).next_id).toBe(142);
  });

  test('a pattern that was not written by --tag-pattern and is no slug files nothing', async () => {
    write([row({ id: 'F-00001', pattern: 'Free Text' }), row({ id: 'F-00002', pattern: 'Free Text' })]);
    const { adapter, created } = fakeAdapter();
    await expect(promote(adapter)).rejects.toThrow('kebab-case');
    expect(created).toEqual([]);
  });
});

describe('the filed issue', () => {
  const bodyOf = async (findings: PatternRow[]) => {
    write(findings);
    const { adapter, created } = fakeAdapter();
    await promote(adapter);
    return created[0]!.body;
  };

  test('names the ladder in order and refuses a written rule alone', async () => {
    const body = await bodyOf([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const at = ['1. Types', '2. Module boundaries', '3. Zero-baseline lint', '4. CI test'].map((rung) => body.indexOf(rung));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(body).toContain('A written rule alone is never the answer.');
  });

  test('lists each finding with its place in the repository and ends with the Pareto line', async () => {
    const body = await bodyOf([row({ id: 'F-00001', file: 'src/@scope/a.ts' }), row({ id: 'F-00002', file: 'src/b.ts', line: null })]);
    expect(body).toContain('\n- `F-00001` (`V-DRY-01`) at `src/@scope/a.ts:3`\n');
    expect(body).toContain('\n- `F-00002` (`V-DRY-01`) at `src/b.ts`\n');
    expect(body.endsWith('Pareto: gain=6 effort=4 priority=42')).toBe(true);
  });

  test('never publishes a summary, a path outside the repository or the place of a security finding', async () => {
    const outside = ['/srv/someone/a.ts', '~/a.ts', 'C:\\someone\\a.ts', '\\\\host\\a.ts', '../someone/a.ts', 'src/../../someone/a.ts', '.blackhole/x.log:/srv/someone/a.ts', 'see /srv/someone/a.ts', '`/srv/someone/a.ts`', ' /srv/someone/a.ts', 'src//srv/someone/a.ts'];
    const rows = outside.map((file, i) => row({ id: `F-${10_000 + i}`, file }));
    const body = await bodyOf([...rows, row({ id: 'F-00002', vcode: 'V-SEC-01', file: 'src/open-door.ts' })]);
    for (const { id } of rows) expect(body).toContain(`\n- \`${id}\` (\`V-DRY-01\`)\n`);
    expect(body).toContain('\n- `F-00002` (`V-SEC-01`)\n');
    expect(body).not.toMatch(/free text|someone|open-door/);
  });

  test('publishes an id, a code and a line only in the shape the ledger gives them', async () => {
    const secret = '/srv/someone';
    const body = await bodyOf([
      row({ id: 'F-00001' }),
      row({ id: 'F-00002', line: secret as unknown as number }),
      row({ id: 'F-00003', vcode: `see ${secret}`, file: 'src/open-door.ts' }),
      row({ id: 'F-00004', vcode: ' v-sec-01', file: 'src/open-door.ts' }),
      row({ id: `F-00005 ${secret}` }),
      row({ id: 6 as unknown as string }),
    ]);
    expect(body).toContain('\n- `F-00002` (`V-DRY-01`) at `src/a.ts`\n');
    expect(body).toContain('\n- `F-00003`\n- `F-00004`\n');
    expect(body).toContain('\n- an id that is not in the ledger format (`V-DRY-01`) at `src/a.ts:3`\n');
    expect(body).toContain('\n- `6` (`V-DRY-01`) at `src/a.ts:3`\n');
    expect(body).not.toMatch(/someone|open-door/);
  });

  test('carries the campaign scope labels, the campaign label and the Pareto label', async () => {
    write([row({ id: 'F-00001' }), row({ id: 'F-00002' })]);
    const { adapter, created } = fakeAdapter();
    await promote(adapter, { config: { scope_labels: ['area/cli', 'team/x'], issue_labels: { campaign: 'team/x' } } });
    expect(created[0]!.labels).toEqual(['area/cli', 'team/x', 'pareto:P3']);
  });
});

describe('tagPattern', () => {
  test('writes the pattern on the named rows only', () => {
    write([row({ id: 'F-00001', pattern: undefined }), row({ id: 'F-00002', pattern: undefined })]);
    tagPattern(ledgerPath, ['F-00002'], 'copied-parser');
    expect(read().map((f) => f.pattern)).toEqual([undefined, 'copied-parser']);
  });

  test('a row moved to another pattern drops the promotion of the old one', () => {
    write([row({ id: 'F-00001', promotion_issue: 7 }), row({ id: 'F-00002', promotion_issue: 7 })]);
    tagPattern(ledgerPath, ['F-00001'], 'other-lesson');
    tagPattern(ledgerPath, ['F-00002'], 'copied-parser');
    expect(read().map((f) => f.promotion_issue)).toEqual([undefined, 7]);
  });

  test('an unknown id or a bad slug throws and writes nothing', () => {
    write([row({ id: 'F-00001', pattern: undefined })]);
    const before = fs.readFileSync(ledgerPath, 'utf-8');
    expect(() => tagPattern(ledgerPath, ['F-00001', 'F-00099'], 'copied-parser')).toThrow('F-00099');
    expect(() => tagPattern(ledgerPath, ['F-00001'], 'Copied Parser')).toThrow('kebab-case');
    expect(() => tagPattern(ledgerPath, [], 'copied-parser')).toThrow('--ids');
    expect(fs.readFileSync(ledgerPath, 'utf-8')).toBe(before);
  });
});

describe('titleFiler', () => {
  test('a repeated title files once and the second call reuses the first number', async () => {
    const { adapter, created } = fakeAdapter();
    const file = await titleFiler(adapter);
    const params: IssueCreateParams = { title: 'T', body: 'b', labels: [] };
    expect(await file(params)).toEqual({ number: 901, reused: false });
    expect(await file(params)).toEqual({ number: 901, reused: true });
    expect(created).toHaveLength(1);
  });
});
