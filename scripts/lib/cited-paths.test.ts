import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { findLinkErrors } from '../checks/links.check.ts';
import { PATHS_OUTSIDE_THIS_REPO, extractCitations, findUnresolvedCitations } from './cited-paths.ts';
import { makeTempDir } from './fs.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const made: string[] = [];

const tree = (files: Record<string, string>): string => {
  const dir = makeTempDir('cited-paths');
  made.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
};

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('extractCitations', () => {
  const paths = (text: string): string[] => extractCitations(text).map((c) => c.path);

  test('a line, an anchor, a test name and closing punctuation are not part of the path', () => {
    expect(paths('`scripts/a.ts:12` `scripts/b.ts:3-9` `src/c.md#part` `scripts/d.test.ts::case` `scripts/e.ts,`')).toEqual([
      'scripts/a.ts',
      'scripts/b.ts',
      'src/c.md',
      'scripts/d.test.ts',
      'scripts/e.ts',
    ]);
  });

  test('globs, placeholders, commands and other roots are not citations', () => {
    expect(
      paths('`scripts/*.ts` `src/<name>.md` `src/{a,b}.md` `scripts/$X.ts` `documentation/.../x.md` `documentation/vX.Y.Z.md` `src/issue-N.md` `scripts/a.ts --flag` `lib/a.ts`'),
    ).toEqual([]);
  });

  test('a fenced block cites nothing, and the line number survives it', () => {
    expect(extractCitations('```\n`scripts/a.ts`\n```\n`scripts/b.ts` `run()`')).toEqual([{ line: 4, path: 'scripts/b.ts', symbol: 'run' }]);
  });
});

describe('findUnresolvedCitations', () => {
  test('a living document that cites a missing path is one finding with its place', () => {
    const root = tree({
      'documentation/runbooks/a.md': 'See `scripts/there.ts`, `scripts/` and\n`scripts/gone.ts:4`.\n',
      'scripts/there.ts': '',
    });
    expect(findUnresolvedCitations(root, {})).toEqual(['documentation/runbooks/a.md:2: cited path does not exist -> scripts/gone.ts']);
  });

  test('only living documents are judged', () => {
    const broken = 'See `scripts/gone.ts`.\n';
    const judged = ['README.md', 'documentation/architecture.md', 'documentation/architecture/a.md', 'documentation/reference/b.md', 'documentation/runbooks/b.md', 'e2e/behaviours.md', 'src/references/c.md'];
    const history = [
      'SKILL.md',
      'documentation/INDEX.md',
      'documentation/audits/d.md',
      'documentation/decisions/ADR-001-e.md',
      'documentation/plans/plan-f.md',
      'documentation/reference/decision-log.md',
      'documentation/reference/_archive/g.md',
    ];
    const root = tree(Object.fromEntries([...judged, ...history].map((rel) => [rel, broken])));
    expect(findUnresolvedCitations(root, {}).map((e) => e.split(':')[0]).sort()).toEqual(judged);
  });

  test('a cited symbol must be declared in its file, exported or not', () => {
    const root = tree({
      'src/a.md': '`scripts/a.ts` `inner` `scripts/a.ts` `Outer`\n`scripts/a.ts` `missing()`\n`src/b.md` `status`\n',
      'src/b.md': '',
      'scripts/a.ts': 'const inner = 1;\nexport interface Outer {}\n// missing is only mentioned\nconst missingToo = 2;\n',
    });
    expect(findUnresolvedCitations(root, {})).toEqual(['src/a.md:2: scripts/a.ts does not declare missing']);
  });

  test('an imported or mentioned name is not declared', () => {
    const root = tree({
      'src/a.md': '`scripts/a.ts` `Moved` `scripts/a.ts` `gone` `scripts/a.ts` `run` `scripts/a.ts` `Kept` `scripts/a.ts` `Box`\n',
      'scripts/a.ts': "import {\n  type Moved,\n} from './b.ts';\n// the const gone was removed\nexport async function run() {}\nexport type Kept = 1;\ntype Box<T> = T;\n",
    });
    expect(findUnresolvedCitations(root, {})).toEqual(['src/a.md:1: scripts/a.ts does not declare Moved', 'src/a.md:1: scripts/a.ts does not declare gone']);
  });

  test('a foreign path is no finding, and an entry that is not needed is one', () => {
    const root = tree({ 'src/a.md': '`scripts/theirs.ts` `scripts/ours.ts`\n', 'scripts/ours.ts': '' });
    expect(findUnresolvedCitations(root, { 'scripts/theirs.ts': 'consumer' })).toEqual([]);
    expect(findUnresolvedCitations(root, { 'scripts/theirs.ts': 'consumer', 'scripts/ours.ts': 'x', 'scripts/uncited.ts': 'x' })).toEqual([
      'PATHS_OUTSIDE_THIS_REPO: scripts/ours.ts exists here, remove the entry',
      'PATHS_OUTSIDE_THIS_REPO: no living document cites scripts/uncited.ts, remove the entry',
    ]);
  });

  test('the repository itself has no unresolved citation', () => {
    expect(findUnresolvedCitations(REPO_ROOT)).toEqual([]);
  });

  test('the link check reports it', () => {
    const cites = Object.keys(PATHS_OUTSIDE_THIS_REPO).map((p) => `\`${p}\``).join(' ');
    const root = tree({ 'src/a.md': `${cites}\n\`scripts/gone.ts\`\n` });
    expect(findLinkErrors(root)).toEqual(['src/a.md:2: cited path does not exist -> scripts/gone.ts']);
  });
});
