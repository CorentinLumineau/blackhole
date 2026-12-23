import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { promoteFindings, promotionTitle, tagPattern, type PatternRow, type PromotionAdapter } from './finding-promotion.ts';
import type { ForgeIssue, IssueCreateParams, IssueListFilter } from './forge-adapter/types.ts';

const row = (overrides: Partial<PatternRow> & { id: string }): PatternRow => ({
  vcode: 'V-DRY-01',
  status: 'open',
  file: 'src/a.ts',
  line: 3,
  summary: `summary of ${overrides.id}`,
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

  test('lists each finding with its location and ends with the Pareto line', async () => {
    const body = await bodyOf([row({ id: 'F-00001', summary: 'asks `@someone`\nto look' }), row({ id: 'F-00002', file: 'src/b.ts', line: null })]);
    expect(body).toContain('- `F-00001` (`V-DRY-01`) at `src/a.ts:3`: `asks @someone to look`');
    expect(body).toContain('- `F-00002` (`V-DRY-01`) at `src/b.ts`: `summary of F-00002`');
    expect(body.endsWith('Pareto: gain=6 effort=4 priority=42')).toBe(true);
  });

  test('keeps the summary of a security finding out of the public body', async () => {
    const body = await bodyOf([row({ id: 'F-00001', vcode: 'V-SEC-01', summary: 'leaks-the-token' }), row({ id: 'F-00002', vcode: 'V-SEC-01', summary: 'leaks-the-key' })]);
    expect(body).toContain('F-00002');
    expect(body).not.toContain('leaks-the');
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
