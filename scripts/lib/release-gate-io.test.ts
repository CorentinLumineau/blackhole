import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { defaultIo, previousReleaseTag } from './release-gate-io.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const gitIn = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf-8' }).trim();

const commit = (dir: string, file: string, subject: string): string => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), subject);
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', subject);
  return gitIn(dir, 'rev-parse', 'HEAD');
};

const seed = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-cli-'));
  dirs.push(dir);
  gitIn(dir, 'init', '-q', '-b', 'main');
  return dir;
};

describe('previousReleaseTag', () => {
  test('names the newest v* tag before the release commit, including when the release commit is already tagged', () => {
    const dir = seed();
    commit(dir, 'a.txt', 'one');
    gitIn(dir, 'tag', 'v1.0.0');
    commit(dir, 'b.txt', 'two');
    expect(previousReleaseTag(dir, 'HEAD')).toBe('v1.0.0');
    gitIn(dir, 'tag', 'v1.1.0');
    expect(previousReleaseTag(dir, 'v1.1.0')).toBe('v1.0.0');
  });

  test('is null when no earlier release tag exists', () => {
    const dir = seed();
    commit(dir, 'a.txt', 'one');
    commit(dir, 'b.txt', 'two');
    expect(previousReleaseTag(dir, 'HEAD')).toBeNull();
  });
});

describe('defaultIo git reads', () => {
  test('isAncestor and changedPaths read the real history', () => {
    const dir = seed();
    const first = commit(dir, 'scripts/a.ts', 'one');
    commit(dir, 'scripts/b.ts', 'two');
    const io = defaultIo(dir);
    expect(io.isAncestor(first, 'HEAD')).toBe(true);
    expect(io.isAncestor('HEAD', first)).toBe(false);
    expect(io.changedPaths(first, 'HEAD')).toEqual(['scripts/b.ts']);
  });

  test('readFile reads the committed file at the revision, not the working tree', () => {
    const dir = seed();
    const first = commit(dir, 'e2e/attestation.json', 'one');
    commit(dir, 'e2e/attestation.json', 'two');
    fs.writeFileSync(path.join(dir, 'e2e/attestation.json'), 'uncommitted');
    const io = defaultIo(dir);
    expect(io.readFile('e2e/attestation.json', first)).toBe('one');
    expect(io.readFile('e2e/attestation.json', 'HEAD')).toBe('two');
    expect(io.readFile('e2e/missing.json', 'HEAD')).toBeNull();
  });

  test('changedPaths lists both sides of a rename, so a file moved out of a gated tree still counts', () => {
    const dir = seed();
    const first = commit(dir, 'src/a.ts', 'same content for rename detection');
    gitIn(dir, 'mv', 'src/a.ts', 'docs-a.ts');
    gitIn(dir, 'commit', '-q', '-m', 'move');
    expect(defaultIo(dir).changedPaths(first, 'HEAD').sort()).toEqual(['docs-a.ts', 'src/a.ts']);
  });

  test('prBodies asks the forge nothing when no merged subject carries a PR number', async () => {
    const dir = seed();
    commit(dir, 'a.txt', 'one');
    gitIn(dir, 'tag', 'v1.0.0');
    commit(dir, 'b.txt', 'chore(release): prepare v1.1.0 [skip release]');
    expect(await defaultIo(dir).prBodies('v1.0.0', 'HEAD')).toBe('');
  });
});

describe('defaultIo runHookReplay', () => {
  const PATTERNS = 'templates/hooks/pretooluse/patterns/file-patterns.json';
  const CORPUS = 'e2e/hook-corpus/records.json';

  // The real corpus at v1.0.0, then a head whose `env` entry lost its flags: env-deny-nested-upper flips deny->allow.
  const flippedRepo = (): string => {
    const dir = seed();
    for (const rel of [PATTERNS, CORPUS]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
    }
    gitIn(dir, 'add', '-A');
    gitIn(dir, 'commit', '-q', '-m', 'base');
    gitIn(dir, 'tag', 'v1.0.0');
    const file = JSON.parse(fs.readFileSync(path.join(dir, PATTERNS), 'utf-8'));
    file.sensitiveFiles = file.sensitiveFiles.map((p: { id: string; pattern: string; flags?: string }) => (p.id === 'env' ? { id: p.id, pattern: p.pattern } : p));
    fs.writeFileSync(path.join(dir, PATTERNS), JSON.stringify(file, null, 2));
    gitIn(dir, 'commit', '-q', '-am', 'drop the env flags');
    return dir;
  };

  test('refuses a net verdict change no merged PR lists', () => {
    const result = defaultIo(flippedRepo()).runHookReplay('v1.0.0', 'Closes #1');
    expect(result.ok).toBe(false);
    expect(result.output).toContain('env-deny-nested-upper: verdict changed deny->allow');
  });

  test('passes when a merged PR listed the record, even with lines a later PR made stale', () => {
    const bodies = [
      'Hook-verdict: env-deny-nested-upper allow->deny - an earlier PR, direction since reversed',
      'Hook-verdict: env-deny-plain deny->allow - changed, then reverted within the range',
    ].join('\n');
    expect(defaultIo(flippedRepo()).runHookReplay('v1.0.0', bodies)).toEqual({ ok: true, output: '' });
  });
});

