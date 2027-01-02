import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import { milestoneBudget } from './lib/initiative-design.ts';
import { makeTempDir } from './lib/fs.ts';
import { PR_SIZING_DEFAULTS } from './lib/pr-sizing.ts';
import { realDeps, runAsync } from './peer-campaigns.ts';

// Pins every public command's JSON output (documentation/reference/public-commands.md). Each pin is
// the union of several runs, so a nullable key lists both types. Every object at one path must carry
// the same keys in every run, and no array may be pinned without elements.

const NOW = '1767225600';
const USAGE = JSON.stringify({ five_hour: { used_percentage: 20, resets_at: 1767232800 }, seven_day: { used_percentage: 30, resets_at: 1767484800 } });

/** `path:type|type` lines over all samples, array elements sharing one `[]` path, and the paths whose objects differ in keys. */
const shapeOf = (samples: unknown[]) => {
  const types = new Map<string, Set<string>>();
  const keys = new Map<string, Set<string>>();
  const walk = (value: unknown, at: string): void => {
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (at) types.set(at, (types.get(at) ?? new Set()).add(type));
    if (Array.isArray(value)) value.forEach((v) => walk(v, `${at}[]`));
    else if (type === 'object') {
      const entries = Object.entries(value as object);
      keys.set(at, (keys.get(at) ?? new Set()).add(entries.map(([k]) => k).sort().join()));
      entries.forEach(([k, v]) => walk(v, at ? `${at}.${k}` : k));
    }
  };
  samples.forEach((sample) => walk(sample, ''));
  return {
    shape: [...types].map(([at, t]) => `${at}:${[...t].sort().join('|')}`).sort(),
    uneven: [...keys].filter(([, sets]) => sets.size > 1).map(([at, sets]) => `${at || '(root)'}: ${[...sets].join(' / ')}`),
    empty: [...types].filter(([at, t]) => t.has('array') && ![...types.keys()].some((p) => p.startsWith(`${at}[]`))).map(([at]) => at),
  };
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

const ready = { status: 'ready', ac_count: 2, size: 'xs' };
const QUEUE = {
  issues: {
    '1': { ...ready, epic_parent: 5, touch_paths: ['src/a.ts'] },
    '2': { ...ready, epic_parent: 5, touch_paths: ['src/a.ts'] },
    '3': { status: 'blocked' },
    '4': { ...ready, epic_parent: 6, depends_on: [1] },
    '5': { ...ready, pr: 9 },
    '6': { ...ready },
  },
};

beforeAll(() => {
  root = makeTempDir('public-commands');
  dir = path.join(root, '.blackhole');
  const git = (args: string[]) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf-8' });
  git(['init', '-q', '-b', 'main']);
  git(['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  // Two peers, so each nullable peer key is read both set and null.
  for (const [tree, flags, config] of [
    ['side', ['--host-session', 'host-a'], { usage_budget: { coordination: { role: 'peer', manager_session: 'manager-a' } } }],
    ['other', [], {}],
  ] as const) {
    git(['worktree', 'add', '-q', '-b', tree, path.join(root, tree)]);
    const campaign = path.join(root, tree, '.blackhole');
    writeJson(path.join(campaign, 'queue.json'), { issues: { '10': { status: 'in-flight', pr: null } } });
    writeJson(path.join(campaign, 'config.json'), config);
    cli('peer-campaigns.ts', ['heartbeat', '--turn', '1', '--campaign-dir', campaign, ...flags]);
  }
  fs.writeFileSync(path.join(root, '.git', 'blackhole', 'campaigns', 'broken.json'), '{');
  writeJson(path.join(dir, 'queue.json'), QUEUE);
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const PINS: Record<string, { schema_version: number; shape: string[] }> = {
  'pace-floor': {
    schema_version: 1,
    shape: [
      'elapsed_h:null|number',
      'five_hour_gap_pct:null|number',
      'five_hour_line_pct:null|number',
      'five_hour_pct:null|number',
      'five_hour_target_pct:null|number',
      'floor_pct:null|number',
      'plan:string',
      'reason:null|string',
      'resets_at:null|number',
      'schema_version:number',
      'shortfall_pct:null|number',
      'source:string',
      'status:string',
      'target_pct:null|number',
      'used_pct:null|number',
    ],
  },
  'usage-budget': {
    schema_version: 1,
    shape: [
      'five_hour_pct:null|number',
      'hours_to_reset:null|number',
      'reasons:array',
      'reasons[]:string',
      'schema_version:number',
      'verdict:string',
      'wake_at:null|number',
      'weekly_fit:null|number',
      'weekly_pct:null|number',
      'workers:number',
    ],
  },
  'usage-budget --floor with ci and slots': {
    schema_version: 1,
    shape: [
      'ci.busy_runners:number',
      'ci.idle_runners:number',
      'ci.queue_allowance:number',
      'ci.queued_jobs:number',
      'ci:null|object',
      'fit:number',
      'five_hour_pct:null|number',
      'floor_pct:number',
      'free_slots:null|number',
      'hours_to_reset:null|number',
      'reasons:array',
      'reasons[]:string',
      'schema_version:number',
      'verdict:string',
      'wake_at:null|number',
      'weekly_fit:null',
      'weekly_pct:number',
      'workers:number',
    ],
  },
  'usage-budget --floor': {
    schema_version: 1,
    shape: [
      'five_hour_pct:null|number',
      'floor_pct:number',
      'hours_to_reset:null|number',
      'reasons:array',
      'reasons[]:string',
      'schema_version:number',
      'verdict:string',
      'wake_at:null|number',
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
      'peers[].host_session:null|string',
      'peers[].liveness:string',
      'peers[].manager_session:null|string',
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
      'unreadable_files[]:string',
      'verdict:string',
    ],
  },
  'peer-campaigns detect --issue': {
    schema_version: 1,
    shape: [
      'forge_checked:array',
      'forge_checked[]:number',
      'forge_failed:array',
      'forge_failed[]:number',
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
      'peers[].host_session:null|string',
      'peers[].liveness:string',
      'peers[].manager_session:null|string',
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
      'unreadable_files[]:string',
      'verdict:string',
    ],
  },
  'initiative-design': {
    schema_version: 1,
    shape: [
      'candidates:array',
      'candidates[]:number',
      'cycles:array',
      'cycles[]:string',
      'excluded:array',
      'excluded[].issue:number',
      'excluded[].reason:string',
      'excluded[]:object',
      'milestones:array',
      'milestones[].budget.findings:array',
      'milestones[].budget.findings[]:string',
      'milestones[].budget.ok:boolean',
      'milestones[].budget:object',
      'milestones[].depends_on:array',
      'milestones[].depends_on[]:string',
      'milestones[].effort:number',
      'milestones[].id:string',
      'milestones[].issues:array',
      'milestones[].issues[]:number',
      'milestones[].pr:null',
      'milestones[].priority:number',
      'milestones[].status:string',
      'milestones[].topic:null|string',
      'milestones[].touch_paths:array',
      'milestones[].touch_paths[]:string',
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
  'initiative-design --extend': {
    schema_version: 1,
    shape: [
      'candidates:array',
      'candidates[]:number',
      'cycles:array',
      'cycles[]:string',
      'excluded:array',
      'excluded[].issue:number',
      'excluded[].reason:string',
      'excluded[]:object',
      'extended:array',
      'extended[].added:array',
      'extended[].added[]:number',
      'extended[].budget.findings:array',
      'extended[].budget.findings[]:string',
      'extended[].budget.ok:boolean',
      'extended[].budget:object',
      'extended[].depends_on:array',
      'extended[].depends_on[]:string',
      'extended[].id:string',
      'extended[].issues:array',
      'extended[].issues[]:number',
      'extended[].touch_paths:array',
      'extended[].touch_paths[]:string',
      'extended[]:object',
      'milestones:array',
      'milestones[].budget.findings:array',
      'milestones[].budget.findings[]:string',
      'milestones[].budget.ok:boolean',
      'milestones[].budget:object',
      'milestones[].depends_on:array',
      'milestones[].depends_on[]:string',
      'milestones[].effort:number',
      'milestones[].id:string',
      'milestones[].issues:array',
      'milestones[].issues[]:number',
      'milestones[].pr:null',
      'milestones[].priority:number',
      'milestones[].status:string',
      'milestones[].topic:null|string',
      'milestones[].touch_paths:array',
      'milestones[].touch_paths[]:string',
      'milestones[].unscored:array',
      'milestones[].unscored[]:number',
      'milestones[]:object',
      'schema_version:number',
    ],
  },
  'initiative-design --extend --apply': {
    schema_version: 1,
    shape: [
      'applied:boolean',
      'created:array',
      'created[]:string',
      'extended:array',
      'extended[].added:array',
      'extended[].added[]:number',
      'extended[].id:string',
      'extended[]:object',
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

const pinned = (name: string, ...samples: { schema_version?: unknown }[]) => {
  const { shape, uneven, empty } = shapeOf(samples);
  expect(empty, `${name}: populate the fixtures, an empty array pins no element shape`).toEqual([]);
  expect(uneven, `${name}: a key is printed only in some runs`).toEqual([]);
  const changed = `${name}: the output shape changed. An added key keeps the version: update the pin. A removed, renamed or retyped key raises the command's schema_version and keeps its old form for one minor release.`;
  expect({ schema_version: samples[0]!.schema_version as number, shape }, changed).toEqual(PINS[name]!);
};

describe('public command outputs', () => {
  const at = ['--host', 'claude', '--config', 'none.json', '--now', NOW];
  const week = (used: number, hours: number) => JSON.stringify({ seven_day: { used_percentage: used, resets_at: Number(NOW) + hours * 3600 } });

  test('pace-floor', () => {
    const read = (file: string, limits: string) => {
      writeJson(path.join(root, file), { read_at: Number(NOW), rate_limits: JSON.parse(limits) });
      return json('pace-floor.ts', ['--usage', file, ...at]);
    };
    const fiveOnly = JSON.stringify({ five_hour: { used_percentage: 20, resets_at: 1767232800 } });
    const out = [read('usage.json', USAGE), read('five.json', fiveOnly), json('pace-floor.ts', ['--cache', 'none.json', ...at])];
    expect(out.map((o) => o.status)).toEqual(['ok', 'no-weekly', 'unreadable']);
    pinned('pace-floor', ...out);
  });

  test('usage-budget', () => {
    writeJson(path.join(root, 'paced.json'), { usage_budget: { enabled: true, weekly: { target_at_reset: 100 } } });
    const paced = (usage: string) => json('usage-budget.ts', ['--parallel-max', '2', '--usage', usage, '--host', 'claude', '--config', 'paced.json', '--now', NOW]);
    const hot = JSON.stringify({ five_hour: { used_percentage: 90, resets_at: 1767232800 } });
    const gated = [paced(week(10, 24)), paced(hot), paced(week(99.95, 1))];
    expect(gated.map((o) => o.verdict)).toEqual(['GO', 'STOP-WORKERS', 'PACE-WAIT']);
    pinned(
      'usage-budget',
      json('usage-budget.ts', ['--parallel-max', '2', '--cache', 'none.json', ...at]),
      json('usage-budget.ts', ['--parallel-max', '2', '--usage', USAGE, ...at]),
      ...gated,
    );

    const floor = (usage: string, ...more: string[]) => json('usage-budget.ts', ['--floor', '50', '--usage', usage, ...more, ...at]);
    const ci = ['--ci-capacity', '{"idle_runners":1,"queued_jobs":0,"busy_runners":1,"queue_allowance":1}'];
    const slots = ['--slot-cap', '2', '--slots-dir', path.join(root, 'slots')];
    const capped = [floor(USAGE, ...ci, ...slots), floor(USAGE, ...ci), floor(USAGE, ...slots), floor(week(60, 72), ...ci, ...slots)];
    expect(capped.at(-1)!.verdict).toBe('PACE-WAIT');
    pinned('usage-budget --floor with ci and slots', ...capped);
    pinned('usage-budget --floor', floor(USAGE), floor(week(60, 72)));
  });

  test('peer-campaigns detect', async () => {
    const adapter = {
      claim: async (issue: number) => {
        if (issue === 8) throw new Error('forge down');
        return { verdict: 'HELD', held_by: 'open-pr' };
      },
    } as unknown as ForgeAdapter;
    const deps = { ...realDeps, hostSessionId: () => null, hostPid: () => null };
    pinned('peer-campaigns detect', json('peer-campaigns.ts', ['detect', '--campaign-dir', dir]));
    const forge = await runAsync(['detect', '--campaign-dir', dir, '--issues', '7,8'], deps, { adapter, git: () => null });
    pinned('peer-campaigns detect --issue', JSON.parse(forge.out as string));
  });

  test('initiative-design', () => {
    const cyclic = path.join(root, 'cyclic');
    writeJson(path.join(cyclic, 'queue.json'), { issues: { '1': { ...ready, depends_on: [2] }, '2': { ...ready, depends_on: [1] } } });
    const proposal = json('initiative-design.ts', ['--campaign-dir', dir]);
    // The design packs within the budgets, so only the budget check itself can produce a finding.
    const large = { '1': { ...ready, size: 'xl' }, '2': { ...ready, size: 'xl' } };
    const overBudget = { ...proposal, milestones: [{ ...proposal.milestones[0], budget: milestoneBudget([1, 2], large, PR_SIZING_DEFAULTS) }] };
    pinned('initiative-design', proposal, json('initiative-design.ts', ['--campaign-dir', cyclic]), overBudget);

    const apply = () => json('initiative-design.ts', ['--campaign-dir', dir, '--apply', '--activate', '--initiative', 'a']);
    const applied = [apply(), apply()];
    expect(applied.map((o) => o.applied)).toEqual([true, false]);
    pinned('initiative-design --apply', ...applied);

    const queue = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf-8'));
    queue.initiatives.a = { ...queue.initiatives.a, status: 'paused', pause_reason: 'owner' };
    writeJson(path.join(dir, 'queue.json'), queue);
    pinned('initiative-design --resume', json('initiative-design.ts', ['--campaign-dir', dir, '--resume', '--initiative', 'a']));
  });

  test('initiative-design --extend', () => {
    const at = (path: string, over: object = {}) => ({ ...ready, touch_paths: [path], ...over });
    const pending = (id: string, issues: number[]) => ({ id, issues, status: 'pending' });
    const extend = (name: string, issues: object, ...more: string[]) => {
      const campaign = path.join(root, name);
      if (!fs.existsSync(campaign)) writeJson(path.join(campaign, 'queue.json'), { issues, initiatives: { a: { topic: 'T', status: 'active', milestones: [pending('M1', [1]), pending('M2', [2])] } } });
      return json('initiative-design.ts', ['--campaign-dir', campaign, '--initiative', 'a', '--extend', ...more]);
    };
    const gaining = { '1': at('a/x.ts'), '2': at('b/y.ts'), '3': at('a/x.ts', { depends_on: [2] }), '4': at('c/z.ts', { depends_on: [1] }), '5': { ...ready, pr: 9 }, '6': at('e/v.ts', { epic_parent: 3 }) };
    const proposal = extend('gaining', gaining);
    const cyclic = extend('looping', { '1': at('a/x.ts'), '2': at('b/y.ts'), '3': at('c/z.ts', { depends_on: [4] }), '4': at('d/w.ts', { depends_on: [3] }) });
    const large = { '1': { ...ready, size: 'xl' }, '2': { ...ready, size: 'xl' } };
    const budget = milestoneBudget([1, 2], large, PR_SIZING_DEFAULTS);
    const overBudget = { ...proposal, milestones: [{ ...proposal.milestones[0], budget }], extended: [{ ...proposal.extended[0], budget }] };
    pinned('initiative-design --extend', proposal, { ...cyclic, extended: [] }, overBudget);

    const applied = [extend('gaining', gaining, '--apply', '--activate'), extend('gaining', gaining, '--apply', '--activate')];
    expect(applied.map((o) => o.applied)).toEqual([true, false]);
    pinned('initiative-design --extend --apply', ...applied);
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
