import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import type { Initiative, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { DECISIONS_LOG, decisionEvents, logQueueDecisions, readDecisionEvents } from './decision-events.ts';
import { installStateFile } from './state-write-guard.ts';
import { withTempDir } from './test-fixtures.ts';

const AT = '2026-12-22T12:00:00.000Z';
const queue = (issues: Record<string, QueueIssue>, extra: Partial<QueueJson> = {}): QueueJson => ({ issues, ...extra });
const ini = (over: Partial<Initiative> = {}): Initiative => ({ topic: 'epic:9', status: 'active', milestones: [{ id: 'M1', issues: [1, 2], status: 'pending' }], ...over });
const events = (before: QueueJson, after: QueueJson) => decisionEvents(before, after, AT, 'acct');
const own = (over: QueueIssue = {}): QueueIssue => ({ status: 'in-flight', initiative: 'a', milestone_id: 'M1', ...over });

describe('decisionEvents', () => {
  test('a milestone claim is one line with its issues and who was left out', () => {
    const before = queue({ '1': { status: 'ready' }, '2': { status: 'ready' } }, { initiatives: { a: ini() } });
    const after = queue({ '1': own(), '2': { status: 'ready' } }, { initiatives: { a: ini({ milestones: [{ id: 'M1', issues: [1, 2], status: 'in-flight', dropped: [{ issue: 2, reason: 'moved', at: AT }] }] }) } });
    expect(events(before, after)).toEqual([{ ts: AT, initiative_id: 'a', action: 'claim', reason: 'milestone M1 starts; left out: #2 moved', actor: 'acct', refs: { issues: [1], milestone: 'M1' } }]);
  });

  test('a claim names an issue left out by an earlier write too', () => {
    const dropped = [{ issue: 2, reason: 'moved', at: AT }];
    const at = (status: string) => ({ initiatives: { a: ini({ milestones: [{ id: 'M1', issues: [1, 2], status, dropped }] }) } });
    expect(events(queue({ '1': { status: 'ready' } }, at('pending')), queue({ '1': own() }, at('in-flight')))[0].reason).toBe('milestone M1 starts; left out: #2 moved');
  });

  test('an issue that leaves a milestone between two claims, a milestone closed with it and a later claim are each logged', () => {
    const at = (over: object, issues: Record<string, QueueIssue> = {}) => queue(issues, { initiatives: { a: ini({ milestones: [{ id: 'M1', issues: [1, 2], status: 'pending', ...over }] }) } });
    const [one, two] = [1, 2].map((issue) => ({ issue, reason: 'moved', at: AT }));
    expect(events(at({}), at({ dropped: [one] }))).toMatchObject([{ action: 'replan', reason: 'milestone M1: left: #1 moved', refs: { issues: [1], milestone: 'M1' } }]);
    expect(events(at({ dropped: [one] }), at({ dropped: [one, two], status: 'closed' }))).toMatchObject([{ action: 'replan', reason: 'milestone M1: left: #2 moved; closed, no issue left' }]);
    const drain = { prs: [70] };
    expect(events(at({ drain }), at({ drain, status: 'closed' }))).toMatchObject([{ action: 'replan', reason: 'milestone M1: closed, no pull request blocks it any more' }]);
    expect(events(at({ dropped: [one] }), at({ dropped: [one] }))).toEqual([]);
    const running = (issues: Record<string, QueueIssue>, dropped: object[] = []) => at({ status: 'in-flight', dropped }, issues);
    expect(events(running({ '1': own(), '2': { status: 'ready' } }), running({ '1': own(), '2': own() }))).toMatchObject([{ action: 'claim', reason: 'milestone M1 takes more issues', refs: { issues: [2] } }]);
  });

  test('a new design of a running initiative is logged with the milestones it changed, an unchanged or a first one is not', () => {
    const at = (milestones: Array<[string, number[]]>, over: object = {}) => queue({}, { initiatives: { a: ini({ milestones: milestones.map(([id, issues]) => ({ id, issues, status: 'pending' })), ...over }) } });
    const before = at([['M1', [1]], ['M2', [3, 4]], ['M3', [5]]]);
    expect(events(before, at([['M1', [1]], ['M2', [3]], ['M4', [6]]]))).toMatchObject([
      { action: 'replan', reason: 'planned again: M2 is #3, was #3, #4; M4 is #6; M3 is gone (#5)', refs: { issues: [3, 4, 6, 5] } },
    ]);
    expect(events(before, before)).toEqual([]);
    expect(events(queue({}, {}), before).map((e) => e.action)).toEqual(['activate']);
  });

  test('a merge that leaves the issue open is logged once, a close whose note a hold replaced still is', () => {
    const open = queue({ '3': { status: 'in-flight', pr: 7 } });
    const landed = queue({ '3': { status: 'blocked', pr: 7, notes: 'linked-pr-landed #7' } });
    expect(events(open, landed)).toMatchObject([{ action: 'merge', reason: 'pull request #7 merged, issue still open', refs: { issues: [3], pr: 7 } }]);
    expect(events(landed, queue({ '3': { status: 'merged', pr: 7 } }))).toEqual([]);
    expect(events(landed, queue({ '3': { status: 'ready', pr: null, notes: null } }))).toEqual([]);
    expect(events(open, queue({ '3': { status: 'blocked', pr: null, notes: 'another lane: in-progress:x' } }))).toMatchObject([{ action: 'pr-closed', refs: { issues: [3], pr: 7 } }]);
  });

  test('a pause carries its reason, and only the owner resumes', () => {
    const active = queue({}, { initiatives: { a: ini(), b: ini() } });
    const paused = queue({}, { initiatives: { a: ini({ status: 'paused', pause_reason: 'max_consecutive_failures 2' }), b: ini() } });
    expect(events(active, paused)).toEqual([{ ts: AT, initiative_id: 'a', action: 'pause', reason: 'max_consecutive_failures 2', actor: 'acct', refs: { issues: [1, 2] } }]);
    expect(events(paused, active)).toMatchObject([{ initiative_id: 'a', action: 'resume', reason: 'was paused: max_consecutive_failures 2', actor: 'owner' }]);
  });

  test('issues of one group give one merge, one closed pull request, one demotion and one run', () => {
    const dispatch = { receipt_id: 'r1', role: 'implementer', step: 'implement', at: '2026-12-22T11:30:00.000Z' };
    const member = (over: QueueIssue) => own({ group_id: 'g', ...over });
    const both = (over: QueueIssue) => ({ '1': member(over), '2': member(over) });
    expect(events(queue(both({ pr: 7 })), queue(both({ pr: 7, status: 'merged' })))).toMatchObject([{ initiative_id: 'a', action: 'merge', reason: 'pull request #7 merged', refs: { issues: [1, 2], pr: 7 } }]);
    expect(events(queue(both({ pr: 7 })), queue(both({ pr: null, notes: 'pr-closed-unmerged #7' })))).toMatchObject([{ action: 'pr-closed', refs: { issues: [1, 2], pr: 7 } }]);
    expect(events(queue(both({})), queue({ '1': own({ group_demoted: true }), '2': own({ group_demoted: true }) }))).toMatchObject([{ action: 'demote', refs: { issues: [1, 2] } }]);
    const lead = member({ group_lead: 1, pr: 7 });
    expect(events(queue({ '1': lead, '2': lead }), queue({ '1': own({ pr: 7 }), '2': own({ status: 'ready', pr: null, group_demoted: true }) }))).toEqual([
      { ts: AT, initiative_id: 'a', action: 'demote', reason: 'split out of the group of #1; planned alone from now on', actor: 'acct', refs: { issues: [2] } },
    ]);
    expect(events(queue(both({ dispatch })), queue(both({})))).toEqual([
      { ts: AT, initiative_id: 'a', action: 'run', reason: 'implementer run ended (implement)', actor: 'acct', refs: { issues: [1, 2], started: dispatch.at, seconds: 1800 } },
    ]);
  });

  test('a new priority and a new owner order are reprioritizations', () => {
    const scored = (priority: number) => queue({ '3': { status: 'ready', pareto: { gain: 8, effort: 5, priority } } });
    expect(events(scored(40), scored(72))).toMatchObject([{ initiative_id: null, action: 'reprioritize', reason: 'priority 40 → 72', actor: 'acct', refs: { issues: [3] } }]);
    expect(events(queue({}), queue({}, { user_queue_order: [5, 3] }))).toMatchObject([{ action: 'reprioritize', reason: 'owner order: #5, #3', actor: 'owner', refs: { issues: [5, 3] } }]);
    const pins = (user_queue_order: number[]) => queue({ '5': { status: 'ready' }, '9': { status: 'merged' } }, { user_queue_order });
    expect(events(pins([5, 9]), pins([5]))).toEqual([]);
    expect(events(pins([5]), pins([]))).toMatchObject([{ reason: 'owner order cleared', actor: 'owner' }]);
  });

  test('work outside an initiative is claimed under null; an ingest, a first score and an unchanged queue decide nothing', () => {
    expect(events(queue({ '3': { status: 'ready' } }), queue({ '3': { status: 'in-flight', phase: 'plan' } }))).toMatchObject([{ initiative_id: null, action: 'claim', reason: 'starts at plan', refs: { issues: [3] } }]);
    expect(events(queue({ '3': { status: 'ready' } }), queue({ '3': { status: 'in-flight' } }))).toMatchObject([{ initiative_id: null, action: 'claim', reason: 'starts at handle', refs: { issues: [3] } }]);
    const grouped = (status: QueueIssue['status']) => queue({ '3': { status, group_id: 'g1' }, '4': { status, group_id: 'g1' } });
    expect(events(grouped('ready'), grouped('in-flight'))).toMatchObject([{ initiative_id: null, action: 'claim', reason: 'starts at handle', refs: { issues: [3, 4] } }]);
    const after = queue({ '3': { status: 'merged', pr: 4 }, '4': { status: 'ready', pareto: { gain: 1, effort: 1, priority: 10 } } });
    expect(events(queue({ '4': { status: 'ready' } }), after)).toEqual([]);
    expect(events(after, after)).toEqual([]);
  });

  test('initiative finish and fallback pause reason are logged accurately', () => {
    const active = queue({}, { initiatives: { a: ini() } });
    const pausedNoReason = queue({}, { initiatives: { a: ini({ status: 'paused' }) } });
    const done = queue({}, { initiatives: { a: ini({ status: 'done' }) } });
    expect(events(active, pausedNoReason)).toMatchObject([{ initiative_id: 'a', action: 'pause', reason: 'no reason recorded', refs: { issues: [1, 2] } }]);
    expect(events(active, done)).toMatchObject([{ initiative_id: 'a', action: 'finish', reason: 'every milestone is over', refs: { issues: [1, 2] } }]);
    expect(events(pausedNoReason, done)).toMatchObject([{ initiative_id: 'a', action: 'finish', reason: 'was paused', refs: { issues: [1, 2] } }]);
    expect(events(queue({}), done)).toEqual([]);
  });

  test('milestone release and merge transitions are logged once', () => {
    const at = (status: string) => queue({}, { initiatives: { a: ini({ milestones: [{ id: 'M1', issues: [1, 2], status }] }) } });
    expect(events(at('in-flight'), at('pending'))).toMatchObject([{ initiative_id: 'a', action: 'release', reason: 'milestone M1 is free again', refs: { issues: [1, 2], milestone: 'M1' } }]);
    expect(events(at('in-flight'), at('merged'))).toMatchObject([{ initiative_id: 'a', action: 'finish', reason: 'milestone M1 merged', refs: { issues: [1, 2], milestone: 'M1' } }]);
    expect(events(at('merged'), at('merged'))).toEqual([]);
  });

  test('status merge without PR, done-status PR clear, and dispatch run edge cases', () => {
    expect(events(queue({ '3': { status: 'in-flight' } }), queue({ '3': { status: 'merged' } }))).toEqual([
      { ts: AT, initiative_id: null, action: 'merge', reason: 'closed by a merged pull request', actor: 'acct', refs: { issues: [3] } },
    ]);
    expect(events(queue({ '3': { status: 'in-flight', pr: 9 } }), queue({ '3': { status: 'closed', pr: null } }))).toEqual([]);
    const futureDispatch = { receipt_id: 'r2', role: 'reviewer', step: 'review', at: '2026-12-22T12:05:00.000Z' };
    expect(events(queue({ '3': { status: 'in-flight', initiative: 'a', dispatch: futureDispatch } }), queue({ '3': { status: 'ready' } }))).toEqual([
      { ts: AT, initiative_id: 'a', action: 'run', reason: 'reviewer run ended (review)', actor: 'acct', refs: { issues: [3], started: futureDispatch.at, seconds: 0 } },
    ]);
    const badDispatch = { receipt_id: 'r3', role: 'reviewer', step: 'review', at: 'not-a-date' };
    expect(events(queue({ '3': { status: 'in-flight', dispatch: badDispatch } }), queue({ '3': { status: 'ready' } }))).toEqual([]);
  });
});

describe('the log', () => {
  const before = queue({ '3': { status: 'ready' } });
  const after = queue({ '3': { status: 'in-flight' } });
  const logOf = (dir: string) => fs.readFileSync(path.join(dir, DECISIONS_LOG), 'utf-8');

  test('only grows: earlier bytes stay, an unreadable line is kept and skipped by the reader', () => {
    withTempDir('decision-log-', (dir) => {
      expect(readDecisionEvents(dir)).toEqual([]);
      fs.writeFileSync(path.join(dir, DECISIONS_LOG), '{"torn\n');
      logQueueDecisions(dir, before, after, new Date(AT));
      const first = logOf(dir);
      expect(first).toStartWith('{"torn\n');
      logQueueDecisions(dir, { ...before, refreshed_at: 'later' }, after, new Date('2026-12-22T15:00:00.000Z'));
      expect(logOf(dir).startsWith(first)).toBe(true);
      expect(readDecisionEvents(dir).map((e) => e.ts)).toEqual([AT, '2026-12-22T15:00:00.000Z']);
    });
  });

  test('a write validated twice is logged once', () => {
    withTempDir('decision-log-', (dir) => {
      logQueueDecisions(dir, before, after, new Date(AT));
      logQueueDecisions(dir, before, after, new Date('2026-12-22T12:01:00.000Z'));
      expect(readDecisionEvents(dir)).toHaveLength(1);
    });
  });

  test('a claim released and taken again at once is logged again', () => {
    withTempDir('decision-log-', (dir) => {
      logQueueDecisions(dir, before, after, new Date(AT));
      logQueueDecisions(dir, after, { ...before, refreshed_at: 'released' }, new Date(AT));
      logQueueDecisions(dir, { ...before, refreshed_at: 'released' }, after, new Date(AT));
      expect(readDecisionEvents(dir).map((e) => e.action)).toEqual(['claim', 'claim']);
    });
  });

  test('a decision taken back and taken again within minutes is logged each time, also behind a torn line', () => {
    withTempDir('decision-log-', (dir) => {
      const order = (...user_queue_order: number[]) => queue({ '3': { status: 'ready' }, '5': { status: 'ready' } }, { user_queue_order });
      fs.writeFileSync(path.join(dir, DECISIONS_LOG), '{"torn');
      logQueueDecisions(dir, order(), order(5, 3), new Date(AT));
      logQueueDecisions(dir, order(5, 3), order(3, 5), new Date('2026-12-22T12:01:00.000Z'));
      logQueueDecisions(dir, order(3, 5), order(5, 3), new Date('2026-12-22T12:02:00.000Z'));
      expect(readDecisionEvents(dir).map((e) => e.refs.issues)).toEqual([[5, 3], [3, 5], [5, 3]]);
    });
  });

  test('installing a queue logs it; a refused write and a log that cannot be written do not change the outcome', () => {
    withTempDir('decision-log-', (dir) => {
      const livePath = path.join(dir, 'queue.json');
      const install = (q: unknown) => installStateFile({ livePath, archiveDir: path.join(dir, 'archive'), content: JSON.stringify(q), entityKey: 'issues' });
      const at = (priority: number) => queue({ '3': { status: 'ready', pareto: { gain: 8, effort: 5, priority } } });
      expect(install(at(40)).ok).toBe(true);
      expect(fs.existsSync(path.join(dir, DECISIONS_LOG))).toBe(false);
      expect(install(queue({})).ok).toBe(false);
      expect(install(at(72)).ok).toBe(true);
      expect(readDecisionEvents(dir).map((e) => e.reason)).toEqual(['priority 40 → 72']);
      fs.rmSync(path.join(dir, DECISIONS_LOG));
      fs.mkdirSync(path.join(dir, DECISIONS_LOG));
      expect(install(at(48)).ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(livePath, 'utf-8')).issues['3'].pareto.priority).toBe(48);
    });
  });

  test('the guard command logs what it lets through, since a plain mv follows it', () => {
    withTempDir('decision-log-', (dir) => {
      const live = path.join(dir, 'queue.json');
      fs.writeFileSync(live, JSON.stringify(queue({ '3': { status: 'ready' } })));
      fs.writeFileSync(`${live}.tmp`, JSON.stringify(queue({ '3': { status: 'merged', pr: 8 } })));
      const r = Bun.spawnSync(['bun', path.join(import.meta.dir, 'state-write-guard.ts'), '--tmp', `${live}.tmp`, '--live', live, '--entity-key', 'issues']);
      expect(r.exitCode).toBe(0);
      expect(readDecisionEvents(dir)).toMatchObject([{ action: 'merge', refs: { issues: [3], pr: 8 } }]);
    });
  });
});
