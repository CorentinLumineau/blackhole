import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import {
  appendExplanation,
  appendRow,
  classifyRow,
  LOG_FILE,
  readShadowLog,
  report,
  REQUIRED_STREAK,
  type ShadowRow,
} from './land-shadow.ts';

let dir: string;
let seq = 0;

beforeEach(() => {
  dir = makeTempDir('land-shadow-');
  seq = 0;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = (n: number): string => new Date(Date.parse('2027-01-01T00:00:00Z') + n * 1000).toISOString();

type Over = Partial<ShadowRow>;
const row = (pr: number, over: Over = {}): ShadowRow => {
  seq += 1;
  return {
    ts: at(seq),
    id: `r${seq}`,
    pr,
    head: 'a'.repeat(40),
    at: 'merge',
    answer: 'merge',
    gate: null,
    gates: [{ gate: 'hold', answer: 'pass' }, { gate: 'ci', answer: 'pass' }],
    forge: 'github',
    mode: 'immediate',
    ...over,
  };
};

const stop = (pr: number, step: string, over: Over = {}): ShadowRow =>
  row(pr, { at: step, answer: 'wait', gate: 'ci', gates: [{ gate: 'hold', answer: 'pass' }, { gate: 'ci', answer: 'wait', code: 'ci-pending' }], ...over });

const queue: Record<string, unknown> = {};
const events: string[] = [];

/** A merge event of `pr` after the rows written so far, on a queue entry the campaign merged. */
const land = (pr: number, mergedBy = 'blackhole'): void => {
  seq += 1;
  queue[String(pr)] = { pr, status: 'merged', merged_by: mergedBy };
  events.push(JSON.stringify({ ts: at(seq), initiative_id: null, action: 'merge', reason: 'merged', actor: 'a', refs: { issues: [pr], pr } }));
  fs.writeFileSync(path.join(dir, 'decisions.jsonl'), `${events.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: queue }));
};

beforeEach(() => {
  for (const key of Object.keys(queue)) delete queue[key];
  events.length = 0;
});

const landing = (pr: number, over: Over = {}): ShadowRow => {
  const written = row(pr, over);
  appendRow(dir, written);
  land(pr);
  return written;
};

const agreeing = (count: number): void => {
  for (let pr = 1; pr <= count; pr++) landing(pr);
};

const addStop = (pr: number, step = '2', over: Over = {}): ShadowRow => {
  const written = stop(pr, step, over);
  appendRow(dir, written);
  return written;
};

describe('classifyRow', () => {
  const merged: Over = { answer: 'merge', gate: null, gates: [{ gate: 'ci', answer: 'pass' }] };
  const unreadable: Over = { answer: 'wait', gates: [{ gate: 'ci', answer: 'wait', code: 'unreadable' }] };
  test.each([
    ['merge row, merge', row(1), 'agree'],
    ['merge row, not merge', row(1, { answer: 'hold' }), 'stricter'],
    ['stop, both stopped', stop(1, '2'), 'agree'],
    ['stop, land says merge', stop(1, '2', merged), 'unsafe'],
    ['stop at a removed step, land says merge', stop(1, '3', merged), 'dropped'],
    ['promotion stop, land says merge', stop(1, '2.5-promotion', merged), 'dropped'],
    ['independence stop, land says merge', stop(1, '2.5', merged), 'unsafe'],
    ['stop, its gate passed and another did not', stop(1, '0'), 'masked'],
    ['step 4 stop, risk did not pass', stop(1, '4', { gates: [{ gate: 'claim', answer: 'pass' }, { gate: 'risk', answer: 'hold', code: 'risk' }] }), 'agree'],
    ['step 4 stop, claim and risk passed', stop(1, '4', { gates: [{ gate: 'claim', answer: 'pass' }, { gate: 'risk', answer: 'pass' }, { gate: 'ci', answer: 'wait', code: 'x' }] }), 'masked'],
    ['unreadable merge row', row(1, unreadable), 'blind'],
    ['unreadable stop', stop(1, '2', unreadable), 'blind'],
  ] as const)('%s', (_name, input, expected) => {
    expect(classifyRow(input)).toBe(expected);
  });
});

describe('report', () => {
  test('30 agreeing landings then one unsafe row restarts the streak', () => {
    agreeing(REQUIRED_STREAK);
    addStop(99);
    const unsafe = addStop(100, '2', { answer: 'merge', gate: null, gates: [{ gate: 'ci', answer: 'pass' }] });
    const got = report(dir);
    expect(got).toMatchObject({ met: false, streak: 0, last_unsafe: unsafe.id });
  });

  test('30 agreeing landings and one readable stop meet the condition', () => {
    agreeing(REQUIRED_STREAK);
    addStop(99);
    expect(report(dir)).toMatchObject({ met: true, streak: 30, stops: 1, open: [] });
  });

  test('the same without a stop does not', () => {
    agreeing(REQUIRED_STREAK);
    expect(report(dir)).toMatchObject({ met: false, streak: 30, stops: 0 });
  });

  test('29 landings do not', () => {
    agreeing(REQUIRED_STREAK - 1);
    addStop(99);
    expect(report(dir)).toMatchObject({ met: false, streak: 29 });
  });

  test('landings that are all blind never count', () => {
    for (let pr = 1; pr <= REQUIRED_STREAK; pr++) landing(pr, { answer: 'wait', gates: [{ gate: 'ci', answer: 'wait', code: 'unreadable' }] });
    addStop(99);
    expect(report(dir)).toMatchObject({ met: false, streak: 0, blind: 30 });
  });

  test('a landing with no merge row is blind', () => {
    agreeing(2);
    addStop(50);
    land(50);
    land(51);
    expect(report(dir)).toMatchObject({ streak: 2, blind: 2 });
  });

  test('a landing from before the first row, or not merged by the campaign, is not listed', () => {
    land(7);
    landing(1);
    appendRow(dir, row(2));
    land(2, 'human');
    expect(report(dir)).toMatchObject({ streak: 1, blind: 0 });
  });

  test('two merge events of one pull request count once', () => {
    landing(1);
    land(1);
    expect(report(dir)).toMatchObject({ streak: 1, blind: 0 });
  });

  test('a stricter landing counts once explained', () => {
    const written = landing(1, { answer: 'hold', gate: 'risk' });
    expect(report(dir)).toMatchObject({ streak: 0, open: [{ row: written.id, class: 'stricter' }] });
    appendExplanation(dir, written.id, 'owner said yes outside the queue', at(500));
    expect(report(dir)).toMatchObject({ streak: 1, open: [] });
  });

  test('an unexplained masked row blocks the condition until explained', () => {
    agreeing(REQUIRED_STREAK);
    const masked = addStop(99, '0');
    expect(report(dir)).toMatchObject({ met: false, streak: 30, open: [{ row: masked.id, class: 'masked' }] });
    appendExplanation(dir, masked.id, 'ci was also red', at(500));
    expect(report(dir)).toMatchObject({ met: true, open: [] });
  });

  test('a torn line is skipped, and the next row starts on its own line', () => {
    appendRow(dir, row(1));
    fs.appendFileSync(path.join(dir, LOG_FILE), '{"ts": "2027-01');
    appendRow(dir, row(2));
    expect(readShadowLog(dir).rows.map((r) => r.pr)).toEqual([1, 2]);
  });

  test('no log at all is not met', () => {
    expect(report(dir)).toMatchObject({ met: false, streak: 0, stops: 0 });
  });
});
