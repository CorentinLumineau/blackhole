import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runRecord } from '../../campaign-record.ts';
import { NOT_PROBED } from './budget.ts';
import { decisionsRow } from './launch-summary.ts';
import { HOLD_FILE, LEGACY_SLEEP_HOLD_FILE, type HoldDeps } from './keep-awake.ts';
import { buildDecideReport, CI_CHECK_IN_MINUTES, DECIDE_BASELINE_FILE, legacySleepBaseline, parseDecideBaseline, planWakeUps, publishDecideState, systemPublishDeps, type PublishDeps } from './decide-round.ts';
import type { PushResult } from '../state-branch.ts';
import type { BudgetPanel, QueueIssue } from './types.ts';

// The decide round's report against the last-decide baseline, the keep-awake reconcile, re-armed
// wake-ups as data, and how a retired sleep_mode block is ignored with a warning.

const dirs: string[] = [];
function campaign(config: Record<string, unknown>, queue?: Record<string, QueueIssue>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-decide-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  if (queue) fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: queue }));
  return dir;
}
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const readConfig = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));

const NOW = new Date('2026-11-17T02:00:00.000Z');
const NOW_ISO = NOW.toISOString();
const NOW_S = NOW.getTime() / 1000;

/**
 * A campaign whose usage reading is fixed: a Claude host recorded in run-context.json and a
 * rate-limit cache dated NOW (5-hour 92% resetting 04:00, weekly 61% resetting 20 Nov 09:00).
 */
function probedCampaign(config: Record<string, unknown>, queue?: Record<string, QueueIssue>, schedule = 'turn'): string {
  const dir = campaign({}, queue);
  const cache = path.join(dir, 'rate-limits.json');
  fs.writeFileSync(cache, JSON.stringify({ rate_limits: {
    five_hour: { used_percentage: 92, resets_at: NOW_S + 2 * 3600 },
    seven_day: { used_percentage: 61, resets_at: Date.parse('2026-11-20T09:00:00.000Z') / 1000 },
  } }));
  fs.utimesSync(cache, NOW, NOW);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ...config, resource_policy: { pace: { cache_path: cache } } }));
  fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ context: { host: { value: 'claude' } }, route: { schedule, state_store: 'local' } }));
  return dir;
}

/** A macOS host with caffeinate whose process calls are recorded, never made. */
function fakeMac() {
  const running = new Set<number>();
  const calls: string[] = [];
  const deps: HoldDeps = {
    platform: 'darwin',
    onPath: (bin) => bin === 'caffeinate',
    spawnDetached: (command) => {
      calls.push(`spawn ${command.join(' ')}`);
      running.add(700);
      return 700;
    },
    identify: (pid) => (running.has(pid) ? { state: 'running', identity: `lstart caffeinate -i #${pid}` } : { state: 'gone' }),
    kill: (pid) => {
      calls.push(`kill ${pid}`);
      running.delete(pid);
    },
    wait: () => {},
  };
  return { deps, calls };
}
const panel = (over: Partial<BudgetPanel>): BudgetPanel => ({ ...NOT_PROBED, ...over });
const PROBED = panel({
  probed: true, reason: null, age_seconds: 0, verdict: 'NO-SPAWN', verdict_reasons: [], workers_allowed: 0,
  five_hour_pct: 92, five_hour_resets_at: '2026-11-17T04:00:00.000Z', weekly_pct: 61, resets_at: '2026-11-20T09:00:00.000Z',
});
const QUEUE: Record<string, QueueIssue> = {
  '1': { status: 'merged', pr: 11 },
  '2': { status: 'merged', pr: 12 },
  '3': { status: 'in-flight', phase: 'review', pr: 13 },
  '4': { status: 'in-flight', phase: 'review', pr: 14, stacked_on: 3, stacked_on_pr: 13 },
  '5': { status: 'ready' },
};

const baselineOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, DECIDE_BASELINE_FILE), 'utf-8'));

describe('parseDecideBaseline / legacySleepBaseline', () => {
  test('keeps only a parseable at and a well-formed baseline', () => {
    const good = { at: NOW_ISO, done: [1, 2], weekly_pct: 40 };
    expect(parseDecideBaseline(good)).toEqual(good);
    expect(parseDecideBaseline({ ...good, at: 'yesterday' })).toBeNull();
    expect(parseDecideBaseline({ ...good, done: [1.5] })).toBeNull();
    expect(parseDecideBaseline({ ...good, weekly_pct: '40' })).toBeNull();
    expect(parseDecideBaseline({ at: NOW_ISO, done: null, weekly_pct: null })).toEqual({ at: NOW_ISO, done: null, weekly_pct: null });
    expect(parseDecideBaseline(null)).toBeNull();
  });

  test('a retired sleep baseline is read once as the first decide baseline', () => {
    expect(legacySleepBaseline({ sleep_mode: { enabled: true, since: NOW_ISO, baseline: { done: [1], weekly_pct: 40 } } })).toEqual({
      at: NOW_ISO, done: [1], weekly_pct: 40,
    });
    expect(legacySleepBaseline({ sleep_mode: { enabled: false } })).toBeNull();
    expect(legacySleepBaseline({})).toBeNull();
  });

  test('a retired sleep baseline without weekly_pct still counts its done issues', () => {
    expect(legacySleepBaseline({ sleep_mode: { enabled: true, since: '2026-11-18T16:15:56Z', baseline: { done: [942, 971] } } })).toEqual({
      at: '2026-11-18T16:15:56Z', done: [942, 971], weekly_pct: null,
    });
  });
});

describe('campaign-record decide', () => {
  test('a first round reports nothing measured, then records the baseline the next round reads', () => {
    const dir = probedCampaign({ merge_mode: 'leave-open' }, QUEUE);
    const first = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(first.report).toContain('- Last round: none recorded.');
    expect(first.report).toContain('- Issues finished: not measured — no earlier decide round.');
    expect(baselineOf(dir)).toEqual({ at: NOW_ISO, done: [1, 2], weekly_pct: 61 });
  });

  test('a later round reports the issues finished and the weekly points used since the last one', () => {
    const dir = probedCampaign({ merge_mode: 'leave-open' }, QUEUE);
    fs.writeFileSync(path.join(dir, DECIDE_BASELINE_FILE), JSON.stringify({ at: '2026-11-16T20:00:00.000Z', done: [1], weekly_pct: 40 }));
    const out = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(out.report).toContain('- Last round: Mon 16 Nov 20:00 UTC.');
    expect(out.report).toContain('- Issues finished: 1 issue finished — #2.');
    expect(out.report).toContain('- Weekly points used: weekly 61% (+21 points since the last round), 5-hour 92%.');
  });

  // The weekly window of `probedCampaign` opened on 13 Nov at 09:00.
  test.each([
    ['usage below the last round\'s', '2026-11-16T20:00:00.000Z', 80],
    ['a last round before the window opened, with more used since', '2026-11-13T08:00:00.000Z', 10],
  ])('a weekly reset is reported as one, not as a difference: %s', (_name, at, weekly_pct) => {
    const dir = probedCampaign({ merge_mode: 'leave-open' }, QUEUE);
    fs.writeFileSync(path.join(dir, DECIDE_BASELINE_FILE), JSON.stringify({ at, done: [1], weekly_pct }));
    const out = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(out.report).toContain('- Weekly points used: weekly 61% (the weekly window was reset since the last round), 5-hour 92%.');
  });

  test.each([
    ['does not parse', '{not json'],
    ['is not a baseline', '{"at":"soon"}'],
  ])('a baseline that %s is reported and replaced', (_label, content) => {
    const dir = probedCampaign({ merge_mode: 'leave-open' }, QUEUE);
    fs.writeFileSync(path.join(dir, DECIDE_BASELINE_FILE), content);
    const out = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(out.warning).toContain(`${DECIDE_BASELINE_FILE} was not used, so this report compares with nothing`);
    expect(out.report).toContain('- Last round: none recorded.');
    expect(baselineOf(dir)).toEqual({ at: NOW_ISO, done: [1, 2], weekly_pct: 61 });
  });

  test('a second decide straight after the first reports none finished since it', () => {
    const dir = probedCampaign({ merge_mode: 'leave-open' }, QUEUE);
    runRecord(['decide', '--campaign-dir', dir], NOW);
    const again = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(again.report).toContain('- Last round: Tue 17 Nov 02:00 UTC.');
    expect(again.report).toContain('- Issues finished: none.');
    expect(again.report).toContain('(+0 points since the last round)');
  });

  test('never touches config.json; a campaign away at the upgrade gets its away report from the retired baseline', () => {
    const dir = campaign({ sleep_mode: { enabled: true, since: NOW_ISO, baseline: { done: [1], weekly_pct: null } } }, QUEUE);
    const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
    const out = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(before);
    expect(out.report).toContain('- Issues finished: 1 issue finished — #2.');
    expect(out.warning).toBe('config.json sleep_mode is retired and ignored (ADR-059 amendment): remove it; an unattended start passes --unattended');
    expect(Object.keys(out)).toEqual(['report', 'warning', 'total', 'blocked_items', 'cards']);
  });

  test('a retired sleep baseline with only done reports the issues finished since it', () => {
    const dir = campaign({ sleep_mode: { enabled: true, since: '2026-11-16T20:00:00Z', baseline: { done: [1] } } }, QUEUE);
    const out = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(out.report).toContain('- Last round: Mon 16 Nov 20:00 UTC.');
    expect(out.report).toContain('- Issues finished: 1 issue finished — #2.');
  });

  test('a malformed baseline file is not measured, never a crash, and is replaced', () => {
    const dir = campaign({}, QUEUE);
    fs.writeFileSync(path.join(dir, DECIDE_BASELINE_FILE), '{not json');
    const out = JSON.parse(runRecord(['decide', '--campaign-dir', dir], NOW));
    expect(out.report).toContain('- Last round: none recorded.');
    expect(baselineOf(dir).at).toBe(NOW_ISO);
  });
});

describe('campaign-record retired sleep / wake', () => {
  test('both fail with a line naming what replaces them, and write nothing', () => {
    const dir = campaign({ merge_mode: 'leave-open' });
    const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
    expect(() => runRecord(['sleep', '--on', '--campaign-dir', dir], NOW)).toThrow('`sleep` was retired');
    expect(() => runRecord(['wake', '--campaign-dir', dir], NOW)).toThrow('`wake` was retired');
    expect(() => runRecord(['wake', '--campaign-dir', dir], NOW)).toThrow('/blackhole decide');
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(before);
  });

  test('ask follows decisions.mode alone, whatever a retired sleep_mode block says', () => {
    expect(runRecord(['ask', '--campaign-dir', campaign({ decisions: { mode: 'ask' }, sleep_mode: { enabled: true } })], NOW)).toBe('ask');
    expect(runRecord(['ask', '--campaign-dir', campaign({ sleep_mode: { enabled: false } })], NOW)).toBe('park');
  });
});

describe('campaign-record keep-awake', () => {
  test('a worker in flight takes the hold, a drain with no wake releases it', () => {
    const dir = probedCampaign({}, QUEUE);
    const mac = fakeMac();
    expect(runRecord(['keep-awake', '--workers', '2', '--campaign-dir', dir], NOW, mac.deps)).toBe(
      'Keep-awake: held by caffeinate (pid 700) until the campaign drains or stops.',
    );
    expect(fs.existsSync(path.join(dir, HOLD_FILE))).toBe(true);
    expect(runRecord(['keep-awake', '--workers', '0', '--wake-armed', '--campaign-dir', dir], NOW, mac.deps)).toBe(
      'Keep-awake: already held by caffeinate (pid 700).',
    );
    expect(runRecord(['keep-awake', '--workers', '0', '--campaign-dir', dir], NOW, mac.deps)).toBe('Keep-awake: released caffeinate (pid 700).');
    expect(mac.calls).toEqual(['spawn caffeinate -i', 'kill 700']);
  });

  test('releases a hold retired sleep mode took, so an upgrade orphans no inhibitor', () => {
    const dir = probedCampaign({}, QUEUE);
    fs.mkdirSync(path.join(dir, '.tmp'));
    fs.writeFileSync(path.join(dir, LEGACY_SLEEP_HOLD_FILE), JSON.stringify({ pid: 700, tool: 'caffeinate', started_at: NOW_ISO, identity: 'lstart caffeinate -i #700' }));
    const mac = fakeMac();
    mac.deps.identify = (pid) => (pid === 700 ? { state: 'running', identity: 'lstart caffeinate -i #700' } : { state: 'gone' });
    expect(runRecord(['keep-awake', '--workers', '0', '--campaign-dir', dir], NOW, mac.deps)).toBe('Keep-awake: released caffeinate (pid 700).');
    expect(mac.calls).toEqual(['kill 700']);
  });

  test('an ephemeral host takes no hold, and --workers is required and numeric', () => {
    const dir = campaign({});
    fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ route: { state_store: 'branch' } }));
    const mac = fakeMac();
    expect(runRecord(['keep-awake', '--workers', '1', '--campaign-dir', dir], NOW, mac.deps)).toBe(
      'Keep-awake: not held — ephemeral host (state_store: branch), nothing to inhibit.',
    );
    expect(mac.calls).toEqual([]);
    expect(() => runRecord(['keep-awake', '--campaign-dir', dir], NOW, mac.deps)).toThrow('--workers');
    expect(() => runRecord(['keep-awake', '--workers', 'two', '--campaign-dir', dir], NOW, mac.deps)).toThrow('--workers');
  });
});

describe('campaign-record rearm', () => {
  test('rearm prints the wake-ups and the schedule from run-context.json', () => {
    const dir = probedCampaign({}, QUEUE, 'routine');
    const out = JSON.parse(runRecord(['rearm', '--campaign-dir', dir], NOW));
    expect(out).toEqual({
      schedule: 'routine',
      wake_ups: [
        { at: '2026-11-17T02:20:00.000Z', reasons: ['ci-check-in'], refs: [3, 4], wake_peers: false },
        { at: '2026-11-17T04:00:00.000Z', reasons: ['five-hour-reset'], refs: [], wake_peers: false },
        { at: '2026-11-20T09:00:00.000Z', reasons: ['weekly-reset'], refs: [], wake_peers: false },
      ],
    });
  });

  test('rearm wakes peers on a reset only when config makes this session the manager', () => {
    const manager = probedCampaign({ usage_budget: { enabled: true, coordination: { role: 'manager' } } }, QUEUE);
    const peers = (dir: string) => JSON.parse(runRecord(['rearm', '--campaign-dir', dir], NOW)).wake_ups.map((w: { wake_peers: boolean }) => w.wake_peers);
    expect(peers(manager)).toEqual([false, true, true]);
    const invalid = probedCampaign({ usage_budget: { enabled: true, coordination: { role: 'boss' } } }, QUEUE);
    expect(peers(invalid)).toEqual([false, false, false]);
  });
});

describe('planWakeUps', () => {
  test('arms each future reset and one CI check-in, soonest first', () => {
    const plan = planWakeUps({ budget: PROBED, issues: QUEUE, role: 'solo', nowIso: NOW_ISO });
    expect(plan).toEqual([
      { at: '2026-11-17T02:20:00.000Z', reasons: ['ci-check-in'], refs: [3, 4], wake_peers: false },
      { at: '2026-11-17T04:00:00.000Z', reasons: ['five-hour-reset'], refs: [], wake_peers: false },
      { at: '2026-11-20T09:00:00.000Z', reasons: ['weekly-reset'], refs: [], wake_peers: false },
    ]);
    expect(CI_CHECK_IN_MINUTES).toBe(20);
  });

  test('a manager wakes its peers on a reset, never on a CI check-in', () => {
    const plan = planWakeUps({ budget: PROBED, issues: QUEUE, role: 'manager', nowIso: NOW_ISO });
    expect(plan.map((w) => w.wake_peers)).toEqual([false, true, true]);
  });

  test('a cross-repo in-flight key never reaches the CI check-in refs as NaN (#1499)', () => {
    const issues: Record<string, QueueIssue> = { ...QUEUE, 'blackhole#7': { status: 'in-flight', phase: 'review', pr: 77 } };
    const plan = planWakeUps({ budget: NOT_PROBED, issues, role: 'solo', nowIso: NOW_ISO });
    expect(plan).toHaveLength(1);
    expect(plan[0].refs).toEqual([3, 4]);
  });

  test('an in-flight issue with no PR yet gets no CI check-in', () => {
    const issues: Record<string, QueueIssue> = { '7': { status: 'in-flight', phase: 'implement', pr: null }, '8': { status: 'in-flight', phase: 'implement' } };
    expect(planWakeUps({ budget: NOT_PROBED, issues, role: 'solo', nowIso: NOW_ISO })).toEqual([]);
    const mixed = { ...issues, '3': QUEUE['3'] };
    expect(planWakeUps({ budget: NOT_PROBED, issues: mixed, role: 'solo', nowIso: NOW_ISO })[0].refs).toEqual([3]);
  });

  test('a reset already past, an unprobed budget and no PR in flight arm nothing', () => {
    const past = panel({ ...PROBED, five_hour_resets_at: '2026-11-17T01:00:00.000Z', resets_at: null });
    expect(planWakeUps({ budget: past, issues: { '5': { status: 'ready' } }, role: 'solo', nowIso: NOW_ISO })).toEqual([]);
    expect(planWakeUps({ budget: NOT_PROBED, issues: {}, role: 'solo', nowIso: NOW_ISO })).toEqual([]);
  });

  test('two reasons at the same minute are one wake-up', () => {
    const same = panel({ ...PROBED, five_hour_resets_at: '2026-11-17T02:20:30.000Z', resets_at: null });
    const plan = planWakeUps({ budget: same, issues: QUEUE, role: 'manager', nowIso: NOW_ISO });
    expect(plan).toEqual([{ at: '2026-11-17T02:20:00.000Z', reasons: ['ci-check-in', 'five-hour-reset'], refs: [3, 4], wake_peers: true }]);
  });
});

describe('buildDecideReport', () => {
  const report = (over: Partial<Parameters<typeof buildDecideReport>[0]> = {}) =>
    buildDecideReport({ baseline: { at: NOW_ISO, done: [1], weekly_pct: 40 }, issues: QUEUE, budget: PROBED, pending: 3, ...over });

  test('issues finished, open PRs in merge order, weekly points used, then the decisions', () => {
    expect(report()).toBe(
      [
        '## Since the last decide round',
        '',
        '- Last round: Tue 17 Nov 02:00 UTC.',
        '- Issues finished: 1 issue finished — #2.',
        '- Open PRs in merge order: 1. #3 (PR #13) — none; 2. #4 (PR #14) — waits on #3 (stacked on) (cross-repo dependencies not read).',
        '- Weekly points used: weekly 61% (+21 points since the last round), 5-hour 92%.',
        '- Decisions waiting for you: 3, asked next.',
        '',
      ].join('\n'),
    );
  });

  test('a missing baseline, queue or reading is said, never guessed', () => {
    const text = report({ baseline: null, issues: null, budget: { ...NOT_PROBED, reason: 'no cache' }, pending: 0 });
    expect(text).toContain('- Last round: none recorded.');
    expect(text).toContain('- Issues finished: not measured — no earlier decide round.');
    expect(text).toContain('- Open PRs in merge order: queue.json not read.');
    expect(text).toContain('- Weekly points used: usage not probed — no cache.');
    expect(text).toContain('- Decisions waiting for you: none.');
  });

  test('a trunk-red base fix is ordered first, as on the dashboard', () => {
    const issues: Record<string, QueueIssue> = {
      '3': { status: 'blocked', phase: 'review', pr: 13, notes: 'waiting-on-trunk-fix #9' },
      '9': { status: 'in-flight', phase: 'review', pr: 19 },
    };
    expect(report({ issues })).toContain('- Open PRs in merge order: 1. #9 (PR #19) — none — CI fix, merge first;');
  });

  test('a baseline taken without a queue says issues finished were not measured', () => {
    expect(report({ baseline: { at: NOW_ISO, done: null, weekly_pct: null } })).toContain(
      '- Issues finished: not measured — queue.json was absent at the last round.',
    );
  });

  test('no open PR and no finished issue read as none', () => {
    const text = report({ issues: { '1': { status: 'merged', pr: 11 } } });
    expect(text).toContain('- Issues finished: none.');
    expect(text).toContain('- Open PRs in merge order: none.');
  });
});

describe('a retired sleep_mode block outside campaign-record', () => {
  test('the launch summary Decisions row names the mode and the wait, and warns on a retired sleep_mode block', () => {
    const park = decisionsRow({}, 0);
    expect(park).toMatchObject({ key: 'decisions', label: 'Decisions', value: 'park (default) · none waiting', adjustable: false });
    expect(decisionsRow({}, 3).value).toBe('park (default) · 3 waiting — run /blackhole decide');
    expect(decisionsRow({ decisions: { mode: 'ask' } }, 0).value).toBe('ask · none waiting');
    expect(decisionsRow({ decisions: { mode: 'later' } }, 0).value).toBe('park (invalid decisions.mode "later") · none waiting');
    expect(decisionsRow({}, null).value).toBe('park (default) · parked decisions unreadable');
    const legacy = decisionsRow({ sleep_mode: { enabled: true, since: NOW_ISO } }, 1);
    expect(legacy.value).toBe('park (default) · 1 waiting — run /blackhole decide · retired sleep_mode ignored');
    expect(legacy.consequence).toBe(
      'config.json sleep_mode is retired and ignored (ADR-059 amendment): remove it; an unattended start passes --unattended.',
    );
  });

  test('run-context.json carries no sleep_mode, and the run warns that the block is ignored', () => {
    const dir = campaign({ sleep_mode: { enabled: true, since: NOW_ISO } });
    const proc = Bun.spawnSync(
      ['bun', 'run', path.resolve(import.meta.dir, '../../run-context.ts'), '--tools', 'agent,background-agents,ask-user-question,github-mcp', '--host', 'claude', '--surface', 'local', '--campaign-dir', dir],
      { env: { ...process.env, GH_TOKEN: '' } },
    );
    expect(proc.stdout.toString()).toContain('  warn: config.json sleep_mode is retired and ignored (ADR-059 amendment)');
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'run-context.json'), 'utf-8'));
    expect(record.sleep_mode).toBeUndefined();
    expect(record.keep_awake).toEqual({ held: false, reason: 'no hold recorded' });
  });
});

// A decide-round write reaches origin without a hand commit (`decision-parking.md` § Decide round).
describe('publishDecideState', () => {
  const git = (cwd: string, ...args: string[]): string => {
    const r = Bun.spawnSync(['git', ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  /** A clone of a bare origin whose `main` tracks `.blackhole/` (config, run-context, one decision file). */
  function trackedRepo(extraConfig: Record<string, unknown> = {}): { repo: string; origin: string; campaign: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-publish-'));
    dirs.push(root);
    const origin = path.join(root, 'origin.git');
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git(root, 'init', '--bare', '-b', 'main', origin);
    git(origin, 'config', 'core.hooksPath', path.join(origin, 'hooks'));
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@t');
    git(repo, 'config', 'commit.gpgsign', 'false');
    git(repo, 'config', 'core.hooksPath', path.join(repo, '.git', 'hooks'));
    git(repo, 'remote', 'add', 'origin', origin);
    const campaign = path.join(repo, '.blackhole');
    fs.mkdirSync(campaign);
    fs.writeFileSync(path.join(campaign, 'config.json'), JSON.stringify({ target_branch: 'main', ...extraConfig }));
    fs.writeFileSync(path.join(campaign, 'run-context.json'), JSON.stringify({ route: { state_store: 'local' } }));
    fs.writeFileSync(path.join(campaign, 'owner-decisions.json'), JSON.stringify({ decisions: [] }));
    fs.writeFileSync(path.join(campaign, '.gitignore'), 'archive/\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'push', 'origin', 'main');
    return { repo, origin, campaign };
  }
  const originFile = (origin: string, rel: string): string => git(origin, 'show', `main:${rel}`);
  const direct = { decide_publish: 'direct' };
  const park = (campaign: string, extra: string[] = []) =>
    runRecord(['park', '--question', 'Split #30?', '--options', 'Yes|No', '--recommended', 'No', '--campaign-dir', campaign, ...extra], NOW);
  const unreachable: PublishDeps = { pushStateBranch: () => { throw new Error('state branch must not be pushed'); }, commitAndPush: () => { throw new Error('target branch must not be pushed'); } };

  test('by default decision, park and resolve stay local: origin and HEAD unchanged, files left in the working tree', () => {
    const { repo, origin, campaign } = trackedRepo();
    const originBefore = git(origin, 'rev-parse', 'main');
    const headBefore = git(repo, 'rev-parse', 'HEAD');
    expect(runRecord(['decision', '--text', 'Ship it', '--campaign-dir', campaign], NOW)).toContain('State: local target-branch');
    expect(park(campaign)).toContain('State: local target-branch');
    expect(runRecord(['resolve', '--id', 'PD-1', '--answer', 'No', '--campaign-dir', campaign], NOW)).toContain('State: local target-branch');
    expect(git(origin, 'rev-parse', 'main')).toBe(originBefore);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(git(repo, 'status', '--porcelain', '--', '.blackhole')).toContain('owner-decisions.json');
    expect(fs.readFileSync(path.join(campaign, 'owner-decisions.json'), 'utf-8')).toContain('Split #30? → No');
  });

  test.each(['run-context.json', 'config.json'])('%s does not parse: the decision is recorded, and the publish fails by name instead of guessing where to', (file) => {
    const { campaign } = trackedRepo();
    fs.writeFileSync(path.join(campaign, file), '{not json');
    const line = runRecord(['decision', '--text', 'Ship it', '--campaign-dir', campaign], NOW);
    expect(line).toContain('State: failed: ');
    expect(line).toContain(file);
    expect(fs.readFileSync(path.join(campaign, 'owner-decisions.json'), 'utf-8')).toContain('Ship it');
  });

  test('the default tracked path never calls commitAndPush', () => {
    const { campaign } = trackedRepo();
    const result = publishDecideState(
      { campaignDir: campaign, store: 'local', kind: 'tracked', targetBranch: 'main', direct: false, message: 'm' },
      unreachable,
    );
    expect(result).toEqual({ status: 'local', target: 'target-branch' });
  });

  test('decide_publish direct: decision, park and resolve each reach origin/main and leave the tracked state clean', () => {
    const { repo, origin, campaign } = trackedRepo(direct);
    expect(runRecord(['decision', '--text', 'Ship it', '--campaign-dir', campaign], NOW)).toContain('State: pushed target-branch');
    expect(originFile(origin, '.blackhole/owner-decisions.json')).toContain('Ship it');
    expect(park(campaign)).toContain('State: pushed target-branch');
    expect(originFile(origin, '.blackhole/pending-decisions.json')).toContain('Split #30?');
    expect(runRecord(['resolve', '--id', 'PD-1', '--answer', 'No', '--campaign-dir', campaign], NOW)).toContain('State: pushed target-branch');
    expect(originFile(origin, '.blackhole/owner-decisions.json')).toContain('Split #30? → No');
    expect(git(repo, 'status', '--porcelain', '--', '.blackhole')).toBe('');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'main'));
  });

  test('decide_publish direct pushes a new decision file although git is set to hide untracked files', () => {
    const { repo, origin, campaign } = trackedRepo(direct);
    git(repo, 'config', 'status.showUntrackedFiles', 'no');
    expect(park(campaign)).toContain('State: pushed target-branch');
    expect(git(origin, 'ls-tree', '-r', '--name-only', 'main')).toContain('.blackhole/pending-decisions.json');
  });

  test('decide_publish direct refuses when HEAD carries an unpushed commit, committing and pushing nothing', () => {
    const { repo, origin, campaign } = trackedRepo(direct);
    fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'wip');
    git(repo, 'add', 'unrelated.txt');
    git(repo, 'commit', '-m', 'unrelated local work');
    const originBefore = git(origin, 'rev-parse', 'main');
    const headBefore = git(repo, 'rev-parse', 'HEAD');
    const line = runRecord(['decision', '--text', 'Held', '--campaign-dir', campaign], NOW);
    expect(line).toContain('State: refused target-branch');
    expect(line).toContain('1 unpushed commit');
    expect(git(origin, 'rev-parse', 'main')).toBe(originBefore);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(git(origin, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('unrelated.txt');
    expect(fs.readFileSync(path.join(campaign, 'owner-decisions.json'), 'utf-8')).toContain('Held');
  });

  test('a branch-store run pushes blackhole/state once and never the target branch', () => {
    const calls: Array<[string, string]> = [];
    const result = publishDecideState(
      { campaignDir: '/r/.blackhole', store: 'branch', kind: 'tracked', targetBranch: 'main', direct: false, message: 'decide: park PD-1' },
      { ...unreachable, pushStateBranch: (root, message): PushResult => (calls.push([root, message]), { status: 'pushed', commit: 'abc', files: 2 }) },
    );
    expect(result).toEqual({ status: 'pushed', target: 'state-branch' });
    expect(calls).toEqual([['/r', 'decide: park PD-1']]);
  });

  test('an unchanged state branch is reported unchanged', () => {
    const result = publishDecideState(
      { campaignDir: '/r/.blackhole', store: 'branch', kind: 'local', targetBranch: 'main', direct: false, message: 'm' },
      { ...unreachable, pushStateBranch: () => ({ status: 'unchanged', commit: 'abc', files: 2 }) },
    );
    expect(result).toEqual({ status: 'unchanged', target: 'state-branch' });
  });

  test('a refusal keeps the decision written and names the reason: behind origin, off the target branch', () => {
    const behind = trackedRepo(direct);
    const other = path.join(path.dirname(behind.repo), 'other');
    git(path.dirname(behind.repo), 'clone', behind.origin, other);
    fs.writeFileSync(path.join(other, '.blackhole', 'config.json'), JSON.stringify({ target_branch: 'main', moved: true }));
    git(other, 'commit', '-am', 'state moved');
    git(other, 'push', 'origin', 'main');
    const line = runRecord(['decision', '--text', 'Late', '--campaign-dir', behind.campaign], NOW);
    expect(line).toContain('State: refused target-branch');
    expect(line).toContain('repo-state-guard.ts" fast-forward');
    expect(fs.readFileSync(path.join(behind.campaign, 'owner-decisions.json'), 'utf-8')).toContain('Late');

    const off = trackedRepo(direct);
    git(off.repo, 'checkout', '-b', 'feature');
    const offLine = runRecord(['decision', '--text', 'Off', '--campaign-dir', off.campaign], NOW);
    expect(offLine).toContain('State: refused target-branch');
    expect(offLine).toContain('feature');
    expect(originFile(off.origin, '.blackhole/owner-decisions.json')).not.toContain('Off');
    expect(fs.readFileSync(path.join(off.campaign, 'owner-decisions.json'), 'utf-8')).toContain('Off');
  });

  test('decide_publish direct refuses without committing when origin/main advances on a non-.blackhole file (#4116)', () => {
    const { repo, origin, campaign } = trackedRepo(direct);
    const headBefore = git(repo, 'rev-parse', 'HEAD');
    const other = path.join(path.dirname(repo), 'other-code');
    git(path.dirname(repo), 'clone', origin, other);
    fs.mkdirSync(path.join(other, 'src'), { recursive: true });
    fs.writeFileSync(path.join(other, 'src', 'app.ts'), 'export const v = 1;\n');
    git(other, 'add', 'src/app.ts');
    git(other, 'commit', '-m', 'merge code PR');
    git(other, 'push', 'origin', 'main');
    const originTip = git(origin, 'rev-parse', 'main');

    const line = runRecord(['decision', '--text', 'After code PR', '--campaign-dir', campaign], NOW);
    expect(line).toContain('State: refused target-branch');
    expect(line).toContain('1 commit(s) behind origin/main');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
    expect(git(repo, 'rev-list', '--count', 'origin/main..HEAD')).toBe('0');
    expect(git(origin, 'rev-parse', 'main')).toBe(originTip);
    expect(fs.readFileSync(path.join(campaign, 'owner-decisions.json'), 'utf-8')).toContain('After code PR');

    // Direct call also refuses before invoking deps.commitAndPush.
    const directResult = publishDecideState(
      { campaignDir: campaign, store: 'local', kind: 'tracked', targetBranch: 'main', direct: true, message: 'decide: test' },
      unreachable,
    );
    expect(directResult.status).toBe('refused');
    expect(directResult.target).toBe('target-branch');
    expect(directResult.reason).toContain('1 commit(s) behind origin/main');

    // Because local main never diverged, fast-forwarding unblocks subsequent direct publishes cleanly.
    git(repo, 'merge', '--ff-only', 'origin/main');
    expect(runRecord(['decision', '--text', 'After ff', '--campaign-dir', campaign], NOW)).toContain('State: pushed target-branch');
    expect(originFile(origin, '.blackhole/owner-decisions.json')).toContain('After code PR');
    expect(originFile(origin, '.blackhole/owner-decisions.json')).toContain('After ff');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'main'));
  });

  test.each([
    ['behind', 'HEAD..origin/main', ''],
    ['behind', 'HEAD..origin/main', 'not-a-number'],
    ['behind', 'HEAD..origin/main', '-1'],
    ['behind', 'HEAD..origin/main', 'NaN'],
    ['behind', 'HEAD..origin/main', '1.5'],
    ['ahead', 'origin/main..HEAD', ''],
    ['ahead', 'origin/main..HEAD', '-2'],
    ['ahead', 'origin/main..HEAD', 'NaN'],
  ])('decide_publish direct fails closed on malformed %s rev-list count (%s -> %j) without committing', (_side, range, fakeOutput) => {
    const { repo, campaign } = trackedRepo(direct);
    const headBefore = git(repo, 'rev-parse', 'HEAD');
    const result = publishDecideState(
      { campaignDir: campaign, store: 'local', kind: 'tracked', targetBranch: 'main', direct: true, message: 'decide: test' },
      {
        ...unreachable,
        git: (cwd, args) => (args[0] === 'rev-list' && args[1] === '--count' && args[2] === range ? fakeOutput : git(cwd, ...args)),
      },
    );
    expect(result.status).toBe('refused');
    expect(result.target).toBe('target-branch');
    expect(result.reason).toContain('unexpected rev-list output');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
  });

  test('decide_publish direct fails closed when rev-list --count HEAD..origin/<branch> errors without committing', () => {
    const { repo, campaign } = trackedRepo(direct);
    const headBefore = git(repo, 'rev-parse', 'HEAD');
    const result = publishDecideState(
      { campaignDir: campaign, store: 'local', kind: 'tracked', targetBranch: 'main', direct: true, message: 'decide: test' },
      {
        ...unreachable,
        git: (cwd, args) => {
          if (args[0] === 'rev-list' && args[1] === '--count' && args[2] === 'HEAD..origin/main') {
            throw new Error('git rev-list --count HEAD..origin/main: fatal: bad revision');
          }
          return git(cwd, ...args);
        },
      },
    );
    expect(result.status).toBe('failed');
    expect(result.target).toBe('target-branch');
    expect(result.reason).toContain('bad revision');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
  });

  test('a rejected push is failed, never an exception, and the decision stands', () => {
    const { campaign, origin } = trackedRepo(direct);
    fs.writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho nope >&2\nexit 1\n', { mode: 0o755 });
    const line = runRecord(['decision', '--text', 'Denied', '--campaign-dir', campaign], NOW);
    expect(line).toContain('State: failed target-branch');
    expect(fs.readFileSync(path.join(campaign, 'owner-decisions.json'), 'utf-8')).toContain('Denied');
  });

  test('a state-branch push that throws is failed, never an exception', () => {
    const result = publishDecideState(
      { campaignDir: '/r/.blackhole', store: 'branch', kind: 'local', targetBranch: 'main', direct: false, message: 'm' },
      { ...unreachable, pushStateBranch: () => { throw new Error('remote hung up'); } },
    );
    expect(result).toEqual({ status: 'failed', target: 'state-branch', reason: 'remote hung up' });
  });

  test('a --json-in park keeps stdout parseable and writes the State line to stderr', () => {
    const { campaign } = trackedRepo(direct);
    const input = path.join(campaign, 'in.json');
    fs.writeFileSync(input, JSON.stringify({ question: 'Split #30?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 'No' }));
    const written: string[] = [];
    const original = process.stderr.write;
    process.stderr.write = ((chunk: string | Uint8Array) => (written.push(String(chunk)), true)) as typeof process.stderr.write;
    let out: string;
    try {
      out = runRecord(['park', '--json-in', input, '--campaign-dir', campaign], NOW);
    } finally {
      process.stderr.write = original;
    }
    expect(JSON.parse(out)).toMatchObject({ id: 'PD-1' });
    expect(written.join('')).toContain('State: pushed target-branch');
  });

  test('decision files a gitignore rule covers are never fetched, checked or added', () => {
    const { repo, campaign } = trackedRepo(direct);
    fs.writeFileSync(path.join(campaign, '.gitignore'), 'owner-decisions.json\npending-decisions.json\n');
    git(repo, 'rm', '--cached', '-q', '.blackhole/owner-decisions.json');
    git(repo, 'commit', '-am', 'ignore decisions');
    git(repo, 'checkout', '-b', 'feature');
    expect(runRecord(['decision', '--text', 'Quiet', '--campaign-dir', campaign], NOW)).not.toContain('State:');
    expect(park(campaign)).not.toContain('State:');
  });

  test('a mixed layout publishes the tracked decision file and skips the ignored one', () => {
    const { campaign, origin } = trackedRepo(direct);
    fs.writeFileSync(path.join(campaign, '.gitignore'), 'pending-decisions.json\n');
    git(path.dirname(campaign), 'commit', '-am', 'ignore pending');
    git(path.dirname(campaign), 'push', 'origin', 'main');
    expect(park(campaign)).not.toContain('State: failed');
    expect(runRecord(['decision', '--text', 'Mixed', '--campaign-dir', campaign], NOW)).toContain('State: pushed target-branch');
    expect(originFile(origin, '.blackhole/owner-decisions.json')).toContain('Mixed');
  });

  test('a local state kind, or a directory that is no git work tree, prints nothing extra', () => {
    const plain = campaign({});
    expect(runRecord(['decision', '--text', 'Plain', '--campaign-dir', plain], NOW)).toBe('Decision 2026-11-17: Plain (1 recorded)');
    expect(publishDecideState({ campaignDir: '/r/.blackhole', store: 'local', kind: 'local', targetBranch: 'main', direct: false, message: 'm' }, unreachable)).toEqual({ status: 'none', target: null });
    expect(systemPublishDeps.commitAndPush).toBeFunction();
  });
});
