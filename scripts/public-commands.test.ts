import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { makeTempDir } from './lib/fs.ts';
import { realDeps, runAsync } from './peer-campaigns.ts';

// Pins every public command's JSON output (documentation/reference/public-commands.md). A change to
// a pinned shape is a change of contract: raise the command's schema_version per that document, then
// update the pin.

const NOW = '1767225600';
const USAGE = JSON.stringify({ five_hour: { used_percentage: 20, resets_at: 1767232800 }, seven_day: { used_percentage: 30, resets_at: 1767484800 } });

/** Sorted `path:type` lines of a JSON value; array elements share one `[]` path. */
const shapeOf = (value: unknown, at = ''): string[] => {
  if (Array.isArray(value)) return [...new Set([`${at}:array`, ...value.flatMap((v) => shapeOf(v, `${at}[]`))])].sort();
  if (typeof value === 'object' && value !== null) {
    return [...new Set([...(at ? [`${at}:object`] : []), ...Object.entries(value).flatMap(([k, v]) => shapeOf(v, at ? `${at}.${k}` : k))])].sort();
  }
  return [`${at}:${value === null ? 'null' : typeof value}`];
};

let root: string;
let dir: string;

const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

/** The environment without the outer session's id and pid, so this process is never a peer of itself. */
const env = () => {
  const out: Record<string, string | undefined> = { ...process.env };
  delete out.CLAUDE_CODE_SESSION_ID;
  delete out.CLAUDE_PID;
  return out;
};

const cli = (script: string, args: string[]) => {
  const r = spawnSync('bun', ['run', path.join(import.meta.dirname, script), ...args], { cwd: root, encoding: 'utf-8', env: env() });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const json = (script: string, args: string[]) => JSON.parse(cli(script, args).stdout);

beforeAll(() => {
  root = makeTempDir('public-commands');
  dir = path.join(root, '.blackhole');
  const git = (args: string[]) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf-8' });
  git(['init', '-q', '-b', 'main']);
  git(['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  git(['worktree', 'add', '-q', '-b', 'side', path.join(root, 'side')]);
  writeJson(path.join(root, 'side', '.blackhole', 'queue.json'), { issues: { '10': { status: 'in-flight', pr: null } } });
  cli('peer-campaigns.ts', ['heartbeat', '--turn', '1', '--campaign-dir', path.join(root, 'side', '.blackhole')]);
  const ready = { status: 'ready', ac_count: 2, size: 'xs', epic_parent: 5 };
  writeJson(path.join(dir, 'queue.json'), { issues: { '1': ready, '2': ready, '3': { status: 'blocked' } } });
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const PINS: Record<string, { schema_version: number; shape: string[] }> = {
  'pace-floor': {
    schema_version: 1,
    shape: [
      'elapsed_h:number',
      'five_hour_gap_pct:number',
      'five_hour_line_pct:number',
      'five_hour_pct:number',
      'five_hour_target_pct:number',
      'floor_pct:number',
      'plan:string',
      'reason:null',
      'resets_at:number',
      'schema_version:number',
      'shortfall_pct:number',
      'source:string',
      'status:string',
      'target_pct:number',
      'used_pct:number',
    ],
  },
  'usage-budget': {
    schema_version: 1,
    shape: [
      'five_hour_pct:null',
      'hours_to_reset:null',
      'reasons:array',
      'reasons[]:string',
      'schema_version:number',
      'verdict:string',
      'wake_at:null',
      'weekly_fit:null',
      'weekly_pct:null',
      'workers:number',
    ],
  },
  'usage-budget --floor': {
    schema_version: 1,
    shape: [
      'ci.idle_runners:number',
      'ci.queued_jobs:number',
      'ci:object',
      'fit:number',
      'five_hour_pct:number',
      'floor_pct:number',
      'free_slots:number',
      'hours_to_reset:number',
      'reasons:array',
      'reasons[]:string',
      'schema_version:number',
      'verdict:string',
      'wake_at:null',
      'weekly_fit:null',
      'weekly_pct:number',
      'workers:number',
    ],
  },
  'peer-campaigns detect': {
    schema_version: 1,
    shape: [
      'peers:array',
      'peers[].campaign_dir:string',
      'peers[].claims:array',
      'peers[].claims[]:number',
      'peers[].coordinated:boolean',
      'peers[].heartbeat_age_minutes:number',
      'peers[].heartbeat_at:string',
      'peers[].host:string',
      'peers[].host_session:null',
      'peers[].manager_session:null',
      'peers[].names_me:boolean',
      'peers[].role:string',
      'peers[].session:string',
      'peers[].turn:number',
      'peers[].worktree:string',
      'peers[]:object',
      'reach:string',
      'schema_version:number',
      'unreadable:number',
      'unreadable_files:array',
      'verdict:string',
    ],
  },
  'peer-campaigns detect --issue': {
    schema_version: 1,
    shape: [
      'forge_checked:array',
      'forge_checked[]:number',
      'forge_failed:array',
      'forge_peers:array',
      'forge_peers[].held_by:string',
      'forge_peers[].issue:number',
      'forge_peers[]:object',
      'peers:array',
      'peers[].campaign_dir:string',
      'peers[].claims:array',
      'peers[].claims[]:number',
      'peers[].coordinated:boolean',
      'peers[].heartbeat_age_minutes:number',
      'peers[].heartbeat_at:string',
      'peers[].host:string',
      'peers[].host_session:null',
      'peers[].manager_session:null',
      'peers[].names_me:boolean',
      'peers[].role:string',
      'peers[].session:string',
      'peers[].turn:number',
      'peers[].worktree:string',
      'peers[]:object',
      'reach:string',
      'schema_version:number',
      'unreadable:number',
      'unreadable_files:array',
      'verdict:string',
    ],
  },
  'initiative-design': {
    schema_version: 1,
    shape: [
      'candidates:array',
      'candidates[]:number',
      'cycles:array',
      'excluded:array',
      'milestones:array',
      'milestones[].budget.findings:array',
      'milestones[].budget.ok:boolean',
      'milestones[].budget:object',
      'milestones[].depends_on:array',
      'milestones[].effort:number',
      'milestones[].id:string',
      'milestones[].issues:array',
      'milestones[].issues[]:number',
      'milestones[].pr:null',
      'milestones[].priority:number',
      'milestones[].status:string',
      'milestones[].topic:string',
      'milestones[].touch_paths:array',
      'milestones[].unscored:array',
      'milestones[].unscored[]:number',
      'milestones[]:object',
      'schema_version:number',
    ],
  },
  'initiative-design --apply': {
    schema_version: 1,
    shape: [
      'applied:boolean',
      'initiative:string',
      'milestones:array',
      'milestones[]:string',
      'schema_version:number',
    ],
  },
  'initiative-design --resume': {
    schema_version: 1,
    shape: [
      'initiative:string',
      'resumed:boolean',
      'schema_version:number',
      'was:string',
    ],
  },
  'scale': {
    schema_version: 1,
    shape: [
      'capacity:number',
      'direction:string',
      'from:number',
      'limited_by:string',
      'live:number',
      'reason:string',
      'schema_version:number',
      'slots:number',
      'target:number',
      'terms:array',
      'terms[].limit:number',
      'terms[].reading:string',
      'terms[].term:string',
      'terms[]:object',
    ],
  },
};

const pinned = (name: string, output: { schema_version?: unknown }) => {
  expect({ schema_version: output.schema_version as number, shape: shapeOf(output) }).toEqual(PINS[name]!);
};

describe('public command outputs', () => {
  const at = ['--host', 'claude', '--config', 'none.json', '--now', NOW];

  test('pace-floor', () => {
    writeJson(path.join(root, 'usage.json'), { read_at: Number(NOW), rate_limits: JSON.parse(USAGE) });
    const out = json('pace-floor.ts', ['--usage', 'usage.json', ...at]);
    expect(out.status).toBe('ok');
    pinned('pace-floor', out);
  });

  test('usage-budget', () => {
    pinned('usage-budget', json('usage-budget.ts', ['--parallel-max', '2', '--usage', USAGE, ...at]));
    pinned('usage-budget --floor', json('usage-budget.ts', ['--floor', '50', '--usage', USAGE, '--ci-capacity', '{"idle_runners":1,"queued_jobs":0}', '--slot-cap', '2', '--slots-dir', path.join(root, 'slots'), ...at]));
  });

  test('peer-campaigns detect', async () => {
    const adapter = { claim: async () => ({ verdict: 'HELD', held_by: 'open-pr' }) } as unknown as ForgeAdapter;
    const deps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    pinned('peer-campaigns detect', json('peer-campaigns.ts', ['detect', '--campaign-dir', dir]));
    const forge = await runAsync(['detect', '--campaign-dir', dir, '--issue', '7'], deps, { adapter, git: () => null });
    pinned('peer-campaigns detect --issue', JSON.parse(forge.out as string));
  });

  test('initiative-design', () => {
    pinned('initiative-design', json('initiative-design.ts', ['--campaign-dir', dir]));
    pinned('initiative-design --apply', json('initiative-design.ts', ['--campaign-dir', dir, '--apply', '--activate', '--initiative', 'a']));
    const queue = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8'));
    queue.initiatives.a = { ...queue.initiatives.a, status: 'paused', pause_reason: 'owner' };
    writeJson(path.join(dir, 'queue.json'), queue);
    pinned('initiative-design --resume', json('initiative-design.ts', ['--campaign-dir', dir, '--resume', '--initiative', 'a']));
  });

  test('scale', () => {
    pinned('scale', json('scale.ts', ['--input', '{"live":0,"ready":2,"parallel_max":2}']));
  });
});

describe('an unsupported --host', () => {
  test.each([
    ['pace-floor.ts', []],
    ['usage-budget.ts', ['--parallel-max', '1']],
  ])('%s exits 3 with nothing on stdout', (script, args) => {
    const r = cli(script, [...args, '--host', 'nope']);
    expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 3, stdout: '' });
    expect(r.stderr).toContain('--host must be');
  });
});
