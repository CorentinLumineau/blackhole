import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { DEVIATIONS_PATH, coveredFindings, parseDeviations, type Deviation, type HuntFinding } from './deviations.ts';
import { withTempDir } from './test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8');

const deviation: Deviation = {
  id: 'D-001',
  topic: 'inline-parser',
  reference: 'the parser module of the reference repository',
  reason: 'one caller,\nso a module would add a file and no reuse',
  paths: ['scripts/lib/*.ts'],
  keywords: ['Parser module', 'inlined parser'],
  decided_on: '2026-12-23',
  source: 'issue 1',
};

const finding = (over: Partial<HuntFinding> = {}): HuntFinding => ({
  file: 'scripts/lib/a.ts',
  line: 3,
  summary: 'Move this into a parser module',
  rationale: 'the reference does',
  severity: 'MEDIUM',
  verification: 'CONFIRMED',
  ...over,
});

const journal = (deviations: unknown[]) => ({ schema_version: 1, deviations });

describe('parseDeviations', () => {
  test('accepts the committed journal and a complete entry', () => {
    expect(() => parseDeviations(JSON.parse(read(DEVIATIONS_PATH)))).not.toThrow();
    expect(parseDeviations(journal([deviation]))).toEqual([deviation]);
  });

  test('requires every field the schema requires, and no other', () => {
    const { required } = JSON.parse(read('schemas/deviations.json')).$defs.deviation;
    expect([...required].sort()).toEqual(Object.keys(deviation).sort());
    for (const field of required) {
      expect(() => parseDeviations(journal([{ ...deviation, [field]: undefined }]))).toThrow(`deviations[0]: invalid ${field}`);
    }
    expect(parseDeviations(journal([{ ...deviation, note: 'x' }]))).toHaveLength(1);
  });

  test.each([
    ['keywords', []],
    ['keywords', [' ']],
    ['paths', []],
    ['id', 'D-1'],
    ['topic', 'Inline Parser'],
    ['decided_on', 'yesterday'],
    ['reason', ''],
  ] as const)('refuses an entry whose %s is %j', (field, value) => {
    expect(() => parseDeviations(journal([{ ...deviation, [field]: value }]))).toThrow(`invalid ${field}`);
  });

  test('refuses an id used twice, and a file that is no journal', () => {
    expect(() => parseDeviations(journal([deviation, deviation]))).toThrow('D-001 is used twice');
    for (const other of [null, [], {}, { schema_version: 2, deviations: [] }]) expect(() => parseDeviations(other)).toThrow('schema_version');
  });
});

describe('coveredFindings', () => {
  const isCovered = (over: Partial<HuntFinding>): boolean => coveredFindings([finding(over)], [deviation]).length === 1;

  test('a finding on a recorded topic is returned with a one-line reason that names the entry', () => {
    expect(coveredFindings([finding()], [deviation])).toEqual([
      {
        file: 'scripts/lib/a.ts',
        line: 3,
        summary: 'Move this into a parser module',
        deviation: 'D-001',
        reason: 'deliberate deviation D-001: one caller, so a module would add a file and no reuse',
      },
    ]);
  });

  test('the keyword may stand in the rationale', () => {
    expect(isCovered({ summary: 'Split this', rationale: 'an INLINED PARSER is hard to test' })).toBe(true);
  });

  test('another topic in the same file, or the topic in another file, is still filed', () => {
    expect(isCovered({ summary: 'Dead branch' })).toBe(false);
    expect(isCovered({ file: 'scripts/a.ts' })).toBe(false);
    expect(coveredFindings([finding()], [])).toEqual([]);
  });

  test('a severe finding, one withheld as a security matter and an unconfirmed one are never covered', () => {
    for (const severity of ['BLOCK', 'HIGH']) expect(isCovered({ severity })).toBe(false);
    expect(isCovered({ rationale: 'withheld: exploitable' })).toBe(false);
    expect(isCovered({ verification: 'STALE' })).toBe(false);
    for (const severity of ['LOW', 'MEDIUM']) expect(isCovered({ severity })).toBe(true);
  });
});

describe('the command', () => {
  const run = (journalText: string | null, findingsText: string, extra: string[] = []) => {
    let result = { code: -1, out: '', err: '' };
    withTempDir('deviations', (dir) => {
      const findings = path.join(dir, 'findings.json');
      fs.writeFileSync(findings, findingsText);
      if (journalText !== null) {
        fs.mkdirSync(path.join(dir, path.dirname(DEVIATIONS_PATH)), { recursive: true });
        fs.writeFileSync(path.join(dir, DEVIATIONS_PATH), journalText);
      }
      const p = Bun.spawnSync([process.execPath, path.join(REPO_ROOT, 'scripts/lib/deviations.ts'), '--repo-root', dir, '--findings', findings, ...extra], { stdout: 'pipe', stderr: 'pipe' });
      result = { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
    });
    return result;
  };
  const wave = JSON.stringify({ findings: [finding(), finding({ summary: 'Dead branch' })] });

  test('prints the covered findings of a hunter result', () => {
    const { code, out } = run(JSON.stringify(journal([deviation])), wave);
    expect(code).toBe(0);
    expect(JSON.parse(out).covered.map((c: { deviation: string }) => c.deviation)).toEqual(['D-001']);
  });

  test('a repository without a journal covers nothing', () => {
    const { code, out } = run(null, wave);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ covered: [] });
  });

  test('a journal or a result that cannot be read fails, and so does an unknown flag', () => {
    expect(run('{', wave)).toMatchObject({ code: 1, out: '', err: expect.stringContaining(DEVIATIONS_PATH) });
    expect(run(JSON.stringify(journal([{ id: 'D-001' }])), wave)).toMatchObject({ code: 1, out: '' });
    expect(run(null, '{}')).toMatchObject({ code: 1, out: '' });
    expect(run(null, wave, ['--finding', 'x']).code).toBe(2);
  });
});

describe('the documents', () => {
  test('the hunt reads the journal after its dedup and before its gate', () => {
    const loop = read('src/references/phase-loop.md');
    const at = ['2. **Dedup.**', 'scripts/lib/deviations.ts', '3. **Gate + file.**'].map((anchor) => loop.indexOf(anchor));
    expect(at[0]).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const step = loop.slice(at[0], at[2]).replace(/\s+/g, ' ');
    expect(step).toMatch(/save the `CONFIRMED` findings that are left/);
    expect(step).toMatch(/`status: intentional`.*never file it/);
    const before = loop.slice(loop.indexOf('**Broken-journal no-op'), loop.indexOf('1. **Spawn.**')).replace(/\s+/g, ' ');
    expect(before).toMatch(/On a non-zero exit.*skip this turn's hunt wave.*no hunter spawned and `hunt_state` untouched/);
  });

  test.each(['src/agents/planner.md', 'src/agents/investigator.md'])('%s asks for the benchmark and the three options', (file) => {
    const text = read(file).replace(/\s+/g, ' ');
    expect(text).toMatch(/benchmark on the target before/);
    expect(text).toMatch(/align with it, record the deviation in `documentation\/reference\/deviations\.json`, or fix the reference/);
  });

  test('the decision record refuses both existing ledgers', () => {
    const record = read('documentation/decisions/ADR-142-deliberate-deviations-have-their-own-journal.md');
    const alternatives = record.slice(record.indexOf('## Alternatives Considered'), record.indexOf('## Consequences'));
    expect(alternatives).toMatch(/\*\*A row of the findings ledger/);
    expect(alternatives).toMatch(/\*\*A ruling in the owner rulings ledger/);
  });
});
