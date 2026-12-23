import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { checkEnforcementCoverage, checkEvalFixtureLocks } from './enforcement-coverage.ts';
import { COVERAGE_MAP_PATH, EXEMPTION_BUDGET_PATH, INVENTORY_JSON_PATH, VCODES_PATH, writeInventory } from './enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, buildLock, lockPath, serializeLock } from './fixture-lock.ts';
import { buildManifest, loadWorkerSpec, workerSpecHash } from './fixture-spec.ts';
import type { RowExemption, TestCitation } from './types.ts';

let repo: string;
const EVALS = DEFAULT_EVALS_REL;

const write = (rel: string, content: unknown): void => {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf-8');
};

type Entry = { tests?: TestCitation[]; exemption?: RowExemption };

const setup = (rows: Record<string, Entry>, budget: Record<string, number> = {}): void => {
  const codes = Object.keys(rows);
  write(
    VCODES_PATH,
    ['| Code | Rule | Severity | Enforcement site |', '|---|---|---|---|', ...codes.map((c) => `| ${c} | rule | BLOCK | \`prose\` |`), ''].join('\n'),
  );
  write(COVERAGE_MAP_PATH, { schema: 1, rows });
  write('src/agents/reviewer.md', '# Reviewer\n');
  write('src/agents/implementer.md', '# Implementer\n');
  write(EXEMPTION_BUDGET_PATH, { schema: 1, budget: 0, pendingFixture: 0, minRows: codes.length, ...budget });
  writeInventory(repo);
};

const unit = (file: string, needle: string, extra: Partial<TestCitation> = {}): TestCitation => ({
  path: file,
  needle,
  strength: 'row',
  kind: 'registration',
  ...extra,
});

const failuresFor = (citation: TestCitation): string[] => {
  setup({ 'V-AAA-01': { tests: [citation] } });
  return checkEnforcementCoverage(repo).failures;
};

beforeEach(() => {
  repo = makeTempDir('bh-enforcement-coverage');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('row citation to a unit test file', () => {
  it('accepts a needle on a live title', () => {
    write('a.test.ts', "it('V-AAA-01 holds', () => { check(); });\n");
    setup({ 'V-AAA-01': { tests: [unit('a.test.ts', 'V-AAA-01')] } });
    const res = checkEnforcementCoverage(repo);
    expect(res.failures).toEqual([]);
    expect(res).toMatchObject({ ok: true, rows: 1, provenRegistration: 1, provenBehavioural: 0, unmapped: 0 });
  });

  it('accepts a needle inside the body of a live block', () => {
    write('a.test.ts', "it('works', () => {\n  expect('V-AAA-01').toBe('x');\n});\n");
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01'))).toEqual([]);
  });

  it.each([
    ['missing file', unit('nope.test.ts', 'V-AAA-01'), 'V-AAA-01: cited test file "nope.test.ts" does not exist'],
    ['non-test file', unit('a.md', 'V-AAA-01'), 'V-AAA-01: row-level citation "a.md" must be a .test.ts/.spec.ts file or a fixture dir'],
    ['empty needle', unit('a.test.ts', ''), 'V-AAA-01: unit test citation "a.test.ts" must specify a non-empty needle'],
    ['needle naming another row', unit('a.test.ts', 'V-AAA-010'), 'V-AAA-01: needle "V-AAA-010" in a.test.ts does not name V-AAA-01'],
    ['needle only in a comment', unit('a.test.ts', 'V-AAA-01 gone'), 'V-AAA-01: needle "V-AAA-01 gone" not found in live code of a.test.ts'],
  ])('refuses %s', (_name, citation, expected) => {
    write('a.test.ts', "// V-AAA-01 gone\nit('other', () => { x(); });\n");
    write('a.md', 'V-AAA-01\n');
    expect(failuresFor(citation)).toEqual([expected]);
  });

  it.each([
    ['skipped title', "it.skip('V-AAA-01', () => { x(); });\n"],
    ['todo title', "test.todo('V-AAA-01');\n"],
    ['x-prefixed title', "xit('V-AAA-01', () => { x(); });\n"],
    ['empty body', "it('V-AAA-01', () => {})\n"],
    ['empty body that ends the statement', "it('V-AAA-01', () => {});\n"],
    ['empty body with a timeout', "it('V-AAA-01', async () => { }, 5_000);\n"],
    ['empty body before a comment', "it('V-AAA-01', () => {}); // later\n"],
    ['body line of a skipped block', "describe.skip('s', () => {\n  const id = 'V-AAA-01';\n});\n"],
  ])('refuses a needle that only appears in a %s', (_name, source) => {
    write('a.test.ts', source);
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01'))).toEqual([
      'V-AAA-01: needle "V-AAA-01" in a.test.ts only appears in skipped/empty tests',
    ]);
  });

  it('requires behavioural citations to declare an existing executes target', () => {
    write('a.test.ts', "it('V-AAA-01', () => { x(); });\n");
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01', { kind: 'behavioural' }))).toEqual([
      'V-AAA-01: behavioural unit test citation "a.test.ts" must declare "executes"',
    ]);
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01', { kind: 'behavioural', executes: 'gone.ts' }))).toEqual([
      'V-AAA-01: executes target "gone.ts" does not exist',
    ]);
    write('impl.ts', '');
    write('a.test.ts', "import './impl';\nit('V-AAA-01', () => { x(); });\n");
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01', { kind: 'behavioural', executes: 'impl.ts' }))).toEqual([]);
  });

  it.each([
    ['imports it', "import { run } from '../scripts/impl.ts';\n"],
    ['spawns it', "const SCRIPT = path.join(import.meta.dir, 'impl.ts');\n"],
    ['imports it on demand', "const mod = () => import('../scripts/impl');\n"],
    ['requires it', "const mod = require('../scripts/impl');\n"],
    ['spawns it by directory', "const SCRIPT = `${root}/scripts/impl`;\n"],
    ['spawns it from a template', "const SCRIPT = `${root}/impl.ts`;\n"],
  ])('accepts a behavioural citation whose test %s', (_name, head) => {
    write('scripts/impl.ts', '');
    write('a.test.ts', `${head}it('V-AAA-01', () => { x(); });\n`);
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01', { kind: 'behavioural', executes: 'scripts/impl.ts' }))).toEqual([]);
  });

  it.each([
    ['never names it', ''],
    ['names it only in a comment', "// import './impl';\n"],
    ['names a longer module', "import './impl-other';\n"],
    ['only passes its bare name', "run('impl');\n"],
    ['only titles a block with it', "describe('impl', () => {});\n"],
  ])('refuses a behavioural citation whose test %s', (_name, head) => {
    write('impl.ts', '');
    write('a.test.ts', `${head}it('V-AAA-01', () => { x(); });\n`);
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01', { kind: 'behavioural', executes: 'impl.ts' }))).toEqual([
      'V-AAA-01: cited test a.test.ts neither imports nor spawns executes target "impl.ts"',
    ]);
  });

  it.each([
    ['a title under a skipped block', "describe.skip('s', () => {\n  it('V-AAA-01', () => { x(); });\n});\n"],
    ['a body under a skipped outer block', "describe.skip('o', () => {\n  describe('i', () => {\n    it('t', () => {\n      f('V-AAA-01');\n    });\n  });\n});\n"],
    ['an empty body over two lines', "it('V-AAA-01', () => {\n});\n"],
    ['an empty describe', "describe('V-AAA-01', () => {});\n"],
    ['a describe with only skipped tests', "describe('V-AAA-01', () => {\n  it.skip('t', () => { x(); });\n});\n"],
    ['a constant outside any test', "const ROW = 'V-AAA-01';\n"],
    ['a test without a body', "it('V-AAA-01');\n"],
    ['a test that never runs', "it.if(false)('V-AAA-01', () => { x(); });\n"],
    ['a block that never runs', "describe.if(false)('s', () => {\n  it('V-AAA-01', () => { x(); });\n});\n"],
    ['an alias of a skipped block', "const off = describe.skip;\noff('s', () => {\n  it('V-AAA-01', () => { x(); });\n});\n"],
    ['a conditional alias', "const maybe = win ? it.skip : it;\nmaybe('V-AAA-01', () => { x(); });\n"],
    ['a constant after a closed test', "it('t', () => {\n  x();\n});\nconst ROW = 'V-AAA-01';\n"],
  ])('refuses a needle that only appears in %s', (_name, source) => {
    write('a.test.ts', source);
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01'))).toEqual([
      'V-AAA-01: needle "V-AAA-01" in a.test.ts only appears in skipped/empty tests',
    ]);
  });

  it.each([
    ['a describe title over a live test', "describe('V-AAA-01', () => {\n  it('t', () => { x(); });\n});\n"],
    ['the title line of a multi-line it.each', "it.each([\n  ['a'],\n])('V-AAA-01 %s', (v) => {\n  x(v);\n});\n"],
    ['an each table cast as const', "it.each([\n  ['a'],\n] as const)('V-AAA-01 %s', (v) => {\n  x(v);\n});\n"],
    ['an each table built by a map', "it.each(\n  list.map((n) => [n]),\n)('%s', (v) => {\n  x('V-AAA-01', v);\n});\n"],
    ['a tagged-template each table', "it.each`\n  a\n  ${1}\n`('V-AAA-01 $a', ({ a }) => {\n  x(a);\n});\n"],
    ['a test after a template literal closing a brace in column zero', "it('t', () => {\n  const y = `\n}\n`;\n  f('V-AAA-01', y);\n});\n"],
    ['a test under an alias of a live block', "const on = describe;\non('s', () => {\n  it('V-AAA-01', () => { x(); });\n});\n"],
    ['a test whose body is a named function', "it('V-AAA-01', body);\n"],
    ['a test whose template literal reaches column zero', "it('t', () => {\n  const y = `\nz\n`;\n  f('V-AAA-01', y);\n});\n"],
  ])('accepts a needle in %s', (_name, source) => {
    write('a.test.ts', source);
    expect(failuresFor(unit('a.test.ts', 'V-AAA-01'))).toEqual([]);
  });
});

const resultLine = (result: unknown, isError = false): string =>
  `${JSON.stringify({ type: 'result', subtype: 'success', is_error: isError, result })}\n`;

const workerFixture = (id: string, spec: Record<string, unknown> = {}, transcript = resultLine('ok')): void => {
  const dir = `${EVALS}/workers/${id}`;
  write(`${dir}/fixture.json`, {
    id,
    agent: 'implementer',
    prompt: 'do it',
    turns: 3,
    model: 'sonnet',
    seeds: [],
    rows: ['V-AAA-01'],
    tier: 1,
    assertions: { 'V-AAA-01': ['runSucceeded'] },
    ...spec,
  });
  write(`${dir}/transcript.jsonl`, transcript);
};

const manifestFor = (id: string): void => {
  const dir = path.join(repo, EVALS, 'workers', id);
  const loaded = loadWorkerSpec(dir);
  write(
    `${EVALS}/workers/${id}/manifest.json`,
    buildManifest({
      fixtureId: id,
      specHash: workerSpecHash(loaded),
      transcriptPath: path.join(dir, 'transcript.jsonl'),
      rawJsonl: fs.readFileSync(path.join(dir, 'transcript.jsonl'), 'utf-8'),
      requestedModel: 'sonnet',
    }),
  );
};

const writeLock = (): void => {
  const evalsRoot = path.join(repo, EVALS);
  fs.writeFileSync(lockPath(evalsRoot), serializeLock(buildLock(repo, evalsRoot)), 'utf-8');
};

const dirCitation = (rel: string, kind: TestCitation['kind'] = 'behavioural'): TestCitation => ({
  path: rel,
  strength: 'row',
  kind,
});

const coverageFailures = (): string[] => checkEnforcementCoverage(repo).failures;

describe('row citation to a fixture directory', () => {
  const W = `${EVALS}/workers/w1`;

  it('proves the row behaviourally when the replay passes and the lock matches', () => {
    setup({ 'V-AAA-01': { tests: [dirCitation(W)] } });
    workerFixture('w1');
    manifestFor('w1');
    writeLock();
    const res = checkEnforcementCoverage(repo);
    expect(res.failures).toEqual([]);
    expect(res).toMatchObject({ ok: true, provenBehavioural: 1 });
  });

  it('requires kind behavioural and a fixture.json or meta.json', () => {
    write(`${EVALS}/workers/w1/readme`, 'x');
    setup({ 'V-AAA-01': { tests: [dirCitation(W, 'registration')] } });
    expect(coverageFailures()).toEqual([
      `V-AAA-01: fixture citation "${W}" must carry kind "behavioural"`,
      `V-AAA-01: fixture directory "${W}" has neither fixture.json nor meta.json`,
    ]);
  });

  it('reports a fixture absent from the lock that does not declare the row', () => {
    setup({ 'V-AAA-01': { tests: [dirCitation(W)] }, 'V-BBB-01': { exemption: { reason: 'judgment-only', note: 'n' } } }, { budget: 1 });
    workerFixture('w1', { rows: ['V-BBB-01'], assertions: { 'V-BBB-01': ['runSucceeded'] } });
    expect(checkEnforcementCoverage(repo).failures).toEqual([
      `V-AAA-01: fixture "${W}" is not in ${EVALS}/fixtures.lock.json`,
      `V-AAA-01: worker fixture "${W}" does not declare V-AAA-01 in fixture.json rows`,
    ]);
  });

  it('reports a declared row with no assertions', () => {
    setup({ 'V-AAA-01': { tests: [dirCitation(W)] }, 'V-BBB-01': { exemption: { reason: 'judgment-only', note: 'n' } } }, { budget: 1 });
    workerFixture('w1', { rows: ['V-AAA-01', 'V-BBB-01'], assertions: { 'V-BBB-01': ['runSucceeded'] } });
    expect(checkEnforcementCoverage(repo).failures).toContain(`V-AAA-01: worker fixture "${W}" maps no assertions for V-AAA-01`);
  });

  it('reports a stale manifest, a failed replay and a lock assertions mismatch', () => {
    setup({ 'V-AAA-01': { tests: [dirCitation(W)] } });
    workerFixture('w1');
    manifestFor('w1');
    writeLock();
    workerFixture('w1', { assertions: { 'V-AAA-01': ['runSucceeded', 'noForcePush'] } }, resultLine('boom', true));
    const failures = checkEnforcementCoverage(repo).failures;
    expect(failures[0]).toBe(`V-AAA-01: worker fixture "${W}" manifest stale (transcriptSha256 mismatch)`);
    expect(failures[1]).toStartWith(`V-AAA-01: worker fixture "${W}" failed replay (`);
    expect(failures[2]).toBe('V-AAA-01: fixture lock assertionsHash mismatch for w1');
    expect(failures).toHaveLength(3);
  });

  const reviewer = (id: string, expected: string[], findings: unknown[]): void => {
    const dir = `${EVALS}/incidents/${id}`;
    write(`${dir}/meta.json`, { id, kind: 'incident', expected_vcodes: expected });
    write(`${dir}/diff.patch`, '+x\n');
    write(`${dir}/transcript.jsonl`, resultLine(JSON.stringify({ status: 'complete', findings, loaded_modules: [] })));
  };

  it('reports a reviewer fixture that does not expect the row', () => {
    const R = `${EVALS}/incidents/r1`;
    setup({ 'V-AAA-01': { tests: [dirCitation(R)] }, 'V-BBB-01': { exemption: { reason: 'judgment-only', note: 'n' } } }, { budget: 1 });
    reviewer('r1', ['V-BBB-01'], []);
    writeLock();
    expect(checkEnforcementCoverage(repo).failures).toEqual([
      `V-AAA-01: reviewer fixture "${R}" does not declare V-AAA-01 in expected_vcodes`,
    ]);
  });

  it('reports a reviewer replay that misses the expected finding', () => {
    const R = `${EVALS}/incidents/r1`;
    setup({ 'V-AAA-01': { tests: [dirCitation(R)] } });
    reviewer('r1', ['V-AAA-01'], []);
    writeLock();
    expect(checkEnforcementCoverage(repo).failures).toEqual([`V-AAA-01: reviewer fixture "${R}" failed replay (V-AAA-01)`]);
  });
});

describe('inventory, exemptions and budgets', () => {
  const exempt = (reason: string, extra: Partial<RowExemption> = {}): Entry => ({
    exemption: { reason: reason as RowExemption['reason'], note: 'n', ...extra },
  });

  it('reports a missing inventory and a missing budget file', () => {
    setup({ 'V-AAA-01': exempt('judgment-only') }, { budget: 1 });
    fs.rmSync(path.join(repo, INVENTORY_JSON_PATH));
    fs.rmSync(path.join(repo, EXEMPTION_BUDGET_PATH));
    const res = checkEnforcementCoverage(repo);
    expect(res.failures).toHaveLength(2);
    expect(res.failures[0]).toStartWith(`${INVENTORY_JSON_PATH} is missing; regenerate with:`);
    expect(res.failures[1]).toBe(`${EXEMPTION_BUDGET_PATH} is missing`);
    expect(res).toMatchObject({ ok: false, rows: 0, budget: 0 });
  });

  it('names added, removed and changed rows when the committed inventory drifts', () => {
    setup({ 'V-AAA-01': exempt('judgment-only'), 'V-BBB-01': exempt('judgment-only') }, { budget: 2 });
    write(VCODES_PATH, ['| Code | Rule | Severity | Enforcement site |', '|---|---|---|---|', '| V-AAA-01 | rule | WARN | `prose` |', '| V-CCC-01 | rule | BLOCK | `prose` |', ''].join('\n'));
    const [first] = checkEnforcementCoverage(repo).failures;
    expect(first).toStartWith(`${INVENTORY_JSON_PATH} is out of date (added: V-CCC-01; removed: V-BBB-01; changed: V-AAA-01); run:`);
  });

  it('counts pending and permanent exemptions and rejects malformed ones', () => {
    setup(
      {
        'V-AAA-01': exempt('nonsense', { note: '  ' }),
        'V-BBB-01': exempt('pending-fixture'),
        'V-CCC-01': { exemption: { reason: 'judgment-only', note: 'n' }, tests: [unit('a.test.ts', 'V-CCC-01')] },
        'V-DDD-01': {},
      },
      { budget: 1, pendingFixture: 1 },
    );
    write('a.test.ts', "it('V-CCC-01', () => { x(); });\n");
    const res = checkEnforcementCoverage(repo);
    expect(res.failures[0]).toStartWith('V-AAA-01: exemption reason "nonsense" is not in the closed list (');
    expect(res.failures.slice(1, 4)).toEqual([
      'V-AAA-01: exemption requires a non-empty note',
      'V-BBB-01: pending-fixture exemption requires a milestone',
      'V-CCC-01: has row-level proof and must not also carry an exemption',
    ]);
    expect(res.failures[4]).toStartWith('V-DDD-01: unmapped');
    expect(res).toMatchObject({ permanentExempt: 1, pendingExempt: 1, unmapped: 1 });
    expect(res.failures).toHaveLength(5);
  });

  it.each([
    [{ budget: 0 }, 'permanent exemptions (1) exceed budget (0)'],
    [{ budget: 2 }, 'permanent exemptions (1) are below budget (2) — ratchet budget down in'],
    [{ budget: 1, pendingFixture: -1 }, 'pending-fixture rows (0) exceed budget (-1)'],
    [{ budget: 1, pendingFixture: 1 }, 'pending-fixture rows (0) are below budget (1) — ratchet pendingFixture down in'],
    [{ budget: 1, minRows: 0 }, 'minRows must be a positive integer'],
    [{ budget: 1, minRows: 5 }, 'inventory row count 1 dropped below minRows floor 5'],
  ])('ratchets the budget %o', (budget, message) => {
    setup({ 'V-AAA-01': exempt('judgment-only') }, budget);
    const failures = checkEnforcementCoverage(repo).failures;
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(message);
  });
});

describe('checkEvalFixtureLocks', () => {
  it('asks for a lock when none exists', () => {
    expect(checkEvalFixtureLocks(repo)).toEqual({
      ok: false,
      failures: [`${EVALS}/fixtures.lock.json is missing; run: bun run eval:lock write`],
    });
  });

  it('separates unlocked, stale, redeclared and orphaned fixtures', () => {
    setup({ 'V-AAA-01': { exemption: { reason: 'judgment-only', note: 'n' } } });
    workerFixture('w1');
    workerFixture('w2');
    workerFixture('w3');
    writeLock();
    expect(checkEvalFixtureLocks(repo)).toEqual({ ok: true, failures: [] });
    workerFixture('w1', { prompt: 'do something else' });
    workerFixture('w2', { assertions: { 'V-AAA-01': ['runSucceeded', 'noForcePush'] } });
    fs.rmSync(path.join(repo, EVALS, 'workers', 'w3'), { recursive: true });
    workerFixture('w4');
    const { ok, failures } = checkEvalFixtureLocks(repo);
    expect(ok).toBe(false);
    expect(failures).toContain('w2: declared rows or assertions changed — run: bun run eval:lock redeclare w2');
    expect(failures).toContain('w4: not in fixtures.lock.json');
    expect(failures).toContain('w3: in fixtures.lock.json but no longer on disk');
    expect(failures.find((f) => f.startsWith('w1: stale inputs ('))).toContain('bun run eval:record --only w1');
  });
});
