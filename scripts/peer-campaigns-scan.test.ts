import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { IS_WINDOWS } from './lib/test-fixtures.ts';
import { detectForCampaign, realDeps, recordedWorktree, run, runPs, type RegistryDeps } from './peer-campaigns.ts';

const T0 = Date.parse('2026-12-29T10:40:00.000Z');
const T_LEASE = T0 + 5 * 60_000;
const T_LAPSED = T0 + 6 * 60 * 60_000;
const WAITING = 'waiting-1111-4000-8000-000000000001';
const OBSERVER = 'observer-2222-4000-8000-000000000002';
const HOST_PID = 42501;

let root: string;
let wt1: string;
let wt2: string;
let registry: string;

const git = (cwd: string, args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};
const campaign = (wt: string) => path.join(wt, '.blackhole');
const recordFile = (session: string) => path.join(registry, `${session}.json`);
const readRecord = (session: string) => JSON.parse(fs.readFileSync(recordFile(session), 'utf-8')) as Record<string, unknown>;

const writeRecord = (session: string, over: Record<string, unknown> = {}) => {
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(
    recordFile(session),
    JSON.stringify({
      version: 1,
      session,
      worktree: recordedWorktree(fs.realpathSync(wt1)),
      host: realDeps.hostname(),
      host_session: null,
      host_pid: HOST_PID,
      role: 'solo',
      manager_session: null,
      turn: 1,
      started_at: new Date(T0).toISOString(),
      heartbeat_at: new Date(T0).toISOString(),
      claims: [77],
      ...over,
    }),
  );
};

/** An observer whose every process scan fails; `alive` says whether the recorded pid exists. */
const blindDeps = (nowMs: number, alive: boolean, session = OBSERVER): RegistryDeps => ({
  ...realDeps,
  hostSessionId: () => session,
  hostPid: () => process.pid,
  pidAlive: (p) => p === process.pid || (alive && p === HOST_PID),
  ps: () => 'unknown',
  nowMs: () => nowMs,
});

beforeAll(() => {
  root = makeTempDir('peer-campaigns-scan');
  wt1 = path.join(root, 'main');
  wt2 = path.join(root, 'wt2');
  fs.mkdirSync(wt1);
  git(wt1, ['init', '-q', '-b', 'main']);
  git(wt1, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  git(wt1, ['worktree', 'add', '-q', '-b', 'side', wt2]);
  registry = path.join(wt1, '.git', 'blackhole', 'campaigns');
  fs.mkdirSync(campaign(wt2));
  fs.mkdirSync(campaign(wt1));
  fs.writeFileSync(path.join(campaign(wt1), 'queue.json'), JSON.stringify({ issues: { '77': { status: 'in-flight', pr: null } } }));
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => fs.rmSync(registry, { recursive: true, force: true }));

describe('runPs', () => {
  const bun = (code: string) => runPs(['-e', code], process.execPath);

  test('returns an output far larger than the default spawn buffer whole', () => {
    const out = bun("process.stdout.write('x'.repeat(3 * 1024 * 1024))");
    expect(out).toHaveLength(3 * 1024 * 1024);
  });

  test('a command that fails or cannot start is unknown, never an empty listing', () => {
    expect(bun("console.error('boom'); process.exit(1)")).toBe('unknown');
    expect(bun('process.exit(2)')).toBe('unknown');
    expect(runPs([], path.join(root, 'no-such-command'))).toBe('unknown');
  });

  test('exit 1 with no output at all is the empty answer of `ps -p` for a gone pid', () => {
    expect(bun('process.exit(1)')).toBe('');
  });
});

describe.skipIf(IS_WINDOWS)('a process scan that cannot be read', () => {
  test('a lapsed record with a live pid makes the verdict unknown and names the session', () => {
    writeRecord(WAITING);
    const detected = detectForCampaign(campaign(wt2), blindDeps(T_LAPSED, true));
    expect(detected).toMatchObject({ verdict: 'unknown', unreadable: 0, unreadable_files: [], unverified_sessions: [WAITING], peers: [] });
  });

  test('a lapsed record with a dead pid is unknown too: its session may run under another pid', () => {
    writeRecord(WAITING);
    const detected = detectForCampaign(campaign(wt2), blindDeps(T_LAPSED, false));
    expect(detected).toMatchObject({ verdict: 'unknown', unverified_sessions: [WAITING] });
  });

  test('heartbeat never deletes a record whose session could not be looked up, in another or the same worktree', () => {
    for (const wt of [wt2, wt1]) {
      for (const now of [T_LEASE, T_LAPSED]) {
        fs.rmSync(registry, { recursive: true, force: true });
        writeRecord(WAITING);
        expect(run(['heartbeat', '--campaign-dir', campaign(wt), '--turn', '0'], blindDeps(now, false)).code).toBe(0);
        expect(readRecord(WAITING).claims).toEqual([77]);
        // A unit the unverified session may still hold is not taken over.
        expect(readRecord(OBSERVER).claims).toEqual([]);
      }
    }
  });

  test('a record within its lease stays a live peer', () => {
    writeRecord(WAITING);
    const detected = detectForCampaign(campaign(wt2), blindDeps(T_LEASE, false));
    expect(detected).toMatchObject({ verdict: 'peers' });
    expect(detected?.unverified_sessions).toBeUndefined();
  });

  test('a real peer wins over unknown, which is still named', () => {
    writeRecord(WAITING);
    writeRecord('fresh-3333-4000-8000-000000000003', { heartbeat_at: new Date(T_LAPSED).toISOString(), claims: [] });
    const detected = detectForCampaign(campaign(wt2), blindDeps(T_LAPSED, true));
    expect(detected).toMatchObject({ verdict: 'peers', unverified_sessions: [WAITING] });
  });

  test('a scan that succeeds and finds nothing is not unknown', () => {
    writeRecord(WAITING);
    const empty: RegistryDeps = { ...blindDeps(T_LAPSED, false), ps: () => '    1 Ss   /sbin/init\n' };
    const detected = detectForCampaign(campaign(wt2), empty);
    expect(detected?.verdict).toBe('solo');
    expect(detected?.unverified_sessions).toBeUndefined();
  });
});
