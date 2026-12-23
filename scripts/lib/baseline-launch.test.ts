import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { declaredLists, findSeededBaselines } from './baseline-launch.ts';
import { runGit, withTempDir } from './test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/** A change as git reports it: `status` lines, and the content of each file on the two sides. */
const change = (status: string[], head: Record<string, string>, base: Record<string, string> = {}): string[] =>
  findSeededBaselines({ nameStatus: () => status.join('\n'), read: (side, file) => (side === 'head' ? head : base)[file] ?? '' });

const added = (file: string, content: string): string[] => change([`A\t${file}`], { [file]: content });

const refused = (file: string): string => `${file}: a new baseline must start empty (settings go under "meta")`;

describe('a new baseline file', () => {
  test.each([
    ['config/x-baseline.json', '{"entries":["a.ts"]}'],
    ['config/x-baseline.json', '{"version":1,"no-any":37}'],
    ['config/x-baseline.json', '{"entries":{"a.ts":"too long to split now"}}'],
    ['config/x-baseline.json', '{"scripts/a.ts":"too long to split now"}'],
    ['config/x-baseline.json', '{"entries":{"a.ts":true,"b.ts":true}}'],
    ['config/x-baseline.json', '{"no-any":"37"}'],
    ['config/x-baseline.yml', 'entries:\n  a.ts:\n  b.ts:\n'],
    ['config/x-baseline.yml', 'entries:\n  - a.ts\n'],
    ['config/x-baseline.txt', '# known\na.ts\n'],
    ['e2e/coverage-baseline.json', '{"lines":80,"uncovered":["a.ts"]}'],
    ['fixtures/evals/x-baseline.json', '{"entries":["a.ts"]}'],
  ])('%s that accepts something is refused: %s', (file, content) => {
    expect(added(file, content)).toEqual([refused(file)]);
  });

  test.each([
    ['config/x-baseline.json', '{"version":1,"schema_version":2,"note":"why","entries":[],"by_rule":{}}'],
    ['config/x-baseline.json', '{"no-any":0,"no-empty":false}'],
    ['config/x-baseline.json', '{"meta":{"tool":"eslint","max_lines":300},"entries":[]}'],
    ['fixtures/evals/score-baseline.json', '{"dimensions":{"quality":{"rows":46,"proof":{"none":37}}}}'],
    ['config/x-baseline.yml', 'version: 1\nentries: []\n'],
    ['config/x-baseline.txt', '# nothing is accepted\n\n'],
    ['e2e/coverage-baseline.json', '{"lines":80,"branches":70}'],
    ['e2e/scenarios/pace/seed/pace-baseline.json', '{"entries":["a.ts"]}'],
    ['config/x-entries.json', '{"entries":["a.ts"]}'],
  ])('%s passes when it accepts nothing or is no baseline: %s', (file, content) => {
    expect(added(file, content)).toEqual([]);
  });

  test('a baseline that cannot be read is a finding that names it', () => {
    expect(added('x-baseline.json', '{')).toEqual([expect.stringContaining('x-baseline.json: cannot be read as a baseline: ')]);
  });

  test('a file that was there before, grown or renamed, is not new', () => {
    const grown = '{"entries":["a.ts","b.ts"]}';
    expect(change(['M\tx-baseline.json'], { 'x-baseline.json': grown }, { 'x-baseline.json': '{"entries":["a.ts"]}' })).toEqual([]);
    expect(change(['R090\tx-baseline.json\ty-baseline.json'], { 'y-baseline.json': grown })).toEqual([]);
    expect(change(['D\tx-baseline.json'], {})).toEqual([]);
  });

  test('a file renamed into a baseline is new', () => {
    expect(change(['R100\tx.json\tx-baseline.json'], { 'x-baseline.json': '["a.ts"]' })).toHaveLength(1);
  });
});

describe('a new list in code', () => {
  const list = "export const FOO_ALLOWLIST: ReadonlySet<string> = new Set(['a.ts']);\n";
  const finding = (file: string): string => `${file}: FOO_ALLOWLIST is new and must start empty`;

  test('is refused in a new file and in an existing one', () => {
    expect(added('scripts/checks/foo.check.ts', list)).toEqual([finding('scripts/checks/foo.check.ts')]);
    expect(change(['M\tscripts/a.ts'], { 'scripts/a.ts': `const x = 1;\n${list}` }, { 'scripts/a.ts': 'const x = 1;\n' })).toEqual([finding('scripts/a.ts')]);
  });

  test('passes when it starts empty, and in a test', () => {
    expect(added('scripts/a.ts', 'export const FOO_EXEMPTIONS: string[] = [];\nconst BAR_BASELINE = new Map();\n')).toEqual([]);
    expect(added('scripts/a.test.ts', list)).toEqual([]);
  });

  test('is not new when it grew, moved to another file or came with a renamed one', () => {
    const grown = list.replace("'a.ts'", "'a.ts', 'b.ts'");
    expect(change(['M\tscripts/a.ts'], { 'scripts/a.ts': grown }, { 'scripts/a.ts': list })).toEqual([]);
    expect(change(['M\tscripts/a.ts', 'A\tscripts/b.ts'], { 'scripts/a.ts': '', 'scripts/b.ts': grown }, { 'scripts/a.ts': list })).toEqual([]);
    expect(change(['R090\tscripts/a.ts\tscripts/b.ts'], { 'scripts/b.ts': grown }, { 'scripts/a.ts': list })).toEqual([]);
  });

  test.each([
    "const NAMES = ['a.ts'];\nconst X_BASELINE = new Set(NAMES);",
    "const X_BASELINE = NAMES;\nconst NAMES = ['a.ts'];",
    "const X_BASELINE = ['a.ts'].map((f) => f);",
    "const X_BASELINE = [].concat(['a.ts']);",
    'const X_BASELINE = 37;',
    "const X_BASELINE = { 'a.ts': REASON };",
    'const X_BASELINE = { ...KNOWN };',
    "const config = { X_BASELINE: ['a.ts'] };",
    "class A { static X_BASELINE = ['a.ts']; }",
  ])('is filled: %s', (source) => {
    expect([...declaredLists(source)]).toEqual([['X_BASELINE', true]]);
  });

  test.each([
    'const X_BASELINE = { version: 1, entries: [] };',
    "const X_BASELINE = { 'no-any': 0, 'no-empty': false };",
    "const X_BASELINE = 'config/x-baseline.json';",
    "const X_BASELINE = loadBaseline('config/x-baseline.json');",
    'const X_BASELINE = readBaseline(3);',
    'const X_BASELINE = X_BASELINE;',
    'const X_BASELINE = new Set(IMPORTED);',
  ])('is not known to be filled: %s', (source) => {
    expect([...declaredLists(source)]).toEqual([['X_BASELINE', false]]);
  });

  test.each(['EXEMPT_PATHS', 'A_EXEMPT_FILES', 'EXEMPT_REL_PATHS'])('%s is a baseline name', (name) => {
    expect([...declaredLists(`const ${name} = ['a.ts'];`)]).toEqual([[name, true]]);
  });

  test('every way to fill a list is read, and nothing else is a list', () => {
    const source = [
      "const A_BASELINE = { 'a.ts': 'reason' } as const;",
      'const B_GRANDFATHERED = Object.freeze([{ file: 1 }]);',
      "const C_DIVERGENCES = new Map<string, string>([['a', 'b']]);",
      'const D_EXEMPTIONS = {} satisfies Record<string, string>;',
      'const E_ALLOWLIST_PATH = ["a"];',
      'const BASELINE = /baseline/;',
      '// const F_ALLOWLIST = ["a"];',
    ].join('\n');
    expect([...declaredLists(source)]).toEqual([
      ['A_BASELINE', true],
      ['B_GRANDFATHERED', true],
      ['C_DIVERGENCES', true],
      ['D_EXEMPTIONS', false],
      ['BASELINE', false],
    ]);
  });
});

describe('the command', () => {
  const run = (dir: string, base: string) => {
    const r = Bun.spawnSync([process.execPath, path.join(REPO_ROOT, 'scripts/lib/baseline-launch.ts'), '--base', base, '--repo-root', dir], { stderr: 'pipe' });
    return { code: r.exitCode, err: r.stderr.toString() };
  };

  test('compares HEAD with the base, and fails when the base cannot be read', () => {
    withTempDir('baseline-launch', (dir) => {
      const commit = (file: string, content: string): void => {
        fs.writeFileSync(path.join(dir, file), content);
        runGit(dir, ['add', '.']);
        runGit(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', file]);
      };
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      commit('old-baseline.json', '["a.ts"]');
      runGit(dir, ['switch', '--quiet', '-c', 'work']);
      commit('empty-baseline.json', '[]');
      expect(run(dir, 'main')).toEqual({ code: 0, err: '' });
      commit('new-baseline.json', '["a.ts"]');
      expect(run(dir, 'main')).toEqual({ code: 1, err: `${refused('new-baseline.json')}\n` });
      const unknown = run(dir, 'no-such-branch');
      expect(unknown.code).toBe(1);
      expect(unknown.err).toContain('could not compare with no-such-branch');
    });
  });
});

test('the planner states the rule', () => {
  expect(fs.readFileSync(path.join(REPO_ROOT, 'src/agents/planner.md'), 'utf-8')).toContain('**A new lint starts with an empty baseline**');
});
