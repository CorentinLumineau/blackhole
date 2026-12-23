import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { classify, decide, gitIo, parseSet, setVerdict } from './slop-citation-check.mjs';

const DIR = import.meta.dir;
const { templates, vectors } = JSON.parse(readFileSync(path.join(DIR, 'fixtures', 'slop-citation-vectors.json'), 'utf8'));

let repo = '';
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, encoding: 'utf8' });
const content = (v: string) => (v.startsWith('@tpl:') ? templates[v.slice(5)] : v);
const writeAll = (files: Record<string, string> = {}) => {
  for (const [p, v] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
    writeFileSync(path.join(repo, p), content(v));
  }
};
const commitAll = (msg: string) => {
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', msg);
};

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'bh-slop-cite-'));
  git('init', '-q', '-b', 'main');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('vendored slop-citation-check', () => {
  test('body matches the sha256 in its vendor header (re-vendor, never hand-edit)', () => {
    const [header, ...body] = readFileSync(path.join(DIR, 'slop-citation-check.mjs'), 'utf8').split('\n');
    const want = header.match(/body-sha256=([0-9a-f]{64})/)?.[1];
    expect(want).toBeDefined();
    expect(createHash('sha256').update(body.join('\n')).digest('hex')).toBe(want);
  });

  for (const v of vectors) {
    test(`vector: ${v.name}`, () => {
      writeAll(v.base);
      commitAll('base');
      git('checkout', '-q', '-b', 'feature');
      for (const [from, to] of v.renames ?? []) {
        mkdirSync(path.dirname(path.join(repo, to)), { recursive: true });
        git('mv', from, to);
      }
      writeAll(v.head);
      commitAll('head');
      if (v.baseAfter) {
        git('checkout', '-q', 'main');
        writeAll(v.baseAfter);
        commitAll('base tip');
        git('checkout', '-q', 'feature');
      }
      const result = decide(v.citation, gitIo({ base: 'main', head: 'HEAD', cwd: repo }));
      expect(result.verdict === 'VERIFIED' ? { exit: 0 } : { exit: 1, reason: result.reason }).toEqual(v.expect);
    });
  }
});

describe('value shapes and token sets', () => {
  test('an arbitrary value on a prefix with no axis, or an unknown utility, is undecidable', () => {
    expect(classify('leading-[3px]')).toEqual({ shape: 'undecidable' });
    expect(classify('flex')).toEqual({ shape: 'undecidable' });
  });

  test.each([
    ['a sequence entry', '  - rounded-sm\n'],
    ['a line that is not a key', '  sm: 2px\n  just words\n'],
    ['a dedented child', '    sm: 2px\n  md: 4px\n'],
  ])('%s makes the axis unresolvable', (_name, body) => {
    const set = parseSet('tokens.yaml', `radius:\n${body}`);
    expect(setVerdict(classify('rounded-lg'), set)).toBe('set-unresolvable');
  });
});

describe('working tree head', () => {
  const citation = { code: 'V-UX-10', file: 'src/a.tsx', line: 1, value: 'oops' };

  test('reads an untracked file and reports it as added', () => {
    writeAll({ 'README.md': 'x\n' });
    commitAll('base');
    writeAll({ 'src/a.tsx': '<p>oops</p>\n', 'src/bin.tsx': 'a\0b' });
    const io = gitIo({ base: 'main', cwd: repo });
    expect(io.headText('src/a.tsx')).toBe('<p>oops</p>\n');
    expect(io.headText('src/bin.tsx')).toBeNull();
    expect(io.headText('src/gone.tsx')).toBeNull();
    expect(io.renameSource('src/a.tsx')).toBeNull();
    expect(io.changed()).toContainEqual({ path: 'src/a.tsx', basePath: null });
    expect(decide(citation, io).verdict).toBe('VERIFIED');
  });
});

describe('command line', () => {
  const script = path.join(DIR, 'slop-citation-check.mjs');
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync(['bun', script, ...args], { cwd: repo, timeout: 60_000 });
    return { exit: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  const cite = ['--code', 'V-UX-10', '--file', 'src/a.tsx', '--line', '1', '--value', 'oops'];

  test('prints VERIFIED and exits 0 only for a net-new cited value', () => {
    writeAll({ 'README.md': 'x\n' });
    commitAll('base');
    const base = git('rev-parse', '--short=7', 'HEAD').trim();
    writeAll({ 'src/a.tsx': '<p>oops</p>\n' });
    expect(cli('--base', 'main', ...cite)).toEqual({
      exit: 0,
      out: `VERIFIED code=V-UX-10 shape=phrase axis=copy key= base_sha=${base} set=\n`,
      err: '',
    });
  });

  test.each([
    [['--nope', 'x'], 'NOT_VERIFIED reason=usage detail=see ADR-134 for the flags\n'],
    [['--base', '-x'], 'NOT_VERIFIED reason=usage detail=see ADR-134 for the flags\n'],
    [['--base', 'main', '--file', '../a.tsx'], 'NOT_VERIFIED reason=usage detail=file must be repo-relative\n'],
    [['--base', 'absent', '--file', 'src/a.tsx'], 'NOT_VERIFIED reason=ref-unresolved detail=absent\n'],
  ])('refuses %j with exit 1', (args, err) => {
    writeAll({ 'README.md': 'x\n' });
    commitAll('base');
    expect(cli(...args)).toEqual({ exit: 1, out: '', err });
  });
});
