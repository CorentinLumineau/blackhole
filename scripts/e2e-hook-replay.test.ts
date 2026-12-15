import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './e2e-hook-replay.ts';
import { CORPUS_REL, loadPatterns, PATTERNS_REL } from './lib/e2e/hook-replay.ts';
import { runGit, withTempDir, withTempGitRepo } from './lib/test-fixtures.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const FLIPPED = 'env-deny-nested-upper';

const run = (argv: string[], root?: string) => {
  const { log, error } = console;
  const out: string[] = [];
  const err: string[] = [];
  console.log = (...a: unknown[]) => void out.push(a.join(' '));
  console.error = (...a: unknown[]) => void err.push(a.join(' '));
  try {
    return { code: runCli(argv, root), out, err };
  } finally {
    console.log = log;
    console.error = error;
  }
};

/** A repo root holding the live corpus and a head patterns file whose `env` entry lost its flags. */
const writeHeadRoot = (root: string): string => {
  const patternsFile = path.join(root, PATTERNS_REL);
  fs.mkdirSync(path.dirname(patternsFile), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(root, CORPUS_REL)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, CORPUS_REL), path.join(root, CORPUS_REL));
  const mutant = { version: 1, sensitiveFiles: loadPatterns(ROOT).map((p) => (p.id === 'env' ? { id: p.id, pattern: p.pattern } : p)) };
  fs.writeFileSync(patternsFile, JSON.stringify(mutant));
  return patternsFile;
};

describe('e2e-hook-replay', () => {
  test('the committed corpus replays clean at head', () => {
    const { code, out } = run([]);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^hook replay: \d+ records, \d+ pattern ids, head only$/);
    expect(out.length).toBe(loadPatterns(ROOT).length + 2);
  });

  test('against an identical base it reports no verdict change', () => {
    const { code, out } = run(['--base-patterns', path.join(ROOT, PATTERNS_REL)]);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/, 0 verdict changes$/);
  });

  test('a head that flipped a verdict fails naming the record, and passes once the PR body lists it', () => {
    withTempDir('hook-replay-head', (root) => {
      writeHeadRoot(root);
      const base = ['--repo-root', root, '--base-patterns', path.join(ROOT, PATTERNS_REL)];
      const failed = run(base);
      expect(failed.code).toBe(1);
      expect(failed.err.some((l) => l.startsWith(`${FLIPPED}: verdict changed deny->allow`))).toBe(true);

      const body = path.join(root, 'body.txt');
      fs.writeFileSync(body, `Hook-verdict: ${FLIPPED} deny->allow - the flag was dropped on purpose\n`);
      expect(run([...base, '--pr-body-file', body]).code).toBe(0);
    });
  });

  test('--base-ref reads the base patterns and corpus from git', async () => {
    await withTempGitRepo('hook-replay-ref', async (repo) => {
      const patternsFile = path.join(repo, PATTERNS_REL);
      fs.mkdirSync(path.dirname(patternsFile), { recursive: true });
      fs.mkdirSync(path.dirname(path.join(repo, CORPUS_REL)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, PATTERNS_REL), patternsFile);
      fs.copyFileSync(path.join(ROOT, CORPUS_REL), path.join(repo, CORPUS_REL));
      runGit(repo, ['add', '.']);
      runGit(repo, ['commit', '--quiet', '-m', 'base']);

      expect(run(['--repo-root', repo, '--base-ref', 'HEAD']).code).toBe(0);
      writeHeadRoot(repo);
      const flipped = run(['--repo-root', repo, '--base-ref', 'HEAD']);
      expect(flipped.code).toBe(1);
      expect(flipped.err.some((l) => l.startsWith(`${FLIPPED}:`))).toBe(true);
    });
  });

  test('a base ref git cannot resolve fails instead of passing', () => {
    expect(run(['--base-ref', 'no-such-ref-here']).code).toBe(1);
  });

  test('usage errors exit 2: a leading-dash ref, both base flags, an unknown flag', () => {
    expect(run(['--base-ref', '-x']).code).toBe(2);
    expect(run(['--base-ref', 'HEAD', '--base-patterns', 'x.json']).code).toBe(2);
    expect(run(['--nope']).code).toBe(2);
  });
});
