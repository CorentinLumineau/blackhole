import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { IS_WINDOWS, supportsSymlinks } from './lib/test-fixtures.ts';
import {
  detectForCampaign,
  ensureHeartbeatForCampaign,
  ownerGoneForCampaign,
  readRegistry,
  realDeps,
  recordedWorktree,
  refreshHeartbeatForCampaign,
  refreshSessionPidForCampaign,
  run,
  runAsync,
  MAX_FORGE_ISSUES,
  ownSessionsForCampaign,
  sameCampaignDir,
  sessionIdentity,
  type RegistryDeps,
} from './peer-campaigns.ts';

// Two worktrees of one throwaway clone: the registry must be shared through the git common dir.
// Every path is absolute and the CLI runs with cwd at the temp root, so nothing reaches this
// checkout's own git common dir.

const scriptPath = path.join(path.resolve(import.meta.dirname), 'peer-campaigns.ts');

let root: string;
let wt1: string;
let wt2: string;
let registry: string;

const git = (cwd: string, args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** The host session id env var; unset unless a test passes one, so the outer session's id never leaks in. */
const HOST_ENV = 'CLAUDE_CODE_SESSION_ID';
/** The host process id env var. */
const PID_ENV = 'CLAUDE_PID';
const savedHostSession = process.env[HOST_ENV];
const savedPid = process.env[PID_ENV];
/** A pid whose process has exited. */
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

const cli = (args: string[], hostSession?: string, hostPid?: number) => {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env[HOST_ENV];
  delete env[PID_ENV];
  if (hostSession !== undefined) env[HOST_ENV] = hostSession;
  if (hostPid !== undefined) env[PID_ENV] = String(hostPid);
  const r = spawnSync('bun', ['run', scriptPath, ...args], { cwd: root, encoding: 'utf-8', env });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

const campaign = (wt: string) => path.join(wt, '.blackhole');
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
const registryFiles = () => (fs.existsSync(registry) ? fs.readdirSync(registry).filter((f) => f.endsWith('.json')) : []);

beforeAll(() => {
  delete process.env[HOST_ENV];
  delete process.env[PID_ENV];
  root = makeTempDir('peer-campaigns');
  wt1 = path.join(root, 'main');
  wt2 = path.join(root, 'wt2');
  fs.mkdirSync(wt1);
  git(wt1, ['init', '-q', '-b', 'main']);
  git(wt1, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  git(wt1, ['worktree', 'add', '-q', '-b', 'side', wt2]);
  registry = path.join(wt1, '.git', 'blackhole', 'campaigns');
  writeJson(path.join(campaign(wt1), 'queue.json'), {
    issues: {
      '10': { status: 'in-flight', pr: null },
      '11': { status: 'blocked', pr: 90 },
      '12': { status: 'ready', pr: null },
      '13': { status: 'merged', pr: 91 },
    },
  });
  fs.mkdirSync(campaign(wt2));
});

afterAll(() => {
  if (savedHostSession !== undefined) process.env[HOST_ENV] = savedHostSession;
  if (savedPid !== undefined) process.env[PID_ENV] = savedPid;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('peer-campaigns CLI', () => {
  test('an unknown subcommand exits 2 with usage', () => {
    const r = cli(['bogus']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Usage:');
  });

  test('heartbeat without --turn exits 2', () => {
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1)]).code).toBe(2);
  });

  test('detect is read-only: no registry and no token are created', () => {
    const r = cli(['detect', '--campaign-dir', campaign(wt2)]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ schema_version: 1, verdict: 'solo', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [] });
    expect(fs.existsSync(registry)).toBe(false);
    expect(fs.existsSync(path.join(campaign(wt2), '.tmp', 'campaign-session.json'))).toBe(false);
  });

  test('a heartbeat in worktree 1 is a peer in worktree 2, with its claims', () => {
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '7']).code).toBe(0);
    const r = cli(['detect', '--campaign-dir', campaign(wt2)]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.verdict).toBe('peers');
    expect(out.reach).toBe('clone');
    expect(out.peers).toHaveLength(1);
    expect(out.peers[0]).toMatchObject({ worktree: fs.realpathSync(wt1), turn: 7, claims: [10, 11], role: 'solo' });
  });

  test('worktree 1 does not see its own record', () => {
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)]).stdout).verdict).toBe('solo');
  });

  test('a second heartbeat from the same worktree rewrites the one file', () => {
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '8']).code).toBe(0);
    expect(registryFiles()).toHaveLength(1);
    const out = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout);
    expect(out.peers[0].turn).toBe(8);
  });

  test('a lost token reads the old record as superseded self and replaces it', () => {
    fs.rmSync(path.join(campaign(wt1), '.tmp', 'campaign-session.json'));
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)]).stdout).verdict).toBe('solo');
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '9']).code).toBe(0);
    expect(registryFiles()).toHaveLength(1);
  });

  test('a peer naming my host_session as its manager reports names_me', () => {
    writeJson(path.join(campaign(wt1), 'config.json'), {
      usage_budget: { coordination: { role: 'peer', manager_session: 'session_wt2' } },
    });
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '10']).code).toBe(0);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '1', '--host-session', 'session_wt2']).code).toBe(0);
    const out = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout);
    expect(out.peers[0]).toMatchObject({ role: 'peer', manager_session: 'session_wt2', names_me: true, coordinated: true });
    // A later heartbeat without --host-session keeps the recorded one.
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '2']).code).toBe(0);
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout).peers[0].names_me).toBe(true);
  });

  test('after release in worktree 1, worktree 2 is solo with reach clone', () => {
    expect(cli(['release', '--campaign-dir', campaign(wt1)]).code).toBe(0);
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout)).toEqual({ schema_version: 1, verdict: 'solo', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [] });
  });

  test('two host sessions on one campaign dir keep two records and see each other', () => {
    const a = 'aaaaaaaa-1111-4000-8000-000000000001';
    const b = 'bbbbbbbb-2222-4000-8000-000000000002';
    const before = registryFiles();
    // Both host processes are alive: this test process and its parent.
    const [pa, pb] = [process.pid, process.ppid];
    const detectAs = (hostSession: string) => cli(['detect', '--campaign-dir', campaign(wt1)], hostSession, hostSession === a ? pa : pb);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '3'], a, pa).code).toBe(0);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '5'], b, pb).code).toBe(0);
    expect(registryFiles().filter((f) => !before.includes(f)).sort()).toEqual([`${a}.json`, `${b}.json`]);
    // Peers in this same worktree (worktree 2's session from the earlier tests is still live too).
    type Peer = { session: string; turn: number; worktree: string };
    const sameWorktree = (hostSession: string): [string, number][] =>
      (JSON.parse(detectAs(hostSession).stdout).peers as Peer[])
        .filter((p) => p.worktree === fs.realpathSync(wt1))
        .map((p) => [p.session, p.turn]);
    expect(JSON.parse(detectAs(a).stdout).verdict).toBe('peers');
    expect(sameWorktree(a)).toEqual([[b, 5]]);
    expect(sameWorktree(b)).toEqual([[a, 3]]);
    // A's next heartbeat keeps B's record and turn.
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '4'], a, pa).code).toBe(0);
    expect(sameWorktree(a)).toEqual([[b, 5]]);
    expect(cli(['release', '--campaign-dir', campaign(wt1)], a).code).toBe(0);
    expect(cli(['release', '--campaign-dir', campaign(wt1)], b).code).toBe(0);
    expect(registryFiles()).toEqual(before);
  });

  test("a new host session supersedes this campaign's last session once that host process is gone", () => {
    const a = 'aaaaaaaa-3333-4000-8000-000000000003';
    const b = 'bbbbbbbb-4444-4000-8000-000000000004';
    expect(cli(['release', '--campaign-dir', campaign(wt2)]).code).toBe(0);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '6'], a, deadPid()).code).toBe(0);
    expect(registryFiles()).toEqual([`${a}.json`]);
    // Resumed in a new session (new id, new process): its own earlier record is not a peer.
    const solo = { schema_version: 1, verdict: 'solo', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [] };
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)], b, process.pid).stdout)).toEqual(solo);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '0'], b, process.pid).code).toBe(0);
    expect(registryFiles()).toEqual([`${b}.json`]);
    expect(cli(['release', '--campaign-dir', campaign(wt1)], b, process.pid).code).toBe(0);
  });

  test('a record of another worktree whose host process is gone is no peer, and heartbeat removes it', () => {
    const dead = 'aaaaaaaa-7777-4000-8000-000000000007';
    const live = 'bbbbbbbb-8888-4000-8000-000000000008';
    const solo = { schema_version: 1, verdict: 'solo', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [] };
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], dead, deadPid()).code).toBe(0);
    // Another worktree: its record is fresh, but its process is gone.
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)], live, process.pid).stdout)).toEqual(solo);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '0'], live, process.pid).code).toBe(0);
    expect(registryFiles()).toEqual([`${live}.json`]);
    expect(cli(['release', '--campaign-dir', campaign(wt2)], live, process.pid).code).toBe(0);
  });

  test('a record of another worktree with a live host process stays a peer', () => {
    const a = 'aaaaaaaa-9999-4000-8000-000000000009';
    const b = 'bbbbbbbb-aaaa-4000-8000-00000000000a';
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], a, process.pid).code).toBe(0);
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)], b, process.pid + 1).stdout).verdict).toBe('peers');
    expect(cli(['release', '--campaign-dir', campaign(wt1)], a, process.pid).code).toBe(0);
  });

  test('a new host session in the same host process (/clear) supersedes the earlier one', () => {
    const a = 'aaaaaaaa-5555-4000-8000-000000000005';
    const b = 'bbbbbbbb-6666-4000-8000-000000000006';
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '6'], a, process.pid).code).toBe(0);
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)], b, process.pid).stdout).verdict).toBe('solo');
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '0'], b, process.pid).code).toBe(0);
    expect(registryFiles()).toEqual([`${b}.json`]);
    expect(cli(['release', '--campaign-dir', campaign(wt1)], b, process.pid).code).toBe(0);
  });

  test("a token-mode session never adopts a live host session's id, overwrites or releases its record", () => {
    const a = 'aaaaaaaa-9999-4000-8000-000000000009';
    const tokenFile = path.join(campaign(wt1), '.tmp', 'campaign-session.json');
    fs.rmSync(tokenFile, { force: true });
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], a, process.pid).code).toBe(0);
    // A plain shell (no host session id) on the same campaign dir.
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1']).code).toBe(0);
    const token = JSON.parse(fs.readFileSync(tokenFile, 'utf-8')).session;
    expect(token).not.toBe(a);
    expect(registryFiles().sort()).toEqual([`${a}.json`, `${token}.json`].sort());
    expect(JSON.parse(fs.readFileSync(path.join(registry, `${a}.json`), 'utf-8'))).toMatchObject({ turn: 2, host_pid: process.pid });
    const peers = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)]).stdout).peers.map((p: { session: string }) => p.session);
    expect(peers).toEqual([a]);
    expect(cli(['release', '--campaign-dir', campaign(wt1)]).code).toBe(0);
    expect(registryFiles()).toEqual([`${a}.json`]);
    expect(cli(['release', '--campaign-dir', campaign(wt1)], a, process.pid).code).toBe(0);
  });

  test('a host session starting beside a live token-mode session keeps it as a peer', () => {
    const b = 'bbbbbbbb-aaaa-4000-8000-00000000000a';
    const tokenFile = path.join(campaign(wt1), '.tmp', 'campaign-session.json');
    fs.rmSync(tokenFile, { force: true });
    fs.rmSync(path.join(campaign(wt1), '.tmp', 'campaign-last-session.json'), { force: true });
    // A plain shell (no host session id, no host pid) is running this campaign dir.
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '4']).code).toBe(0);
    const token = JSON.parse(fs.readFileSync(tokenFile, 'utf-8')).session;
    // A Claude session starts on the same campaign dir: its launch gate must see the token session.
    const peers = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)], b, process.pid).stdout).peers.map((p: { session: string }) => p.session);
    expect(peers).toEqual([token]);
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '0'], b, process.pid).code).toBe(0);
    expect(registryFiles().sort()).toEqual([`${b}.json`, `${token}.json`].sort());
    expect(cli(['release', '--campaign-dir', campaign(wt1)], b, process.pid).code).toBe(0);
    expect(cli(['release', '--campaign-dir', campaign(wt1)]).code).toBe(0);
  });

  test('a token-mode session inside a host process records its pid and recognises its own earlier record', () => {
    const tokenFile = path.join(campaign(wt1), '.tmp', 'campaign-session.json');
    fs.rmSync(tokenFile, { force: true });
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], undefined, process.pid).code).toBe(0);
    const first = JSON.parse(fs.readFileSync(tokenFile, 'utf-8')).session;
    expect(JSON.parse(fs.readFileSync(path.join(registry, `${first}.json`), 'utf-8')).host_pid).toBe(process.pid);
    // The token is lost; the same live host process mints a new one and replaces its own record.
    fs.rmSync(tokenFile);
    expect(JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)], undefined, process.pid).stdout).verdict).toBe('solo');
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], undefined, process.pid).code).toBe(0);
    expect(registryFiles()).toHaveLength(1);
    expect(cli(['release', '--campaign-dir', campaign(wt1)], undefined, process.pid).code).toBe(0);
  });

  test('an unusable host session id warns on stderr and falls back to the campaign-dir token', () => {
    const r = cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], 'not a session id!');
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('CLAUDE_CODE_SESSION_ID');
    const token = JSON.parse(fs.readFileSync(path.join(campaign(wt1), '.tmp', 'campaign-session.json'), 'utf-8')).session;
    expect(registryFiles()).toEqual([`${token}.json`]);
    expect(cli(['release', '--campaign-dir', campaign(wt1)]).code).toBe(0);
  });

  test('a campaign dir outside any git repo exits 1', () => {
    const outside = makeTempDir('peer-campaigns-nogit');
    try {
      const r = cli(['detect', '--campaign-dir', path.join(outside, '.blackhole')]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('git common dir');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('sessionIdentity', () => {
  const withHost = (id: string | null): RegistryDeps => ({ ...realDeps, hostSessionId: () => id });
  const tokenDir = () => {
    const dir = path.join(root, 'identity', '.blackhole');
    writeJson(path.join(dir, '.tmp', 'campaign-session.json'), { session: 'cccccccc-7777-4000-8000-000000000007' });
    return dir;
  };

  test('a valid host session id is the session id, host-scoped', () => {
    expect(sessionIdentity(tokenDir(), withHost('dddddddd-8888-4000-8000-000000000008'))).toEqual({
      session: 'dddddddd-8888-4000-8000-000000000008',
      hostScoped: true,
      warning: null,
    });
  });

  test('an invalid host session id falls back to the token, with a warning', () => {
    const id = sessionIdentity(tokenDir(), withHost('../etc/passwd'));
    expect(id).toMatchObject({ session: 'cccccccc-7777-4000-8000-000000000007', hostScoped: false });
    expect(id.warning).toContain('CLAUDE_CODE_SESSION_ID');
  });

  test('an absent host session id falls back to the token, silently', () => {
    expect(sessionIdentity(tokenDir(), withHost(null))).toEqual({ session: 'cccccccc-7777-4000-8000-000000000007', hostScoped: false, warning: null });
    expect(sessionIdentity(tokenDir(), withHost(''))).toEqual({ session: 'cccccccc-7777-4000-8000-000000000007', hostScoped: false, warning: null });
  });
});

describe('peer-campaigns in process, with injected deps', () => {
  test('an unresolvable git common dir is exit 1 and detection reads as not run', () => {
    const noGit: RegistryDeps = { ...realDeps, git: () => ({ status: 128, stdout: '' }) };
    expect(run(['detect', '--campaign-dir', campaign(wt2)], noGit)).toMatchObject({ code: 1 });
    expect(detectForCampaign(campaign(wt2), noGit)).toBeNull();
  });

  test('a heartbeat past the lease is not a peer; a fresh one is', () => {
    const at = (iso: string): RegistryDeps => ({ ...realDeps, nowMs: () => Date.parse(iso) });
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '20'], at('2026-11-18T10:00:00.000Z')).code).toBe(0);
    expect(detectForCampaign(campaign(wt2), at('2026-11-18T10:39:00.000Z'))?.verdict).toBe('peers');
    expect(detectForCampaign(campaign(wt2), at('2026-11-18T10:41:00.000Z'))?.verdict).toBe('solo');
    expect(run(['release', '--campaign-dir', campaign(wt1)]).out).toContain('removed');
    expect(run(['release', '--campaign-dir', campaign(wt1)]).out).toBe('Release: no record for this session.');
  });

  test('bad flags are usage errors', () => {
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '-1']).code).toBe(2);
    expect(run(['detect', '--turn', '3']).code).toBe(2);
    expect(run(['heartbeat', '--turn', '3', '--host-session', ' ']).code).toBe(2);
  });
});

describe('peer-campaigns fails closed on unreadable registry content', () => {
  const detectWt2 = () => JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout);

  test('a fresh garbage record and a version-skewed record read as unknown, never solo', () => {
    fs.mkdirSync(registry, { recursive: true });
    const garbage = path.join(registry, 'garbage.json');
    const skewed = path.join(registry, 'b0000000-0000-4000-8000-000000000002.json');
    fs.writeFileSync(garbage, '{"version":1,');
    fs.writeFileSync(skewed, JSON.stringify({ version: 2, session: 'b0000000-0000-4000-8000-000000000002' }));
    try {
      expect(detectWt2()).toMatchObject({ verdict: 'unknown', unreadable: 2, peers: [] });
    } finally {
      fs.rmSync(garbage);
      fs.rmSync(skewed);
    }
  });

  // POSIX-only: chmod 0o000 does not revoke read permissions on Windows.
  test.skipIf(IS_WINDOWS || process.getuid?.() === 0)('an unreadable registry dir reads as unknown', () => {
    fs.mkdirSync(registry, { recursive: true });
    fs.chmodSync(registry, 0o000);
    try {
      expect(detectWt2()).toMatchObject({ verdict: 'unknown', unreadable: 1 });
    } finally {
      fs.chmodSync(registry, 0o755);
    }
  });
});

describe('peer-campaigns: a campaign file that does not parse', () => {
  const dir = () => campaign(wt1);
  const ownRecord = () => {
    const { session } = JSON.parse(fs.readFileSync(path.join(dir(), '.tmp', 'campaign-session.json'), 'utf-8'));
    return JSON.parse(fs.readFileSync(path.join(registry, `${session}.json`), 'utf-8'));
  };
  /** Heartbeats once with #7 in flight, breaks `file`, runs `check`, then restores both campaign files. */
  const withBroken = (file: string, check: () => void) => {
    const files = ['queue.json', 'config.json'].map((f) => path.join(dir(), f));
    const before = files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));
    writeJson(files[0], { issues: { '7': { status: 'in-flight' } } });
    try {
      expect(run(['heartbeat', '--turn', '1', '--campaign-dir', dir()]).code).toBe(0);
      fs.writeFileSync(path.join(dir(), file), '{not json');
      check();
    } finally {
      run(['release', '--campaign-dir', dir()]);
      files.forEach((f, i) => {
        const content = before[i];
        if (content === null) fs.rmSync(f, { force: true });
        else fs.writeFileSync(f, content);
      });
    }
  };

  test.each(['queue.json', 'config.json'])('%s: the heartbeat exits 1 naming the file and renews the record with its claims', (file) => {
    withBroken(file, () => {
      const r = run(['heartbeat', '--turn', '2', '--campaign-dir', dir()]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(file);
      expect(r.out).toContain('turn 2, 1 claim.');
      expect(ownRecord()).toMatchObject({ turn: 2, claims: [7] });
    });
  });

  test.each(['queue.json', 'config.json'])('%s: a refresh past the first lease keeps the claims visible to a peer', (file) => {
    withBroken(file, () => {
      const later = { ...realDeps, nowMs: () => Date.now() + 60 * 60_000 };
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(refreshHeartbeatForCampaign(dir(), { ...realDeps, nowMs: () => Date.now() + 30 * 60_000 })).toBe(true);
        expect(errors.mock.calls.flat().join('\n')).toContain(file);
      } finally {
        errors.mockRestore();
      }
      expect(detectForCampaign(campaign(wt2), later)?.peers.map((p) => p.claims)).toEqual([[7]]);
    });
  });

  test('config.json: the renewed record keeps its role and manager', () => {
    const config = path.join(dir(), 'config.json');
    withBroken('config.json', () => {
      const coordination = { role: 'peer', manager_session: 'manager-1' };
      writeJson(config, { usage_budget: { coordination } });
      expect(run(['heartbeat', '--turn', '2', '--campaign-dir', dir()]).code).toBe(0);
      expect(ownRecord()).toMatchObject(coordination);
      fs.writeFileSync(config, '{not json');
      expect(run(['heartbeat', '--turn', '3', '--campaign-dir', dir()]).code).toBe(1);
      expect(ownRecord()).toMatchObject({ turn: 3, ...coordination });
    });
  });

  test('queue.json: a host-scoped session still captures a new claim', () => {
    withBroken('queue.json', () => {
      const deps = { ...realDeps, hostSessionId: () => 'host-capture' };
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(ensureHeartbeatForCampaign(dir(), deps, { claim: 9 })).toBe(true);
        const record = JSON.parse(fs.readFileSync(path.join(registry, 'host-capture.json'), 'utf-8'));
        expect(record.claims).toContain(9);
      } finally {
        errors.mockRestore();
        run(['release', '--campaign-dir', dir()], deps);
        fs.rmSync(path.join(dir(), '.tmp', 'campaign-last-session.json'), { force: true });
      }
    });
  });

  test('config.json: detect exits 1 naming the file', () => {
    withBroken('config.json', () => {
      const r = run(['detect', '--campaign-dir', dir()]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('config.json');
    });
  });
});

describe('peer-campaigns: entries that are not plain record files', () => {
  const detectWt2 = () => JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout);

  test.skipIf(!supportsSymlinks())('a directory named *.json and a dangling symlink are unreadable, and named', () => {
    fs.mkdirSync(registry, { recursive: true });
    const dir = path.join(registry, 'dir.json');
    const link = path.join(registry, 'link.json');
    fs.mkdirSync(dir);
    fs.symlinkSync(path.join(root, 'nowhere.json'), link);
    try {
      expect(detectWt2()).toMatchObject({ verdict: 'unknown', unreadable: 2, unreadable_files: ['dir.json', 'link.json'] });
    } finally {
      fs.rmSync(dir, { recursive: true });
      fs.rmSync(link);
    }
  });

  test('a directory named *.json lapses by its own mtime, like any record', () => {
    fs.mkdirSync(registry, { recursive: true });
    const dir = path.join(registry, 'stale-dir.json');
    fs.mkdirSync(dir);
    const old = new Date(Date.now() - 90 * 60_000);
    fs.utimesSync(dir, old, old);
    try {
      expect(detectWt2()).toMatchObject({ verdict: 'solo', unreadable: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  test('a garbage file whose mtime is more than one lease ahead lapses', () => {
    fs.mkdirSync(registry, { recursive: true });
    const future = path.join(registry, 'future.json');
    fs.writeFileSync(future, 'garbage');
    const ahead = new Date(Date.now() + 120 * 60_000);
    fs.utimesSync(future, ahead, ahead);
    try {
      expect(detectWt2()).toMatchObject({ verdict: 'solo', unreadable: 0 });
    } finally {
      fs.rmSync(future);
    }
  });
});

describe('peer-campaigns: worktree paths', () => {
  test("a worktree under R&D/wt it's heartbeats and is seen by its peers", () => {
    const odd = path.join(root, 'R&D', "wt it's");
    fs.mkdirSync(path.dirname(odd), { recursive: true });
    git(wt1, ['worktree', 'add', '-q', '-b', 'odd', odd]);
    fs.mkdirSync(campaign(odd));
    try {
      expect(cli(['heartbeat', '--campaign-dir', campaign(odd), '--turn', '3']).code).toBe(0);
      const out = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)]).stdout);
      expect(out.peers.map((p: { worktree: string }) => p.worktree)).toContain(fs.realpathSync(odd));
    } finally {
      cli(['release', '--campaign-dir', campaign(odd)]);
    }
  });

  test('a worktree path a peer could not read is refused at heartbeat, writing nothing', () => {
    const bad = path.join(root, 'cost$dir');
    git(wt1, ['worktree', 'add', '-q', '-b', 'bad', bad]);
    fs.mkdirSync(campaign(bad));
    const before = registryFiles().length;
    const r = cli(['heartbeat', '--campaign-dir', campaign(bad), '--turn', '1']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('cannot be recorded');
    expect(registryFiles()).toHaveLength(before);
  });
});

describe('peer-campaigns heartbeat write failure', () => {
  const asRoot = process.getuid?.() === 0;

  // POSIX-only: chmod 0o555 does not enforce read-only directory permissions on Windows.
  test.skipIf(IS_WINDOWS || asRoot)('an unwritable registry exits 1 with one line and no stack trace', () => {
    fs.mkdirSync(registry, { recursive: true });
    fs.chmodSync(registry, 0o555);
    try {
      const r = run(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '41']);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/^peer-campaigns: heartbeat could not be written \(EACCES\): .+campaigns$/);
      expect(r.err).not.toContain('\n');
      expect(r.err).not.toMatch(/^\s+at /m);
    } finally {
      fs.chmodSync(registry, 0o755);
    }
  });

  test('a non-filesystem error from the heartbeat still propagates', () => {
    const deps: RegistryDeps = { ...realDeps, hostname: () => { throw new TypeError('boom'); } };
    expect(() => run(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '42'], deps)).toThrow('boom');
  });
});

describe('peer-campaigns in process: refusal and lstat', () => {
  test('a host a peer could not read is refused with exit 1 and no record', () => {
    const before = registryFiles().length;
    const r = run(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '4'], { ...realDeps, hostname: () => 'box"$(id)' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot be recorded');
    expect(registryFiles()).toHaveLength(before);
  });

  test("a first heartbeat mints this session's token, then release removes the record", () => {
    fs.rmSync(path.join(campaign(wt1), '.tmp', 'campaign-session.json'), { force: true });
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '30']).code).toBe(0);
    const token = JSON.parse(fs.readFileSync(path.join(campaign(wt1), '.tmp', 'campaign-session.json'), 'utf-8')).session;
    expect(registryFiles()).toContain(`${token}.json`);
    expect(run(['release', '--campaign-dir', campaign(wt1)]).out).toContain(token);
  });

  test.skipIf(!supportsSymlinks())('readRegistry lstats every entry: a dir and a dangling link have no text and keep their own mtime', () => {
    const reg = makeTempDir('peer-registry');
    try {
      fs.mkdirSync(path.join(reg, 'dir.json'));
      fs.symlinkSync(path.join(reg, 'missing'), path.join(reg, 'link.json'));
      fs.writeFileSync(path.join(reg, 'ok.json'), '{}');
      fs.writeFileSync(path.join(reg, 'ok.json.tmp'), '{}');
      const old = new Date(Date.now() - 90 * 60_000);
      fs.utimesSync(path.join(reg, 'dir.json'), old, old);
      const { entries, dirError } = readRegistry(reg);
      expect(dirError).toBe(false);
      const byName = Object.fromEntries(entries.map((e) => [e.file, e]));
      expect(Object.keys(byName).sort()).toEqual(['dir.json', 'link.json', 'ok.json']);
      expect(byName['dir.json'].text).toBeNull();
      expect(byName['dir.json'].mtimeMs).toBeLessThan(Date.now() - 80 * 60_000);
      expect(byName['link.json'].text).toBeNull();
      expect(byName['ok.json'].text).toBe('{}');
    } finally {
      fs.rmSync(reg, { recursive: true, force: true });
    }
  });

  // POSIX-only: chmod 0o444 does not block directory traversal (EACCES on lstat) on Windows.
  test.skipIf(IS_WINDOWS || process.getuid?.() === 0)('an entry that lists but cannot be lstat-ed (EACCES) is unreadable and fresh, never skipped', () => {
    const reg = makeTempDir('peer-registry-noexec');
    fs.writeFileSync(path.join(reg, 'locked.json'), '{}');
    fs.chmodSync(reg, 0o444);
    try {
      expect(readRegistry(reg, 1_000_000)).toEqual({ entries: [{ file: 'locked.json', text: null, mtimeMs: 1_000_000 }], dirError: false });
    } finally {
      fs.chmodSync(reg, 0o755);
      fs.rmSync(reg, { recursive: true, force: true });
    }
  });

  test('a Windows worktree is recorded with forward slashes; a POSIX path is kept as is', () => {
    expect(recordedWorktree('C:\\Users\\me\\repo\\wt', '\\')).toBe('C:/Users/me/repo/wt');
    expect(recordedWorktree('/repo/odd\\name', '/')).toBe('/repo/odd\\name');
  });

  // POSIX-only: chmod 0o000 does not block directory listing on Windows.
  test.skipIf(IS_WINDOWS || process.getuid?.() === 0)('readRegistry reports an unlistable dir and an absent one apart', () => {
    expect(readRegistry(path.join(root, 'no-such-registry'))).toEqual({ entries: [], dirError: false });
    const reg = makeTempDir('peer-registry-locked');
    fs.chmodSync(reg, 0o000);
    try {
      expect(readRegistry(reg).dirError).toBe(true);
    } finally {
      fs.chmodSync(reg, 0o755);
      fs.rmSync(reg, { recursive: true, force: true });
    }
  });
});

describe('refreshHeartbeatForCampaign', () => {
  test('refreshes an existing session heartbeat_at while preserving turn, started_at and host_session so the lease stays alive', () => {
    const t0 = Date.parse('2026-12-03T10:00:00.000Z');
    const tRefresh = t0 + 30 * 60_000;
    const tCheck = t0 + 50 * 60_000;
    const baseDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '12', '--host-session', 'mgr_keep'], { ...baseDeps, nowMs: () => t0 }).code).toBe(0);

    expect(refreshHeartbeatForCampaign(campaign(wt1), { ...baseDeps, nowMs: () => tRefresh })).toBe(true);

    const detected = detectForCampaign(campaign(wt2), { ...baseDeps, nowMs: () => tCheck });
    const wt1Peer = detected?.peers.find((p) => p.worktree === recordedWorktree(fs.realpathSync(wt1)));
    expect(wt1Peer).toMatchObject({
      turn: 12,
      host_session: 'mgr_keep',
      heartbeat_at: new Date(tRefresh).toISOString(),
      claims: [10, 11],
    });
    const token = JSON.parse(fs.readFileSync(path.join(campaign(wt1), '.tmp', 'campaign-session.json'), 'utf-8')).session as string;
    const raw = JSON.parse(fs.readFileSync(path.join(registry, `${token}.json`), 'utf-8')) as { started_at: string; heartbeat_at: string; turn: number };
    expect(raw.started_at).toBe(new Date(t0).toISOString());
    expect(raw.heartbeat_at).toBe(new Date(tRefresh).toISOString());
    expect(raw.turn).toBe(12);
    expect(run(['release', '--campaign-dir', campaign(wt1)], baseDeps).code).toBe(0);
  });

  test('refreshes a host-scoped session in place without minting a token file', () => {
    const t0 = Date.parse('2026-12-03T10:00:00.000Z');
    const tRefresh = t0 + 25 * 60_000;
    const hostId = 'cccccccc-3333-4000-8000-000000000003';
    const tokenPath = path.join(campaign(wt1), '.tmp', 'campaign-session.json');
    fs.rmSync(tokenPath, { force: true });
    const hostDeps: RegistryDeps = { ...realDeps, hostSessionId: () => hostId, hostPid: () => process.pid };
    try {
      expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '7', '--host-session', 'host_keep'], { ...hostDeps, nowMs: () => t0 }).code).toBe(0);
      expect(refreshHeartbeatForCampaign(campaign(wt1), { ...hostDeps, nowMs: () => tRefresh })).toBe(true);
      expect(fs.existsSync(tokenPath)).toBe(false);
      const raw = JSON.parse(fs.readFileSync(path.join(registry, `${hostId}.json`), 'utf-8')) as {
        turn: number;
        host_session: string | null;
        host_pid: number | null;
        started_at: string;
        heartbeat_at: string;
      };
      expect(raw).toMatchObject({
        turn: 7,
        host_session: 'host_keep',
        host_pid: process.pid,
        started_at: new Date(t0).toISOString(),
        heartbeat_at: new Date(tRefresh).toISOString(),
      });
    } finally {
      run(['release', '--campaign-dir', campaign(wt1)], hostDeps);
    }
  });

  test('returns false and writes nothing after release, without a session token, or outside a git repo', () => {
    const baseDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '4'], baseDeps).code).toBe(0);
    expect(run(['release', '--campaign-dir', campaign(wt1)], baseDeps).code).toBe(0);
    const before = registryFiles();
    // Session token still exists on disk, but the registry record was released (`!own` path).
    expect(refreshHeartbeatForCampaign(campaign(wt1), baseDeps)).toBe(false);
    expect(registryFiles()).toEqual(before);

    // No session token and no host session (`!session` path): must not mint a token file or registry record.
    const tokenPath = path.join(campaign(wt1), '.tmp', 'campaign-session.json');
    fs.rmSync(tokenPath, { force: true });
    expect(refreshHeartbeatForCampaign(campaign(wt1), baseDeps)).toBe(false);
    expect(fs.existsSync(tokenPath)).toBe(false);
    expect(registryFiles()).toEqual(before);

    const outside = makeTempDir('peer-refresh-nogit');
    try {
      expect(refreshHeartbeatForCampaign(path.join(outside, '.blackhole'), baseDeps)).toBe(false);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('returns false without throwing when the heartbeat record is refused', () => {
    const baseDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    try {
      expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '5'], baseDeps).code).toBe(0);
      expect(refreshHeartbeatForCampaign(campaign(wt1), { ...baseDeps, hostname: () => 'bad"host' })).toBe(false);
    } finally {
      run(['release', '--campaign-dir', campaign(wt1)], baseDeps);
    }
  });

  test.skipIf(IS_WINDOWS || process.getuid?.() === 0)('returns false on an unwritable registry', () => {
    const baseDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '6'], baseDeps).code).toBe(0);
    fs.chmodSync(registry, 0o555);
    try {
      expect(refreshHeartbeatForCampaign(campaign(wt1), baseDeps)).toBe(false);
    } finally {
      fs.chmodSync(registry, 0o755);
      run(['release', '--campaign-dir', campaign(wt1)], baseDeps);
    }
  });

  test('propagates non-filesystem errors from refreshHeartbeatForCampaign', () => {
    const baseDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    try {
      expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '6'], baseDeps).code).toBe(0);
      expect(() =>
        refreshHeartbeatForCampaign(campaign(wt1), {
          ...baseDeps,
          hostname: () => {
            throw new TypeError('unexpected');
          },
        }),
      ).toThrow('unexpected');
    } finally {
      run(['release', '--campaign-dir', campaign(wt1)], baseDeps);
    }
  });
});

describe('peer-campaigns detect --issue (forge leg)', () => {
  let repo: string;
  let dir: string;
  const deps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
  const noRefs = () => null;

  beforeAll(() => {
    repo = makeTempDir('peer-forge-');
    git(repo, ['init', '-q']);
    dir = path.join(repo, '.blackhole');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  const adapterReturning = (result: Record<string, unknown> | Error) => {
    const calls: unknown[][] = [];
    const adapter = {
      claim: async (...args: unknown[]) => {
        calls.push(args);
        if (result instanceof Error) throw result;
        return result;
      },
    } as unknown as ForgeAdapter;
    return { adapter, calls };
  };
  const detect = async (extra: string[], f: ReturnType<typeof adapterReturning>) =>
    runAsync(['detect', '--campaign-dir', dir, ...extra], deps, { adapter: f.adapter, git: noRefs });

  test.each([['open-pr'], ['branch:origin/cursor/issue-7'], ['acct-b']])('a forge hold (%s) and no local heartbeat is peers, not solo', async (heldBy) => {
    const f = adapterReturning({ verdict: 'HELD', held_by: heldBy });
    const r = await detect(['--issue', '7'], f);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out as string)).toMatchObject({ verdict: 'peers', reach: 'clone+forge', forge_peers: [{ issue: 7, held_by: heldBy }] });
    expect(f.calls[0].slice(0, 3)).toEqual([7, '', '']);
    expect((f.calls[0][3] as { guard: { probeOnly: boolean } }).guard.probeOnly).toBe(true);
  });

  describe('with catchup.lane set, the own lane is never a peer', () => {
    const ownDir = () => {
      const d = path.join(repo, 'lane-cfg');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github', catchup: { lane: 'pacer-a' } }));
      return d;
    };
    // Mirrors the real claim guard: own labels (ownLanes) and own-lane branches are not foreign.
    const { claimIssue } = require('./lib/forge-adapter/claim.ts') as typeof import('./lib/forge-adapter/claim.ts');
    const adapterWith = (labels: string[]) =>
      ({
        claim: (issue: number, lane: string, user: string, lease: never) =>
          claimIssue({ read: async () => ({ labels, assignees: [], state: 'OPEN', updatedAt: fresh }), prActivity: async () => null } as never, issue, lane, user, lease),
      }) as unknown as ForgeAdapter;
    const refs = (...lines: string[]) => (_cwd: string, a: string[]) => (a[0] === 'for-each-ref' ? lines.join('\n') : null);
    const fresh = new Date().toISOString();
    const run7 = (labels: string[], git: ReturnType<typeof refs> | typeof noRefs) =>
      runAsync(['detect', '--campaign-dir', ownDir(), '--issue', '7'], deps, { adapter: adapterWith(labels), git }).then((r) => JSON.parse(r.out as string));

    test('own label is solo', async () => expect((await run7(['in-progress:pacer-a'], noRefs)).verdict).toBe('solo'));
    test('own pushed branch is solo', async () => expect((await run7([], refs(`origin/pacer-a/issue-7\t${fresh}`))).verdict).toBe('solo'));
    test('a foreign lane label is still peers', async () => {
      const r = await run7(['in-progress:pacer-b'], noRefs);
      expect(r).toMatchObject({ verdict: 'peers', forge_peers: [{ issue: 7, held_by: 'pacer-b' }] });
    });
    test('a foreign lane branch is still peers', async () => expect((await run7([], refs(`origin/pacer-b/issue-7\t${fresh}`))).verdict).toBe('peers'));
    test('a legacy-pair lane label is peers when another lane is configured', async () => {
      const r = await run7(['in-progress:claude'], noRefs);
      expect(r).toMatchObject({ verdict: 'peers', forge_peers: [{ issue: 7, held_by: 'claude' }] });
    });
  });

  test('no forge hold stays solo with reach clone+forge', async () => {
    const r = await detect(['--issue', '7'], adapterReturning({ verdict: 'CLEAR' }));
    expect(JSON.parse(r.out as string)).toEqual({ schema_version: 1, verdict: 'solo', reach: 'clone+forge', unreadable: 0, unreadable_files: [], peers: [], forge_peers: [], forge_checked: [7], forge_failed: [] });
  });

  test('without --issue the forge is never read and reach stays clone', async () => {
    const f = adapterReturning({ verdict: 'HELD', held_by: 'open-pr' });
    const r = await detect([], f);
    expect(f.calls).toEqual([]);
    expect(JSON.parse(r.out as string)).toEqual({ schema_version: 1, verdict: 'solo', reach: 'clone', unreadable: 0, unreadable_files: [], peers: [] });
  });

  test('a forge failure never reports solo: verdict unknown, note on stderr', async () => {
    const r = await detect(['--issue', '7'], adapterReturning(new Error('rate limited')));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out as string)).toMatchObject({ verdict: 'unknown', forge_peers: [], forge_failed: [7] });
    expect(r.err).toContain('rate limited');
  });

  describe('--issues (several issues, one call)', () => {
    // Issue 8 is held by another lane, 9 is clear, 10's forge read fails.
    const perIssue = () => {
      const calls: number[] = [];
      const adapter = {
        claim: async (issue: number) => {
          calls.push(issue);
          if (issue === 8) return { verdict: 'HELD', held_by: 'pacer-b' };
          if (issue === 10) throw new Error('rate limited');
          return { verdict: 'CLEAR' };
        },
      } as unknown as ForgeAdapter;
      return { adapter, calls };
    };
    const detectMany = (list: string) => {
      const f = perIssue();
      return runAsync(['detect', '--campaign-dir', dir, '--issues', list], deps, { adapter: f.adapter, git: noRefs }).then((r) => ({ r, f }));
    };

    test('one foreign hold among several is peers and names the held issue', async () => {
      const { r, f } = await detectMany('9,8');
      expect(f.calls).toEqual([9, 8]);
      expect(JSON.parse(r.out as string)).toMatchObject({ verdict: 'peers', reach: 'clone+forge', forge_peers: [{ issue: 8, held_by: 'pacer-b' }], forge_checked: [9, 8], forge_failed: [] });
    });

    test('a forge failure on one issue is unknown, never solo, and the other issues are still probed', async () => {
      const { r, f } = await detectMany('9,10,11');
      expect(f.calls).toEqual([9, 10, 11]);
      expect(JSON.parse(r.out as string)).toMatchObject({ verdict: 'unknown', forge_peers: [], forge_failed: [10] });
      expect(r.err).toContain('#10');
    });

    test('a hold outranks a failure on another issue', async () => {
      expect(JSON.parse(((await detectMany('8,10')).r.out) as string)).toMatchObject({ verdict: 'peers', forge_failed: [10] });
    });

    test('duplicates are probed once; malformed or more than MAX_FORGE_ISSUES values are a usage error', async () => {
      expect((await detectMany('9,9')).f.calls).toEqual([9]);
      expect((await detectMany('9,x')).r.code).toBe(2);
      expect((await detectMany('')).r.code).toBe(2);
      const tooMany = Array.from({ length: MAX_FORGE_ISSUES + 1 }, (_, i) => i + 1).join(',');
      expect((await detectMany(tooMany)).r.code).toBe(2);
    });

    test('runs git for-each-ref only once across all --issues in a single detect call (#3251)', async () => {
      const f = perIssue();
      let forEachRefCalls = 0;
      const countingGit = (_cwd: string, a: string[]) => {
        if (a[0] === 'for-each-ref') {
          forEachRefCalls++;
          return 'origin/claude/issue-8\t2026-12-25T00:00:00Z\n';
        }
        return null;
      };
      const r = await runAsync(['detect', '--campaign-dir', dir, '--issues', '9,8,11'], deps, {
        adapter: f.adapter,
        git: countingGit,
      });
      expect(r.code).toBe(0);
      expect(f.calls).toEqual([9, 8, 11]);
      expect(forEachRefCalls).toBe(1);
    });
  });

  test('--issue needs a positive whole number', async () => {
    const r = await detect(['--issue', 'abc'], adapterReturning({ verdict: 'CLEAR' }));
    expect(r.code).toBe(2);
  });
});

describe('ensureHeartbeatForCampaign', () => {
  const hostDeps = (id: string | null, nowMs?: number): RegistryDeps => ({ ...realDeps, hostSessionId: () => id, hostPid: () => process.pid, ...(nowMs === undefined ? {} : { nowMs: () => nowMs }) });
  const recordFile = (session: string) => path.join(registry, `${session}.json`);
  const readRecord = (session: string) => JSON.parse(fs.readFileSync(recordFile(session), 'utf-8')) as { turn: number; heartbeat_at: string; started_at: string };
  const tokenFile = () => path.join(campaign(wt2), '.tmp', 'campaign-session.json');
  const reset = () => {
    fs.rmSync(registry, { recursive: true, force: true });
    fs.rmSync(tokenFile(), { force: true });
  };
  beforeEach(reset);
  afterEach(reset);

  test('a host-scoped session with no record gets one at turn 0', () => {
    expect(ensureHeartbeatForCampaign(campaign(wt1), hostDeps('ens_new'))).toBe(true);
    expect(readRecord('ens_new').turn).toBe(0);
    expect(registryFiles()).toEqual(['ens_new.json']);
  });

  test('an existing record keeps its turn and started_at and only moves heartbeat_at', () => {
    const t0 = Date.parse('2026-12-21T10:00:00.000Z');
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '7'], hostDeps('ens_old', t0)).code).toBe(0);
    expect(ensureHeartbeatForCampaign(campaign(wt1), hostDeps('ens_old', t0 + 60_000))).toBe(true);
    expect(readRecord('ens_old')).toMatchObject({ turn: 7, started_at: new Date(t0).toISOString(), heartbeat_at: new Date(t0 + 60_000).toISOString() });
  });

  test('token mode writes nothing and mints no session token', () => {
    expect(ensureHeartbeatForCampaign(campaign(wt2), hostDeps(null))).toBe(false);
    expect(registryFiles()).toEqual([]);
    expect(fs.existsSync(tokenFile())).toBe(false);
  });

  test('an unusable host session id is token mode too', () => {
    expect(ensureHeartbeatForCampaign(campaign(wt2), hostDeps('bad id!'))).toBe(false);
    expect(registryFiles()).toEqual([]);
  });

  test('outside a git repo returns false', () => {
    const outside = makeTempDir('peer-ensure-nogit');
    try {
      expect(ensureHeartbeatForCampaign(path.join(outside, '.blackhole'), hostDeps('ens_nogit'))).toBe(false);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('a registry that cannot be created returns false without throwing', () => {
    const parent = path.dirname(registry);
    fs.rmSync(parent, { recursive: true, force: true });
    fs.writeFileSync(parent, 'not a directory');
    try {
      expect(ensureHeartbeatForCampaign(campaign(wt1), hostDeps('ens_blocked'))).toBe(false);
    } finally {
      fs.rmSync(parent, { force: true });
    }
  });

  test('propagates non-filesystem errors', () => {
    expect(() => ensureHeartbeatForCampaign(campaign(wt1), { ...hostDeps('ens_boom'), hostname: () => { throw new TypeError('unexpected'); } })).toThrow('unexpected');
  });
});

describe('per-session claims', () => {
  const T0 = Date.parse('2026-12-21T10:00:00.000Z');
  const depsFor = (id: string, pid: number, nowMs = T0): RegistryDeps => ({ ...realDeps, hostSessionId: () => id, hostPid: () => pid, nowMs: () => nowMs });
  const readRecord = (session: string) => JSON.parse(fs.readFileSync(path.join(registry, `${session}.json`), 'utf-8')) as { claims: number[]; campaign_dir?: string };
  const reset = () => fs.rmSync(registry, { recursive: true, force: true });
  beforeEach(reset);
  afterEach(reset);

  test('two host-scoped sessions on one campaign dir publish only the units each captured', () => {
    expect(ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_a', process.pid), { claim: 10 })).toBe(true);
    expect(ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_b', process.ppid), { claim: 11 })).toBe(true);
    expect(readRecord('sess_a').claims).toEqual([10]);
    expect(readRecord('sess_b').claims).toEqual([11]);
    expect(readRecord('sess_a').campaign_dir).toBe(campaign(wt1));
    // A plain heartbeat keeps what the session already recorded; routing alone claims nothing.
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], depsFor('sess_a', process.pid)).code).toBe(0);
    expect(readRecord('sess_a').claims).toEqual([10]);
    expect(ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_c', 1))).toBe(true);
    expect(readRecord('sess_c').claims).toEqual([]);
  });

  test('a unit two live sessions both captured stays with the older one', () => {
    ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_old', process.pid, T0), { claim: 10 });
    ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_new', process.ppid, T0 + 1000), { claim: 10 });
    expect(readRecord('sess_old').claims).toEqual([10]);
    expect(readRecord('sess_new').claims).toEqual([]);
  });

  test('a successor inherits its superseded predecessor claims and the predecessor file is removed', () => {
    const gone = deadPid();
    ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_pred', gone, T0), { claim: 10 });
    expect(readRecord('sess_pred').claims).toEqual([10]);
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], depsFor('sess_succ', process.pid, T0 + 60_000)).code).toBe(0);
    expect(readRecord('sess_succ').claims).toEqual([10]);
    expect(registryFiles()).toEqual(['sess_succ.json']);
  });

  /** Runs `check` with `file` of wt1's campaign dir set to `text`, then restores it. */
  const withFile = (file: string, text: string, check: (full: string) => void) => {
    const full = path.join(campaign(wt1), file);
    const before = fs.existsSync(full) ? fs.readFileSync(full) : null;
    fs.writeFileSync(full, text);
    try {
      check(full);
    } finally {
      if (before === null) fs.rmSync(full, { force: true });
      else fs.writeFileSync(full, before);
    }
  };

  test('with a queue that does not parse, a unit an older session holds still stays with it', () => {
    ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_old', process.pid, T0), { claim: 10 });
    withFile('queue.json', '{not json', () => {
      const errors = spyOn(console, 'error').mockImplementation(() => {});
      try {
        ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_new', process.ppid, T0 + 1000), { claim: 10 });
        ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_new', process.ppid, T0 + 1000), { claim: 11 });
      } finally {
        errors.mockRestore();
      }
    });
    expect(readRecord('sess_old').claims).toEqual([10]);
    expect(readRecord('sess_new').claims).toEqual([11]);
  });

  test('with a config that does not parse, a successor keeps its predecessor role and manager', () => {
    const coordination = { role: 'peer', manager_session: 'manager-1' };
    withFile('config.json', JSON.stringify({ usage_budget: { coordination } }), (config) => {
      ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_pred', deadPid(), T0), { claim: 10 });
      fs.writeFileSync(config, '{not json');
      expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], depsFor('sess_succ', process.pid, T0 + 60_000)).code).toBe(1);
    });
    expect(readRecord('sess_succ')).toMatchObject({ claims: [10], ...coordination });
    expect(registryFiles()).toEqual(['sess_succ.json']);
  });

  test('a token-mode heartbeat still publishes every non-done queue unit', () => {
    const tokenDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => process.pid };
    const token = path.join(campaign(wt2), '.tmp', 'campaign-session.json');
    fs.mkdirSync(path.dirname(token), { recursive: true });
    fs.writeFileSync(path.join(campaign(wt2), 'queue.json'), fs.readFileSync(path.join(campaign(wt1), 'queue.json')));
    try {
      expect(ensureHeartbeatForCampaign(campaign(wt2), tokenDeps, { claim: 12 })).toBe(false);
      expect(run(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '1'], tokenDeps).code).toBe(0);
      const [file] = registryFiles();
      expect(JSON.parse(fs.readFileSync(path.join(registry, file as string), 'utf-8')).claims).toEqual([10, 11]);
    } finally {
      fs.rmSync(path.join(campaign(wt2), 'queue.json'), { force: true });
      fs.rmSync(token, { force: true });
    }
  });

  test('a claim on an unwritable registry returns false without throwing', () => {
    const parent = path.dirname(registry);
    fs.rmSync(parent, { recursive: true, force: true });
    fs.writeFileSync(parent, 'not a directory');
    try {
      expect(ensureHeartbeatForCampaign(campaign(wt1), depsFor('sess_blocked', process.pid), { claim: 10 })).toBe(false);
    } finally {
      fs.rmSync(parent, { force: true });
    }
  });
});

describe('state writers register a host-scoped session as a peer', () => {
  const HEAD = 'c'.repeat(40);
  const routeReturn = () => ({
    status: 'routed', trigger: 'initial',
    route: {
      needs_split: false, needs_clarification: false, needs_research: false, needs_investigation: false,
      needs_design: false, needs_brainstorm: false, needs_analysis: false,
      task_type: 'feature', plan_mode: 'quick', security_review_required: false, docs_impact: false, ui: false,
      confidence: { split: 90, design: 90, plan_mode: 90, security: 90, docs: 90, brainstorm: 90, analysis: 90, ui: 90 },
      body_hash: 'a'.repeat(64), computed_at_phase: 'handle', revision: 1,
    },
  });
  const scripts = path.resolve(import.meta.dirname);
  const writer = (script: string, args: string[], hostSession: string) => {
    const env: Record<string, string | undefined> = { ...process.env, [HOST_ENV]: hostSession, [PID_ENV]: String(process.pid) };
    const r = spawnSync('bun', ['run', path.join(scripts, script), ...args], { cwd: root, encoding: 'utf-8', env });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const observe = () => JSON.parse(cli(['detect', '--campaign-dir', campaign(wt1)], 'observer_b', process.pid).stdout) as { verdict: string; peers: { worktree: string; turn: number }[] };
  const dirA = () => campaign(wt2);
  const reset = () => {
    fs.rmSync(registry, { recursive: true, force: true });
    for (const f of ['queue.json', 'findings-ledger.json', 'aggregate.json', 'route.json']) fs.rmSync(path.join(dirA(), f), { force: true });
  };
  beforeEach(() => {
    reset();
    writeJson(path.join(dirA(), 'queue.json'), { refreshed_at: 'x', issues: { '7': { status: 'in-flight', phase: 'review', pr: 12, review_iteration: 0 }, '12': { status: 'ready', phase: 'handle' } } });
    writeJson(path.join(dirA(), 'findings-ledger.json'), { refreshed_at: 'x', next_id: 1, findings: [], next_routing_id: 1, routing_decisions: [] });
  });
  afterEach(reset);

  test('control: with no writer run, the other session sees no peer', () => {
    expect(observe().verdict).toBe('solo');
  });

  test('record-route, never having run heartbeat, makes session A visible to session B', () => {
    const r = writer('record-route.ts', ['attempt', '--campaign-dir', dirA(), '--issue', '12'], 'writer_a');
    expect(r.code).toBe(0);
    const seen = observe();
    expect(seen.verdict).not.toBe('solo');
    expect(seen.peers).toHaveLength(1);
    expect(seen.peers[0]).toMatchObject({ worktree: fs.realpathSync(wt2), turn: 0 });
  });

  test('record-review makes the session visible after a recorded verdict', () => {
    writeJson(path.join(dirA(), 'aggregate.json'), { status: 'approved', findings: [], lgtm: true, blockers_count: 0, pareto_candidates: [], unresolved_recheck: [] });
    const r = writer('record-review.ts', ['--campaign-dir', dirA(), '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', path.join(dirA(), 'aggregate.json')], 'writer_a');
    expect(r.code).toBe(0);
    expect(observe().verdict).not.toBe('solo');
  });

  test('a refused record-review leaves the registry empty', () => {
    writeJson(path.join(dirA(), 'aggregate.json'), { status: 'error', findings: [], error: 'boom' });
    const r = writer('record-review.ts', ['--campaign-dir', dirA(), '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', path.join(dirA(), 'aggregate.json')], 'writer_a');
    expect(r.code).toBe(1);
    expect(registryFiles()).toEqual([]);
  });

  test('campaign-record makes the session visible after a successful write', () => {
    const r = writer('campaign-record.ts', ['decision', '--text', 'registers the writer', '--campaign-dir', dirA()], 'writer_a');
    expect(r.code).toBe(0);
    expect(observe().verdict).not.toBe('solo');
  });

  test('record-route on the --route-file path makes the session visible', () => {
    writeJson(path.join(dirA(), 'route.json'), routeReturn());
    const r = writer('record-route.ts', ['--campaign-dir', dirA(), '--issue', '12', '--route-file', path.join(dirA(), 'route.json')], 'writer_a');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ recorded: true });
    expect(observe().verdict).not.toBe('solo');
  });

  test('an already-recorded record-route (recorded:false) leaves the registry empty', () => {
    const args = ['--campaign-dir', dirA(), '--issue', '12', '--route-file', path.join(dirA(), 'route.json')];
    writeJson(path.join(dirA(), 'route.json'), routeReturn());
    expect(writer('record-route.ts', args, 'writer_a').code).toBe(0);
    fs.rmSync(registry, { recursive: true, force: true });
    const again = writer('record-route.ts', args, 'writer_a');
    expect(JSON.parse(again.stdout)).toMatchObject({ recorded: false });
    expect(registryFiles()).toEqual([]);
  });

  test('an already-recorded record-review (recorded:false) leaves the registry empty', () => {
    writeJson(path.join(dirA(), 'aggregate.json'), { status: 'approved', findings: [], lgtm: true, blockers_count: 0, pareto_candidates: [], unresolved_recheck: [] });
    const args = ['--campaign-dir', dirA(), '--issue', '7', '--pr', '12', '--head', HEAD, '--aggregate-file', path.join(dirA(), 'aggregate.json')];
    expect(writer('record-review.ts', args, 'writer_a').code).toBe(0);
    fs.rmSync(registry, { recursive: true, force: true });
    const again = writer('record-review.ts', args, 'writer_a');
    expect(JSON.parse(again.stdout)).toMatchObject({ recorded: false });
    expect(registryFiles()).toEqual([]);
  });

  test.each([['keep-awake', ['--workers', '0']], ['ask', []], ['rearm', []]])('campaign-record %s does not register the session', (sub, extra) => {
    const r = writer('campaign-record.ts', [sub, ...extra, '--campaign-dir', dirA()], 'writer_a');
    expect(registryFiles()).toEqual([]);
    expect(r.stderr).not.toContain('Unknown subcommand');
  });

  test('a failed campaign-record leaves the registry empty', () => {
    const r = writer('campaign-record.ts', ['bogus', '--campaign-dir', dirA()], 'writer_a');
    expect(r.code).toBe(1);
    expect(registryFiles()).toEqual([]);
  });
});

describe('sameCampaignDir', () => {
  test('equal and path.resolve-equal dirs match; another dir, an absent value and a traversal string do not', () => {
    expect(sameCampaignDir({ campaign_dir: '/repo/.blackhole' }, '/repo/.blackhole')).toBe(true);
    expect(sameCampaignDir({ campaign_dir: '/repo/x/../.blackhole' }, '/repo/.blackhole')).toBe(true);
    expect(sameCampaignDir({ campaign_dir: '/other/.blackhole' }, '/repo/.blackhole')).toBe(false);
    expect(sameCampaignDir({}, '/repo/.blackhole')).toBe(false);
    expect(sameCampaignDir({ campaign_dir: '/repo/../../etc' }, '/repo/.blackhole')).toBe(false);
  });
});

describe('ownSessionsForCampaign', () => {
  const T0 = Date.parse('2026-12-21T10:00:00.000Z');
  const depsFor = (id: string | null, pid: number): RegistryDeps => ({ ...realDeps, hostSessionId: () => id, hostPid: () => pid, nowMs: () => T0 });
  const reset = () => fs.rmSync(registry, { recursive: true, force: true });
  beforeEach(reset);
  afterEach(reset);

  test('lists this session and the earlier sessions of this campaign it supersedes', () => {
    ensureHeartbeatForCampaign(campaign(wt1), depsFor('own_pred', deadPid()), { claim: 10 });
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], depsFor('own_succ', process.pid)).code).toBe(0);
    expect(ownSessionsForCampaign(campaign(wt1), depsFor('own_succ', process.pid))).toEqual(['own_succ']);
    // A record left by a gone predecessor that the successor has not yet replaced is superseded, not a peer.
    ensureHeartbeatForCampaign(campaign(wt1), depsFor('own_pred2', deadPid()), { claim: 11 });
    expect(ownSessionsForCampaign(campaign(wt1), depsFor('own_succ', process.pid))).toEqual(['own_succ', 'own_pred2']);
  });

  test('is empty outside a git repo and when the session has no id', () => {
    expect(ownSessionsForCampaign(path.join(root, '..', 'no-such-repo-dir', '.blackhole'), depsFor('x_1', 1))).toEqual([]);
    expect(ownSessionsForCampaign(path.join(campaign(wt2), 'missing'), depsFor(null, 1))).toEqual([]);
  });
});

describe('resumed session under a new process id (#3377)', () => {
  const T0 = Date.parse('2026-12-25T12:54:00.000Z');
  const T_DETECT = Date.parse('2026-12-25T13:06:00.000Z');
  const RESUMED = 'resumed-1111-4000-8000-000000000001';
  const OBSERVER = 'observer-2222-4000-8000-000000000002';
  const reset = () => fs.rmSync(registry, { recursive: true, force: true });
  beforeEach(reset);
  afterEach(reset);

  test('record with dead pid and fresh heartbeat reads as a live peer across detect, heartbeat, supersededSessions and ownerGoneAt while running under another pid', () => {
    const gone = deadPid()!;
    const writerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => RESUMED, hostPid: () => gone, nowMs: () => T0 };
    expect(ensureHeartbeatForCampaign(campaign(wt1), writerDeps, { claim: 10 })).toBe(true);
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '4'], writerDeps).code).toBe(0);

    const aliveObserver: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => OBSERVER,
      hostPid: () => process.pid,
      nowMs: () => T_DETECT,
      sessionAlive: (s) => s === RESUMED,
    };
    // Another worktree sees the resumed session as a live peer and heartbeat does not delete its record.
    const detected = detectForCampaign(campaign(wt2), aliveObserver);
    expect(detected?.verdict).toBe('peers');
    expect(detected?.peers).toHaveLength(1);
    expect(detected?.peers[0]).toMatchObject({ session: RESUMED, turn: 4, claims: [10] });
    expect(run(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '0'], aliveObserver).code).toBe(0);
    expect(registryFiles().sort()).toEqual([`${OBSERVER}.json`, `${RESUMED}.json`].sort());

    // Another session in the same worktree does not supersede the live resumed session.
    const sameWt = detectForCampaign(campaign(wt1), aliveObserver);
    expect(sameWt?.verdict).toBe('peers');
    expect(sameWt?.peers.map((p) => p.session)).toContain(RESUMED);

    // ownerGoneForCampaign does not prove the resumed session gone during its lease.
    expect(ownerGoneForCampaign(campaign(wt1), aliveObserver)(T_DETECT)).toBe(false);

    // Once the resumed process exits (sessionAlive false), #3148 still drops it at once everywhere.
    const deadObserver: RegistryDeps = { ...aliveObserver, sessionAlive: () => false };
    expect(run(['release', '--campaign-dir', campaign(wt2)], deadObserver).code).toBe(0);
    expect(detectForCampaign(campaign(wt2), deadObserver)?.verdict).toBe('solo');
    expect(detectForCampaign(campaign(wt1), deadObserver)?.verdict).toBe('solo');
    expect(ownerGoneForCampaign(campaign(wt1), deadObserver)(T_DETECT)).toBe(true);
    expect(run(['heartbeat', '--campaign-dir', campaign(wt2), '--turn', '1'], deadObserver).code).toBe(0);
    expect(registryFiles()).toEqual([`${OBSERVER}.json`]);
  });

  test('refreshSessionPidForCampaign and refresh --hook update only host_pid on an existing record and leave non-campaign sessions untouched', () => {
    const gone = deadPid()!;
    const writerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => RESUMED, hostPid: () => gone, nowMs: () => T0 };
    expect(ensureHeartbeatForCampaign(campaign(wt1), writerDeps, { claim: 10 })).toBe(true);
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '7', '--host-session', 'host_keep'], writerDeps).code).toBe(0);
    const before = JSON.parse(fs.readFileSync(path.join(registry, `${RESUMED}.json`), 'utf-8')) as Record<string, unknown>;
    expect(before.host_pid).toBe(gone);

    // Non-existent session id is a no-op and never creates a record.
    const noRecordHook = run(
      ['refresh', '--hook', '--pid', String(process.pid)],
      { ...realDeps, hostSessionId: () => null, hostPid: () => null },
      JSON.stringify({ session_id: 'unknown-session-id', cwd: wt1 }),
    );
    expect(noRecordHook.code).toBe(0);
    expect(registryFiles()).toEqual([`${RESUMED}.json`]);

    // Resumed session hook payload refreshes host_pid (and process identity metadata on POSIX) in place, preserving all other fields.
    const hookRes = run(
      ['refresh', '--hook', '--pid', String(process.pid)],
      { ...realDeps, hostSessionId: () => null, hostPid: () => null },
      JSON.stringify({ session_id: RESUMED, cwd: wt1, source: 'resume' }),
    );
    expect(hookRes.code).toBe(0);
    const after = JSON.parse(fs.readFileSync(path.join(registry, `${RESUMED}.json`), 'utf-8')) as Record<string, unknown>;
    const { host_pid_started_at: _newStart, host_pid_cmd: _newCmd, ...afterBase } = after;
    expect(afterBase).toEqual({ ...before, host_pid: process.pid });

    // Re-running with the same pid is a no-op.
    expect(refreshSessionPidForCampaign(campaign(wt1), { ...realDeps, hostSessionId: () => RESUMED, hostPid: () => process.pid })).toBe(false);

    // Another host never overwrites this host's record.
    expect(refreshSessionPidForCampaign(campaign(wt1), { ...realDeps, hostname: () => 'other-host', hostSessionId: () => RESUMED, hostPid: () => process.ppid })).toBe(false);

    // With host_pid refreshed, detect in wt2 (and another live process in wt1) sees a live peer even with sessionAlive returning false.
    const observerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => OBSERVER, hostPid: () => process.ppid, nowMs: () => T_DETECT, sessionAlive: () => false };
    expect(detectForCampaign(campaign(wt2), observerDeps)?.verdict).toBe('peers');
    expect(detectForCampaign(campaign(wt1), observerDeps)?.verdict).toBe('peers');
    expect(ownerGoneForCampaign(campaign(wt1), observerDeps)(T_DETECT)).toBe(false);

    // CLI mode reports updates and validates flags.
    const cliUpd = run(['refresh', '--campaign-dir', campaign(wt1), '--session', RESUMED, '--pid', String(process.ppid)]);
    expect(cliUpd.code).toBe(0);
    expect(cliUpd.out).toContain(`pid updated to ${process.ppid}`);
    expect(run(['refresh', '--campaign-dir', campaign(wt1), '--pid', '0']).code).toBe(2);
    expect(run(['refresh', '--campaign-dir', campaign(wt1), '--session', '../bad']).code).toBe(2);
    expect(run(['refresh', '--hook', '--pid', '0'], realDeps, '').code).toBe(0);
  });

  test('refresh --hook with empty or malformed stdin never falls back to the campaign-dir token record', () => {
    const gone = deadPid()!;
    const tokenDeps: RegistryDeps = { ...realDeps, hostSessionId: () => null, hostPid: () => gone, nowMs: () => T0 };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], tokenDeps).code).toBe(0);
    const token = JSON.parse(fs.readFileSync(path.join(campaign(wt1), '.tmp', 'campaign-session.json'), 'utf-8')).session as string;
    const recordPath = path.join(registry, `${token}.json`);
    expect(JSON.parse(fs.readFileSync(recordPath, 'utf-8')).host_pid).toBe(gone);

    // Empty or malformed hook stdin with no host session id leaves the token-mode record untouched.
    expect(run(['refresh', '--hook', '--campaign-dir', campaign(wt1), '--pid', String(process.pid)], { ...realDeps, hostSessionId: () => null, hostPid: () => null }, '').code).toBe(0);
    expect(run(['refresh', '--hook', '--campaign-dir', campaign(wt1), '--pid', String(process.pid)], { ...realDeps, hostSessionId: () => null, hostPid: () => null }, '{not json').code).toBe(0);
    expect(JSON.parse(fs.readFileSync(recordPath, 'utf-8')).host_pid).toBe(gone);
  });

  test.skipIf(!supportsSymlinks())('refreshSessionPidForCampaign ignores symlinks in the registry dir', () => {
    fs.mkdirSync(registry, { recursive: true });
    const target = path.join(root, 'outside-target.json');
    fs.writeFileSync(
      target,
      JSON.stringify({
        version: 1,
        session: RESUMED,
        worktree: fs.realpathSync(wt1),
        host: realDeps.hostname(),
        host_session: null,
        host_pid: deadPid()!,
        role: 'solo',
        manager_session: null,
        turn: 1,
        started_at: new Date(T0).toISOString(),
        heartbeat_at: new Date(T0).toISOString(),
        claims: [],
      }),
    );
    const link = path.join(registry, `${RESUMED}.json`);
    fs.symlinkSync(target, link);
    try {
      expect(refreshSessionPidForCampaign(campaign(wt1), { ...realDeps, hostSessionId: () => RESUMED, hostPid: () => process.pid })).toBe(false);
      expect(JSON.parse(fs.readFileSync(target, 'utf-8')).host_pid).not.toBe(process.pid);
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(target, { force: true });
    }
  });

  // POSIX-only: spawns a live child carrying `--resume <session>` and verifies real `ps` detection end-to-end.
  test.skipIf(IS_WINDOWS)('CLI detect sees a dead-pid record as a live peer while a process with --resume <session> is running, then drops it once that process exits', async () => {
    const gone = deadPid()!;
    expect(cli(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '3'], RESUMED, gone).code).toBe(0);

    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '--', '--resume', RESUMED], { stdio: 'ignore' });
    try {
      const whileAlive = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)], OBSERVER, process.pid).stdout);
      expect(whileAlive.verdict).toBe('peers');
      expect(whileAlive.peers.map((p: { session: string }) => p.session)).toEqual([RESUMED]);
    } finally {
      child.kill('SIGKILL');
      await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    }

    const afterExit = JSON.parse(cli(['detect', '--campaign-dir', campaign(wt2)], OBSERVER, process.pid).stdout);
    expect(afterExit.verdict).toBe('solo');
    expect(afterExit.peers).toEqual([]);
  });
});

describe('flag validation regressions (#3686)', () => {
  const SESSION = 'flagreg-1111-4000-8000-000000000001';
  const reset = () => fs.rmSync(registry, { recursive: true, force: true });
  beforeEach(reset);
  afterEach(reset);

  test('valueless or empty --campaign-dir exits 2 across subcommands without falling back to .blackhole', async () => {
    const cases: string[][] = [
      ['release', '--campaign-dir'],
      ['release', '--campaign-dir', ''],
      ['release', '--campaign-dir', '   '],
      ['detect', '--campaign-dir'],
      ['detect', '--campaign-dir', ''],
      ['detect', '--campaign-dir', '   '],
      ['heartbeat', '--campaign-dir', '--turn', '1'],
      ['heartbeat', '--turn', '1', '--campaign-dir'],
      ['heartbeat', '--turn', '1', '--campaign-dir', ''],
      ['heartbeat', '--turn', '1', '--campaign-dir', '   '],
      ['refresh', '--campaign-dir'],
      ['refresh', '--campaign-dir', ''],
      ['refresh', '--campaign-dir', '   '],
    ];
    for (const argv of cases) {
      const r = run(argv);
      expect(r.code).toBe(2);
      expect(r.err).toContain('--campaign-dir');
      expect(r.err).toContain('Usage:');
    }
    expect(registryFiles()).toEqual([]);

    // runAsync with --issue must also reject valueless/empty --campaign-dir without probing the forge.
    let forgeCalled = false;
    const adapter = {
      claim: async () => {
        forgeCalled = true;
        return { verdict: 'CLEAR' };
      },
    } as unknown as ForgeAdapter;
    for (const argv of [
      ['detect', '--campaign-dir', '--issue', '7'],
      ['detect', '--campaign-dir', '', '--issue', '7'],
      ['detect', '--campaign-dir', '   ', '--issue', '7'],
    ]) {
      const r = await runAsync(argv, realDeps, { adapter });
      expect(r.code).toBe(2);
      expect(r.err).toContain('--campaign-dir');
    }
    expect(forgeCalled).toBe(false);
  });

  test('valueless --host-session and --turn on heartbeat exit 2 without writing a record', () => {
    for (const argv of [
      ['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1', '--host-session'],
      ['heartbeat', '--host-session', '--turn', '1', '--campaign-dir', campaign(wt1)],
      ['heartbeat', '--campaign-dir', campaign(wt1), '--turn'],
    ]) {
      const r = run(argv);
      expect(r.code).toBe(2);
      expect(r.err).toContain('Usage:');
    }
    expect(registryFiles()).toEqual([]);
  });

  test('refresh CLI rejects valueless --session and --pid with exit 2 instead of falling back to env/token', () => {
    const gone = deadPid()!;
    const writerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => SESSION, hostPid: () => gone };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], writerDeps).code).toBe(0);

    const liveDeps: RegistryDeps = { ...realDeps, hostSessionId: () => SESSION, hostPid: () => process.pid };
    const noSession = run(['refresh', '--campaign-dir', campaign(wt1), '--session'], liveDeps);
    expect(noSession.code).toBe(2);
    expect(noSession.err).toContain('--session');

    const noPid = run(['refresh', '--campaign-dir', campaign(wt1), '--pid'], liveDeps);
    expect(noPid.code).toBe(2);
    expect(noPid.err).toContain('--pid');

    const record = JSON.parse(fs.readFileSync(path.join(registry, `${SESSION}.json`), 'utf-8')) as { host_pid: number };
    expect(record.host_pid).toBe(gone);
  });

  test('refresh --hook rejects value-taking flags silently (exit 0) without falling back to env/hook defaults', () => {
    const gone = deadPid()!;
    const writerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => SESSION, hostPid: () => gone };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '3'], writerDeps).code).toBe(0);

    const liveDeps: RegistryDeps = { ...realDeps, hostSessionId: () => SESSION, hostPid: () => process.pid };
    const payload = JSON.stringify({ session_id: SESSION, cwd: wt1, source: 'resume' });
    const hookCases: string[][] = [
      ['refresh', '--hook', '--session', '--pid', String(process.pid)],
      ['refresh', '--hook', '--pid'],
      ['refresh', '--hook', '--campaign-dir', '--pid', String(process.pid)],
      ['refresh', '--hook', '--campaign-dir', '', '--pid', String(process.pid)],
      ['refresh', '--hook', '--campaign-dir', '   ', '--pid', String(process.pid)],
    ];
    for (const argv of hookCases) {
      const r = run(argv, liveDeps, payload);
      expect(r).toEqual({ code: 0 });
    }
    const record = JSON.parse(fs.readFileSync(path.join(registry, `${SESSION}.json`), 'utf-8')) as { host_pid: number };
    expect(record.host_pid).toBe(gone);
  });

  test('refresh --hook <value> is rejected via booleanFlag with exit 2 instead of falling into CLI mode', () => {
    const gone = deadPid()!;
    const writerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => SESSION, hostPid: () => gone };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '4'], writerDeps).code).toBe(0);

    const liveDeps: RegistryDeps = { ...realDeps, hostSessionId: () => SESSION, hostPid: () => process.pid };
    for (const val of ['true', 'false', '']) {
      const r = run(['refresh', '--hook', val, '--campaign-dir', campaign(wt1), '--session', SESSION, '--pid', String(process.pid)], liveDeps);
      expect(r.code).toBe(2);
      expect(r.err).toContain('--hook takes no value');
      expect(r.err).toContain('Usage:');
    }
    // Even with an invalid --pid, --hook true is not valid hook mode and must exit 2.
    expect(run(['refresh', '--hook', 'true', '--pid', '0'], liveDeps).code).toBe(2);

    const record = JSON.parse(fs.readFileSync(path.join(registry, `${SESSION}.json`), 'utf-8')) as { host_pid: number };
    expect(record.host_pid).toBe(gone);
  });
});

describe('lapsed heartbeat with verified live host process (#4079)', () => {
  const T0 = Date.parse('2026-12-29T10:40:00.000Z');
  const T_PAST = Date.parse('2026-12-29T17:00:00.000Z');
  const WAITING = 'waiting-1111-4000-8000-000000000001';
  const OBSERVER = 'observer-2222-4000-8000-000000000002';
  const reset = () => fs.rmSync(registry, { recursive: true, force: true });
  beforeEach(reset);
  afterEach(reset);

  test('detect does not report solo for a lapsed same-host record whose host process is verified, and names liveness as pid-verified', () => {
    const procStart = T0 - 5 * 60_000;
    const hostPid = 42424;
    const procInfo = (pid: number) =>
      pid === hostPid ? { pid, startedAtMs: procStart, args: '/usr/local/bin/claude' } : null;
    const writerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => WAITING,
      hostPid: () => hostPid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      processInfo: procInfo,
      nowMs: () => T0,
    };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '0'], writerDeps).code).toBe(0);

    const observerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => OBSERVER,
      hostPid: () => process.pid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      processInfo: procInfo,
      sessionAlive: () => false,
      nowMs: () => T_PAST,
    };
    const detected = detectForCampaign(campaign(wt2), observerDeps);
    expect(detected?.verdict).toBe('peers');
    expect(detected?.peers).toHaveLength(1);
    expect(detected?.peers[0]).toMatchObject({
      session: WAITING,
      turn: 0,
      liveness: 'pid-verified',
    });
  });

  test('a reused pid belonging to another process does not keep a lapsed record alive', () => {
    const origStart = T0 - 5 * 60_000;
    const hostPid = 42425;
    const writerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => WAITING,
      hostPid: () => hostPid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      processInfo: (pid) => (pid === hostPid ? { pid, startedAtMs: origStart, args: '/usr/local/bin/claude' } : null),
      nowMs: () => T0,
    };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], writerDeps).code).toBe(0);

    // Case A: pid reused by a different program (e.g. sleep).
    const diffProgramDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => OBSERVER,
      hostPid: () => process.pid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      processInfo: (pid) => (pid === hostPid ? { pid, startedAtMs: T0 + 10 * 60_000, args: '/bin/sleep 9999' } : null),
      sessionAlive: () => false,
      nowMs: () => T_PAST,
    };
    expect(detectForCampaign(campaign(wt2), diffProgramDeps)?.verdict).toBe('solo');

    // Case B: pid reused by a newer claude process started after the original died.
    const newerClaudeDeps: RegistryDeps = {
      ...diffProgramDeps,
      processInfo: (pid) => (pid === hostPid ? { pid, startedAtMs: T0 + 60 * 60_000, args: '/usr/local/bin/claude' } : null),
    };
    expect(detectForCampaign(campaign(wt2), newerClaudeDeps)?.verdict).toBe('solo');
  });

  test('a record with no host_pid or from another host keeps lease-only expiry behaviour', () => {
    const hostPid = 42426;
    const procStart = T0 - 5 * 60_000;
    const procInfo = (pid: number) => (pid === hostPid ? { pid, startedAtMs: procStart, args: '/usr/local/bin/claude' } : null);

    // No host_pid.
    const noPidWriter: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => WAITING,
      hostPid: () => null,
      nowMs: () => T0,
    };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], noPidWriter).code).toBe(0);
    const observerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => OBSERVER,
      hostPid: () => process.pid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      processInfo: procInfo,
      sessionAlive: () => false,
      nowMs: () => T_PAST,
    };
    expect(detectForCampaign(campaign(wt2), observerDeps)?.verdict).toBe('solo');

    // Another host with a matching pid number on this host.
    reset();
    const otherHostWriter: RegistryDeps = {
      ...realDeps,
      hostname: () => 'remote-host',
      hostSessionId: () => WAITING,
      hostPid: () => hostPid,
      pidAlive: (p) => p === hostPid,
      processInfo: procInfo,
      nowMs: () => T0,
    };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '2'], otherHostWriter).code).toBe(0);
    expect(detectForCampaign(campaign(wt2), observerDeps)?.verdict).toBe('solo');
  });

  test('legacy record without host_pid_started_at/host_pid_cmd verifies an older live claude process and rejects a newer or foreign one', () => {
    const hostPid = 42427;
    fs.mkdirSync(registry, { recursive: true });
    fs.writeFileSync(
      path.join(registry, `${WAITING}.json`),
      JSON.stringify({
        version: 1,
        session: WAITING,
        worktree: recordedWorktree(fs.realpathSync(wt1)),
        host: realDeps.hostname(),
        host_session: null,
        host_pid: hostPid,
        role: 'solo',
        manager_session: null,
        turn: 0,
        started_at: new Date(T0).toISOString(),
        heartbeat_at: new Date(T0).toISOString(),
        claims: [99],
      }),
    );
    const baseObserver: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => OBSERVER,
      hostPid: () => process.pid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      sessionAlive: () => false,
      nowMs: () => T_PAST,
    };
    const verified = detectForCampaign(campaign(wt2), {
      ...baseObserver,
      processInfo: (pid) => (pid === hostPid ? { pid, startedAtMs: T0 - 10 * 60_000, args: 'claude --model sonnet' } : null),
    });
    expect(verified?.verdict).toBe('peers');
    expect(verified?.peers[0]).toMatchObject({ session: WAITING, liveness: 'pid-verified', claims: [99] });

    // Reused by a newer claude started after heartbeat_at -> solo.
    expect(
      detectForCampaign(campaign(wt2), {
        ...baseObserver,
        processInfo: (pid) => (pid === hostPid ? { pid, startedAtMs: T0 + 10 * 60_000, args: 'claude' } : null),
      })?.verdict,
    ).toBe('solo');

    // Reused by a non-claude process even with an earlier start time -> solo.
    expect(
      detectForCampaign(campaign(wt2), {
        ...baseObserver,
        processInfo: (pid) => (pid === hostPid ? { pid, startedAtMs: T0 - 60 * 60_000, args: '/sbin/launchd' } : null),
      })?.verdict,
    ).toBe('solo');
  });

  // POSIX-only: spawns real live child processes (both plain and carrying --session-id in argv), records heartbeat, and verifies CLI detect past lease.
  test.skipIf(IS_WINDOWS)('CLI detect reports pid-verified for a real live host process past its lease and solo once it exits', async () => {
    for (const extraArgs of [[], ['--', '--session-id', WAITING]]) {
      reset();
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', ...extraArgs], { stdio: 'ignore' });
      const childPid = child.pid!;
      try {
        const writerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => WAITING, hostPid: () => childPid, nowMs: () => T0 };
        expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '3'], writerDeps).code).toBe(0);

        const observerDeps: RegistryDeps = { ...realDeps, hostSessionId: () => OBSERVER, hostPid: () => process.pid, nowMs: () => T_PAST };
        const detected = detectForCampaign(campaign(wt2), observerDeps);
        expect(detected?.verdict).toBe('peers');
        expect(detected?.peers[0]).toMatchObject({ session: WAITING, turn: 3, liveness: 'pid-verified' });
      } finally {
        child.kill('SIGKILL');
        await new Promise((resolve) => child.once('exit', resolve));
      }
      const afterExit = detectForCampaign(campaign(wt2), { ...realDeps, hostSessionId: () => OBSERVER, hostPid: () => process.pid, nowMs: () => T_PAST });
      expect(afterExit?.verdict).toBe('solo');
    }
  });

  const readRecord = (session: string) => JSON.parse(fs.readFileSync(path.join(registry, `${session}.json`), 'utf-8'));

  test('heartbeat does not take claims of a lapsed pid-verified peer on the same campaign dir', () => {
    const hostPid = 42428;
    const procInfo = (pid: number): LiveProcessInfo | null =>
      pid === hostPid ? { pid, startedAtMs: T0 - 5_000, args: '/usr/local/bin/claude' } : null;
    fs.writeFileSync(
      path.join(campaign(wt1), 'queue.json'),
      JSON.stringify({ issues: { '77': { status: 'in-flight', pr: null } } }),
    );
    const writerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => WAITING,
      hostPid: () => hostPid,
      pidAlive: (p) => p === hostPid,
      processInfo: procInfo,
      sessionAlive: () => false,
      nowMs: () => T0,
    };
    expect(ensureHeartbeatForCampaign(campaign(wt1), writerDeps, { claim: 77 })).toBe(true);
    expect(readRecord(WAITING).claims).toEqual([77]);

    const observerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => OBSERVER,
      hostPid: () => process.pid,
      pidAlive: (p) => p === hostPid || p === process.pid,
      processInfo: procInfo,
      sessionAlive: () => false,
      nowMs: () => T_PAST,
    };
    expect(ensureHeartbeatForCampaign(campaign(wt1), observerDeps, { claim: 77 })).toBe(true);
    expect(readRecord(OBSERVER).claims).toEqual([]);
  });

  test('refreshSessionPidForCampaign clears stale host_pid_started_at and host_pid_cmd when the new pid has no processInfo', () => {
    const oldPid = 42429;
    const newPid = 42430;
    const writerDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => WAITING,
      hostPid: () => oldPid,
      pidAlive: (p) => p === oldPid,
      processInfo: (pid) => (pid === oldPid ? { pid, startedAtMs: T0 - 5_000, args: '/usr/local/bin/claude' } : null),
      nowMs: () => T0,
    };
    expect(run(['heartbeat', '--campaign-dir', campaign(wt1), '--turn', '1'], writerDeps).code).toBe(0);
    expect(readRecord(WAITING)).toMatchObject({ host_pid: oldPid, host_pid_cmd: 'claude' });
    expect(readRecord(WAITING).host_pid_started_at).toBeDefined();

    const refreshDeps: RegistryDeps = {
      ...realDeps,
      hostSessionId: () => WAITING,
      hostPid: () => newPid,
      processInfo: () => null,
      nowMs: () => T0 + 10_000,
    };
    expect(refreshSessionPidForCampaign(campaign(wt1), refreshDeps)).toBe(true);
    const updated = readRecord(WAITING);
    expect(updated.host_pid).toBe(newPid);
    expect(updated.host_pid_started_at).toBeUndefined();
    expect(updated.host_pid_cmd).toBeUndefined();
  });

  test.skipIf(IS_WINDOWS)('a dead session forked via --resume <id> --fork-session is not kept alive by detect', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '--', '--resume', WAITING, '--fork-session'], { stdio: 'ignore' });
    try {
      const deadPid = 999998;
      fs.mkdirSync(registry, { recursive: true });
      fs.writeFileSync(
        path.join(registry, `${WAITING}.json`),
        JSON.stringify({
          version: 1,
          session: WAITING,
          worktree: recordedWorktree(fs.realpathSync(wt1)),
          host: realDeps.hostname(),
          host_session: null,
          host_pid: deadPid,
          role: 'solo',
          manager_session: null,
          turn: 1,
          started_at: new Date(T0).toISOString(),
          heartbeat_at: new Date(T0).toISOString(),
          claims: [77],
        }),
      );
      const observerDeps: RegistryDeps = {
        ...realDeps,
        hostSessionId: () => OBSERVER,
        hostPid: () => process.pid,
        pidAlive: (p) => p !== deadPid && realDeps.pidAlive(p),
        nowMs: () => T_PAST,
      };
      expect(detectForCampaign(campaign(wt2), observerDeps)?.verdict).toBe('solo');
    } finally {
      child.kill('SIGKILL');
      await new Promise((resolve) => child.once('exit', resolve));
    }
  });
});
