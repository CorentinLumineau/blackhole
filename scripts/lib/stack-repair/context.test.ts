import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runGit, withTempDir } from '../test-fixtures.ts';
import {
  campaignDirOf,
  checkoutOf,
  forgeOf,
  gitFetch,
  onCampaignInstance,
  printedSlug,
  readLanding,
  readParentState,
  readQueue,
  writeQueue,
} from './context.ts';

const gitCommitFlags = ['-c', 'user.name=campaign', '-c', 'user.email=campaign@example.invalid', '-c', 'commit.gpgsign=false'];

const initStaleTrackedQueue = (rootDir: string, initialQueue: object): { queuePath: string; archiveDir: string } => {
  const origin = path.join(rootDir, 'origin.git');
  const repo = path.join(rootDir, 'repo');
  const other = path.join(rootDir, 'other');
  fs.mkdirSync(origin, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  runGit(origin, ['init', '-q', '--bare', '-b', 'main']);
  runGit(repo, ['init', '-q', '-b', 'main']);
  runGit(repo, ['remote', 'add', 'origin', origin]);
  const stateDir = path.join(repo, '.blackhole');
  const queuePath = path.join(stateDir, 'queue.json');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(queuePath, JSON.stringify(initialQueue, null, 2));
  runGit(repo, ['add', '.blackhole']);
  runGit(repo, [...gitCommitFlags, 'commit', '-q', '-m', 'track state']);
  runGit(repo, ['push', '-q', 'origin', 'main']);

  runGit(rootDir, ['clone', '-q', origin, other]);
  fs.writeFileSync(
    path.join(other, '.blackhole', 'queue.json'),
    JSON.stringify({ issues: { ...(initialQueue as { issues: Record<string, unknown> }).issues, '99': { status: 'ready' } } }, null, 2),
  );
  runGit(other, [...gitCommitFlags, 'commit', '-q', '-am', 'advance state']);
  runGit(other, ['push', '-q', 'origin', 'main']);
  return { queuePath, archiveDir: path.join(stateDir, 'archive') };
};

describe('readQueue & writeQueue', () => {
  test('reads and writes queue.json atomically through installStateFile with an archive snapshot', () => {
    withTempDir('stack-repair-ctx-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      const initial = JSON.stringify({ issues: { '1': { status: 'ready' } } });
      fs.writeFileSync(queuePath, initial);
      const q = readQueue(queuePath);
      expect(q.issues?.['1']?.status).toBe('ready');

      q.issues!['1']!.parent_tip_sha = 'a'.repeat(40);
      expect(writeQueue(queuePath, q)).toBeNull();
      expect(readQueue(queuePath).issues?.['1']?.parent_tip_sha).toBe('a'.repeat(40));

      const archiveDir = path.join(campaignDirOf(queuePath), 'archive');
      const snaps = fs.readdirSync(archiveDir).filter((name) => /^queue-.*\.json$/.test(name));
      expect(snaps).toHaveLength(1);
      expect(fs.readFileSync(path.join(archiveDir, snaps[0]!), 'utf-8')).toBe(initial);
      expect(fs.existsSync(`${queuePath}.tmp`)).toBe(false);
      expect(fs.existsSync(`${queuePath}.${process.pid}.tmp`)).toBe(false);
    });
  });

  test('returns a refusal string, leaves queue.json unchanged, and cleans up PID-scoped tmp file when validation rejects', () => {
    withTempDir('stack-repair-ctx-guard-', (dir) => {
      const queuePath = path.join(dir, 'queue.json');
      const before = JSON.stringify({ issues: { '1': { status: 'ready' }, '2': { status: 'ready' } } });
      fs.writeFileSync(queuePath, before);
      const failure = writeQueue(queuePath, { issues: {} });
      expect(failure).not.toBeNull();
      expect(fs.readFileSync(queuePath, 'utf-8')).toBe(before);
      expect(fs.existsSync(`${queuePath}.tmp`)).toBe(false);
      expect(fs.existsSync(`${queuePath}.${process.pid}.tmp`)).toBe(false);
    });
  });

  test('refuses writes to a stale tracked .blackhole checkout via installStateFile', () => {
    withTempDir('stack-repair-ctx-stale-', (dir) => {
      const { queuePath, archiveDir } = initStaleTrackedQueue(dir, { issues: { '1': { status: 'ready' } } });
      const before = fs.readFileSync(queuePath, 'utf-8');
      const q = readQueue(queuePath);
      q.issues!['1']!.parent_tip_sha = 'a'.repeat(40);

      const failure = writeQueue(queuePath, q);
      expect(failure).not.toBeNull();
      expect(failure).toContain('Refusing to write tracked .blackhole state');
      expect(failure).toContain('behind origin/main');
      expect(fs.readFileSync(queuePath, 'utf-8')).toBe(before);
      expect(fs.existsSync(archiveDir)).toBe(false);
      expect(fs.existsSync(`${queuePath}.tmp`)).toBe(false);
      expect(fs.existsSync(`${queuePath}.${process.pid}.tmp`)).toBe(false);
    });
  });
});

describe('flag and forge helpers', () => {
  test('forgeOf defaults to github and returns explicit forge', () => {
    expect(forgeOf({})).toBe('github');
    expect(forgeOf({ forge: 'gitea' })).toBe('gitea');
  });

  test('campaignDirOf resolves the campaign state directory containing queue.json', () => {
    withTempDir('stack-repair-campaign-dir-', (dir) => {
      const campaignDir = path.join(dir, '.blackhole');
      expect(campaignDirOf(path.join(campaignDir, 'queue.json'))).toBe(path.resolve(campaignDir));
    });
  });

  test('checkoutOf prefers --repo-root and falls back to cwd when queue has no git origin', () => {
    withTempDir('stack-repair-checkout-', (dir) => {
      expect(checkoutOf({ 'repo-root': dir })).toBe(dir);
      const q = path.join(dir, '.blackhole', 'queue.json');
      expect(checkoutOf({ queue: q })).toBe(process.cwd());
    });
  });

  test('onCampaignInstance leaves github flags unchanged and printedSlug returns repo on github', () => {
    const flags = { 'repo-slug': 'o/r', forge: 'github' };
    expect(onCampaignInstance(flags)).toBe(flags);
    expect(printedSlug('github', 'o/r', '/work')).toBe('o/r');
  });
});

describe('readLanding & readParentState', () => {
  test('honors --parent-state overrides and rejects invalid or inherited keys', () => {
    expect(readLanding({ 'parent-state': 'merged' }, 'o/r', null)).toMatchObject({ state: 'merged' });
    expect(readParentState({ 'parent-state': 'closed-unmerged' }, 'o/r', null)).toEqual({ state: 'closed', merged: false });
    expect(readParentState({ 'parent-state': 'open' }, 'o/r', null)).toEqual({ state: 'open', merged: false });
    expect(() => readLanding({ 'parent-state': 'bogus' }, 'o/r', 1)).toThrow('invalid --parent-state');
    expect(() => readLanding({ 'parent-state': 'constructor' }, 'o/r', 1)).toThrow('invalid --parent-state');
  });

  test('returns null when parentPr is null and reads from injected fetcher otherwise', () => {
    expect(readLanding({}, 'o/r', null)).toBeNull();
    const state = readParentState({}, 'o/r', 10, () => ({ state: 'closed', merged: true, merged_at: '2026-01-01T00:00:00Z' }));
    expect(state).toEqual({ state: 'closed', merged: true });
  });
});

describe('gitFetch', () => {
  test('refuses dash-leading branch names before invoking git', () => {
    const err = spyOn(console, 'error').mockImplementation(() => {});
    let called = false;
    try {
      const ok = gitFetch('/repo', '-oBad', () => {
        called = true;
        return { ok: true, code: 0, stdout: '', stderr: '' };
      });
      expect(ok).toBe(false);
      expect(called).toBe(false);
    } finally {
      err.mockRestore();
    }
  });

  test('passes positional fetch arguments to git runner', () => {
    const calls: string[][] = [];
    const ok = gitFetch('/repo', 'main', (_root, args) => {
      calls.push(args);
      return { ok: true, code: 0, stdout: '', stderr: '' };
    });
    expect(ok).toBe(true);
    expect(calls).toEqual([['fetch', '--quiet', 'origin', 'main']]);
  });
});
