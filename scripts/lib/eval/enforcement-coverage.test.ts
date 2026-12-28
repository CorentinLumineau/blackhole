import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkOfflineBehaviourReplay } from '../../checks/enforcement-coverage.check.ts';
import { makeTempDir } from '../fs.ts';
import { checkEnforcementCoverage, checkEvalFixtureLocks } from './enforcement-coverage.ts';
import * as enforcementInventory from './enforcement-inventory.ts';
import { COVERAGE_MAP_PATH, EXEMPTION_BUDGET_PATH, INVENTORY_JSON_PATH, VCODES_PATH, writeInventory } from './enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, buildLock, lockPath, serializeLock } from './fixture-lock.ts';
import { buildManifest, loadWorkerSpec, workerSpecHash } from './fixture-spec.ts';
import * as replay from './replay.ts';
import * as testProof from './test-proof.ts';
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

  const reviewer = (id: string, expected: string[], findings: unknown[], kind: 'incident' | 'clean' = 'incident'): void => {
    const dir = `${EVALS}/${kind === 'clean' ? 'clean' : 'incidents'}/${id}`;
    write(`${dir}/meta.json`, { id, kind, expected_vcodes: expected });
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

  it('reports the BLOCK findings of a failed clean fixture cited as proof', () => {
    const R = `${EVALS}/clean/c1`;
    setup({ 'V-AAA-01': { tests: [dirCitation(R)] } });
    reviewer('c1', ['V-AAA-01'], [{ vcode: 'V-AAA-01', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 'false positive' }], 'clean');
    writeLock();
    const reason = '1 unexpected BLOCK finding(s) on clean fixture';
    expect(checkEnforcementCoverage(repo).failures).toEqual([`V-AAA-01: reviewer fixture "${R}" failed replay (${reason})`]);
    expect(checkOfflineBehaviourReplay(repo).detail).toBe(`reviewer/c1: ${reason}`);
  });

  it('reports a reviewer fixture absent from the lock even when replay passes', () => {
    const R = `${EVALS}/incidents/r1`;
    setup({ 'V-AAA-01': { tests: [dirCitation(R)] } });
    reviewer('r1', ['V-AAA-01'], [{ vcode: 'V-AAA-01', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 'ok' }]);
    const res = checkEnforcementCoverage(repo);
    expect(res.ok).toBe(false);
    expect(res.provenBehavioural).toBe(1);
    expect(res.failures).toEqual([`V-AAA-01: fixture "${R}" is not in ${EVALS}/fixtures.lock.json`]);
  });

  it('reports a reviewer replay error when the transcript is unreadable', () => {
    const R = `${EVALS}/incidents/r1`;
    setup({ 'V-AAA-01': { tests: [dirCitation(R)] } });
    reviewer('r1', ['V-AAA-01'], []);
    writeLock();
    fs.rmSync(path.join(repo, R, 'transcript.jsonl'));
    const failures = checkEnforcementCoverage(repo).failures;
    expect(failures).toHaveLength(1);
    expect(failures[0]).toStartWith(`V-AAA-01: reviewer fixture "${R}" failed replay (`);
  });

  it('still validates a worker fixture when the citation carries kind registration', () => {
    setup({ 'V-AAA-01': { tests: [dirCitation(W, 'registration')] } });
    workerFixture('w1');
    manifestFor('w1');
    writeLock();
    const res = checkEnforcementCoverage(repo);
    expect(res.ok).toBe(false);
    expect(res.provenBehavioural).toBe(0);
    expect(res.provenRegistration).toBe(1);
    expect(res.failures).toEqual([`V-AAA-01: fixture citation "${W}" must carry kind "behavioural"`]);
  });

  it('counts a row with mixed registration and behavioural citations once as provenBehavioural', () => {
    write('impl.ts', 'export const ok = true;\n');
    write('a.test.ts', "import './impl';\nit('V-AAA-01', () => { x(); });\n");
    setup({
      'V-AAA-01': {
        tests: [
          unit('a.test.ts', 'V-AAA-01', { kind: 'registration' }),
          unit('a.test.ts', 'V-AAA-01', { kind: 'behavioural', executes: 'impl.ts' }),
        ],
      },
    });
    const res = checkEnforcementCoverage(repo);
    expect(res.failures).toEqual([]);
    expect(res).toMatchObject({ ok: true, rows: 1, provenBehavioural: 1, provenRegistration: 0 });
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

  it('reports a missing inventory while still validating rows when the budget exists', () => {
    setup({ 'V-AAA-01': exempt('pending-fixture', { milestone: 'wave-1' }) }, { pendingFixture: 1 });
    fs.rmSync(path.join(repo, INVENTORY_JSON_PATH));
    const res = checkEnforcementCoverage(repo);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]).toStartWith(`${INVENTORY_JSON_PATH} is missing; regenerate with:`);
    expect(res).toMatchObject({ ok: false, rows: 1, pendingExempt: 1, permanentExempt: 0 });
  });

  it('names added, removed and changed rows when the committed inventory drifts', () => {
    setup({ 'V-AAA-01': exempt('judgment-only'), 'V-BBB-01': exempt('judgment-only') }, { budget: 2 });
    write(VCODES_PATH, ['| Code | Rule | Severity | Enforcement site |', '|---|---|---|---|', '| V-AAA-01 | rule | WARN | `prose` |', '| V-CCC-01 | rule | BLOCK | `prose` |', ''].join('\n'));
    const [first] = checkEnforcementCoverage(repo).failures;
    expect(first).toStartWith(`${INVENTORY_JSON_PATH} is out of date (added: V-CCC-01; removed: V-BBB-01; changed: V-AAA-01); run:`);
  });

  it('formats single-category inventory drift without extraneous separators', () => {
    setup({ 'V-AAA-01': exempt('judgment-only') }, { budget: 1 });
    write(VCODES_PATH, ['| Code | Rule | Severity | Enforcement site |', '|---|---|---|---|', '| V-AAA-01 | updated rule | BLOCK | `prose` |', ''].join('\n'));
    const [first] = checkEnforcementCoverage(repo).failures;
    expect(first).toStartWith(`${INVENTORY_JSON_PATH} is out of date (changed: V-AAA-01); run:`);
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

  it('accepts valid pending-fixture exemptions and rejects whitespace-only milestones', () => {
    setup(
      {
        'V-AAA-01': exempt('pending-fixture', { milestone: 'eval-wave-2' }),
        'V-BBB-01': exempt('pending-fixture', { milestone: '   ' }),
      },
      { pendingFixture: 2 },
    );
    const res = checkEnforcementCoverage(repo);
    expect(res.failures).toEqual(['V-BBB-01: pending-fixture exemption requires a milestone']);
    expect(res).toMatchObject({ ok: false, pendingExempt: 2, permanentExempt: 0 });
  });

  it('ignores class-strength citations when classifying row proof vs exemption', () => {
    setup(
      {
        'V-AAA-01': {
          tests: [{ path: 'a.test.ts', strength: 'class', kind: 'registration' }],
          exemption: { reason: 'host-enforced', note: 'enforced by harness' },
        },
        'V-BBB-01': {
          tests: [{ path: 'a.test.ts', strength: 'class', kind: 'registration' }],
        },
      },
      { budget: 1 },
    );
    const res = checkEnforcementCoverage(repo);
    expect(res).toMatchObject({ ok: false, permanentExempt: 1, unmapped: 1, provenRegistration: 0 });
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]).toStartWith('V-BBB-01: unmapped');
  });

  it.each([
    [{ budget: 0 }, 'permanent exemptions (1) exceed budget (0)'],
    [{ budget: 2 }, 'permanent exemptions (1) are below budget (2) — ratchet budget down in'],
    [{ budget: 1, pendingFixture: -1 }, 'pending-fixture rows (0) exceed budget (-1)'],
    [{ budget: 1, pendingFixture: 1 }, 'pending-fixture rows (0) are below budget (1) — ratchet pendingFixture down in'],
    [{ budget: 1, minRows: 0 }, 'minRows must be a positive integer'],
    [{ budget: 1, minRows: -3 }, 'minRows must be a positive integer'],
    [{ budget: 1, minRows: 1.5 }, 'minRows must be a positive integer'],
    [{ budget: 1, minRows: 5 }, 'inventory row count 1 dropped below minRows floor 5'],
  ])('ratchets the budget %o', (budget, message) => {
    setup({ 'V-AAA-01': exempt('judgment-only') }, budget);
    const failures = checkEnforcementCoverage(repo).failures;
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(message);
  });

  it('reports minRows, permanent budget, and pending budget failures in order', () => {
    setup({ 'V-AAA-01': exempt('judgment-only') }, { minRows: 3, budget: 0, pendingFixture: 2 });
    const failures = checkEnforcementCoverage(repo).failures;
    expect(failures).toEqual([
      'inventory row count 1 dropped below minRows floor 3',
      'permanent exemptions (1) exceed budget (0)',
      `pending-fixture rows (0) are below budget (2) — ratchet pendingFixture down in ${EXEMPTION_BUDGET_PATH}`,
    ]);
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

describe('memoization across rows', () => {
  const readsMatching = (calls: unknown[][], suffix: string): number =>
    calls.filter(([filePath]) => typeof filePath === 'string' && filePath.replace(/\\/g, '/').endsWith(suffix)).length;

  const reviewer = (id: string, expected: string[], findings: unknown[]): void => {
    const dir = `${EVALS}/incidents/${id}`;
    write(`${dir}/meta.json`, { id, kind: 'incident', expected_vcodes: expected });
    write(`${dir}/diff.patch`, '+x\n');
    write(`${dir}/transcript.jsonl`, resultLine(JSON.stringify({ status: 'complete', findings, loaded_modules: [] })));
  };

  it('reads and parses a shared test file once across rows while preserving per-row diagnostics', () => {
    write('impl.ts', 'export const ok = true;\n');
    write(
      'shared.test.ts',
      [
        "import './impl';",
        '// V-AAA-04 comment only',
        "it('V-AAA-01 holds', () => { check(); });",
        "it('V-AAA-02 holds', () => { check(); });",
        "it.skip('V-AAA-03 skipped', () => { check(); });",
        '',
      ].join('\n'),
    );
    setup({
      'V-AAA-01': { tests: [unit('shared.test.ts', 'V-AAA-01', { kind: 'behavioural', executes: 'impl.ts' })] },
      'V-AAA-02': { tests: [unit('shared.test.ts', 'V-AAA-02')] },
      'V-AAA-03': { tests: [unit('shared.test.ts', 'V-AAA-03')] },
      'V-AAA-04': { tests: [unit('shared.test.ts', 'V-AAA-04')] },
    });

    const readSpy = spyOn(fs, 'readFileSync');
    const proofSpy = spyOn(testProof, 'readTestProof');
    const genInvSpy = spyOn(enforcementInventory, 'generateInventory');
    try {
      const res = checkEnforcementCoverage(repo);
      expect(res.ok).toBe(false);
      expect(res.provenBehavioural).toBe(1);
      expect(res.provenRegistration).toBe(3);
      expect(res.failures).toEqual([
        'V-AAA-03: needle "V-AAA-03" in shared.test.ts only appears in skipped/empty tests',
        'V-AAA-04: needle "V-AAA-04" not found in live code of shared.test.ts',
      ]);
      expect(readsMatching(readSpy.mock.calls, '/shared.test.ts')).toBe(1);
      expect(readsMatching(readSpy.mock.calls, `/${VCODES_PATH}`)).toBe(1);
      expect(proofSpy).toHaveBeenCalledTimes(1);
      expect(genInvSpy).toHaveBeenCalledTimes(1);
    } finally {
      readSpy.mockRestore();
      proofSpy.mockRestore();
      genInvSpy.mockRestore();
    }
  });

  it('replays a multi-row worker fixture once across passing and failing rows', () => {
    const W = `${EVALS}/workers/w1`;
    setup({
      'V-AAA-01': { tests: [dirCitation(W)] },
      'V-AAA-02': { tests: [dirCitation(W)] },
      'V-AAA-03': { tests: [dirCitation(W)] },
    });
    workerFixture('w1', {
      rows: ['V-AAA-01', 'V-AAA-02', 'V-AAA-03'],
      assertions: {
        'V-AAA-01': ['runSucceeded'],
        'V-AAA-02': ['runSucceeded'],
        'V-AAA-03': ['runSucceeded'],
      },
    });
    manifestFor('w1');
    writeLock();

    const passReadSpy = spyOn(fs, 'readFileSync');
    const passReplaySpy = spyOn(replay, 'replayWorkerFixture');
    try {
      const res = checkEnforcementCoverage(repo);
      expect(res.failures).toEqual([]);
      expect(res).toMatchObject({ ok: true, rows: 3, provenBehavioural: 3 });
      expect(passReplaySpy).toHaveBeenCalledTimes(1);
      expect(readsMatching(passReadSpy.mock.calls, '/w1/manifest.json')).toBe(1);
      // 1 read in checkManifestFreshness (SHA-256) + 1 read in replayWorkerFixture (not 2 * 3)
      expect(readsMatching(passReadSpy.mock.calls, '/w1/transcript.jsonl')).toBe(2);
    } finally {
      passReadSpy.mockRestore();
      passReplaySpy.mockRestore();
    }

    // Mutate fixture to trigger stale manifest, failed replay, and lock mismatch across all 3 rows
    workerFixture(
      'w1',
      {
        rows: ['V-AAA-01', 'V-AAA-02', 'V-AAA-03'],
        assertions: {
          'V-AAA-01': ['runSucceeded', 'noForcePush'],
          'V-AAA-02': ['runSucceeded'],
          'V-AAA-03': ['runSucceeded'],
        },
      },
      resultLine('boom', true),
    );
    const failReadSpy = spyOn(fs, 'readFileSync');
    const failReplaySpy = spyOn(replay, 'replayWorkerFixture');
    try {
      const failures = checkEnforcementCoverage(repo).failures;
      expect(failures).toHaveLength(9);
      for (const [i, id] of (['V-AAA-01', 'V-AAA-02', 'V-AAA-03'] as const).entries()) {
        expect(failures[i * 3]).toBe(`${id}: worker fixture "${W}" manifest stale (transcriptSha256 mismatch)`);
        expect(failures[i * 3 + 1]).toStartWith(`${id}: worker fixture "${W}" failed replay (`);
        expect(failures[i * 3 + 2]).toBe(`${id}: fixture lock assertionsHash mismatch for w1`);
      }
      expect(failReplaySpy).toHaveBeenCalledTimes(1);
      expect(readsMatching(failReadSpy.mock.calls, '/w1/manifest.json')).toBe(1);
      expect(readsMatching(failReadSpy.mock.calls, '/w1/transcript.jsonl')).toBe(2);
    } finally {
      failReadSpy.mockRestore();
      failReplaySpy.mockRestore();
    }
  });

  it('replays a multi-row reviewer fixture once and shares severityByRow without re-reading inventory json', () => {
    const R = `${EVALS}/incidents/r1`;
    const rows = ['V-AAA-01', 'V-AAA-02', 'V-AAA-03'];
    setup({
      'V-AAA-01': { tests: [dirCitation(R)] },
      'V-AAA-02': { tests: [dirCitation(R)] },
      'V-AAA-03': { tests: [dirCitation(R)] },
    });
    reviewer(
      'r1',
      rows,
      rows.map((vcode) => ({ vcode, severity: 'BLOCK', file: 'a.ts', line: 1, summary: vcode })),
    );
    writeLock();

    const passReadSpy = spyOn(fs, 'readFileSync');
    const passReplaySpy = spyOn(replay, 'replayReviewerFixture');
    try {
      const res = checkEnforcementCoverage(repo);
      expect(res.failures).toEqual([]);
      expect(res).toMatchObject({ ok: true, rows: 3, provenBehavioural: 3 });
      expect(passReplaySpy).toHaveBeenCalledTimes(1);
      const passedOpts = passReplaySpy.mock.calls[0]?.[1];
      expect(passedOpts?.severityByRow).toBeInstanceOf(Map);
      expect(passedOpts?.severityByRow?.get('V-AAA-01')).toBe('BLOCK');
      expect(readsMatching(passReadSpy.mock.calls, '/r1/transcript.jsonl')).toBe(1);
      // Only checkInventoryDrift reads enforcement-inventory.json; replayReviewerFixture reuses severityByRow
      expect(readsMatching(passReadSpy.mock.calls, `/${INVENTORY_JSON_PATH}`)).toBe(1);
    } finally {
      passReadSpy.mockRestore();
      passReplaySpy.mockRestore();
    }

    // Under-severity finding on V-AAA-02 and missing V-AAA-03 must be caught via shared severityByRow
    reviewer('r1', rows, [
      { vcode: 'V-AAA-01', severity: 'BLOCK', file: 'a.ts', line: 1, summary: 'ok' },
      { vcode: 'V-AAA-02', severity: 'WARN', file: 'a.ts', line: 2, summary: 'too weak' },
    ]);
    const failReadSpy = spyOn(fs, 'readFileSync');
    const failReplaySpy = spyOn(replay, 'replayReviewerFixture');
    try {
      const failures = checkEnforcementCoverage(repo).failures;
      expect(failures).toEqual([
        `V-AAA-01: reviewer fixture "${R}" failed replay (V-AAA-03, V-AAA-02 (expected >= BLOCK, got WARN))`,
        `V-AAA-02: reviewer fixture "${R}" failed replay (V-AAA-03, V-AAA-02 (expected >= BLOCK, got WARN))`,
        `V-AAA-03: reviewer fixture "${R}" failed replay (V-AAA-03, V-AAA-02 (expected >= BLOCK, got WARN))`,
      ]);
      expect(failReplaySpy).toHaveBeenCalledTimes(1);
      expect(readsMatching(failReadSpy.mock.calls, '/r1/transcript.jsonl')).toBe(1);
      expect(readsMatching(failReadSpy.mock.calls, `/${INVENTORY_JSON_PATH}`)).toBe(1);
    } finally {
      failReadSpy.mockRestore();
      failReplaySpy.mockRestore();
    }
  });
});
