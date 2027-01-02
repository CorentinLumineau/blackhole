import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runRecord } from '../../campaign-record.ts';
import {
  addPendingDecision,
  askOrPark,
  decisionsResolve,
  decisionsMode,
  noteShownIds,
  PENDING_DECISIONS_FILE,
  pendingDecisionError,
  readPendingDecisions,
  retiredSleepModeWarning,
  resolvePendingDecision,
  wakeBatch,
  type PendingDecision,
} from './pending-decisions.ts';
import { readDecisions } from './record.ts';

const FIXTURE = path.resolve(import.meta.dir, '../../../fixtures/decision-parking/pending-decisions.example.json');
const dirs: string[] = [];
function campaign(config: Record<string, unknown> = { merge_mode: 'leave-open' }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-decisions-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  return dir;
}
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const NOW = new Date('2026-11-17T02:00:00.000Z');
const pending = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, PENDING_DECISIONS_FILE), 'utf-8')).decisions;

describe('resolve — recommended', () => {
  const rec = { decisions: { resolve: 'recommended' } };
  test('absent or any other value stays ask-user', () => {
    expect(decisionsResolve({})).toBe('ask-user');
    expect(decisionsResolve({ decisions: { resolve: 'yes' } })).toBe('ask-user');
    expect(askOrPark({ decisions: { resolve: 'ask-user' } })).toBe('park');
  });
  test('recommended takes the recommended option, except for owner-gated questions', () => {
    expect(askOrPark(rec)).toBe('recommended');
    expect(askOrPark(rec, { ownerGated: true })).toBe('park');
    expect(askOrPark({ decisions: { resolve: 'recommended', mode: 'ask' } }, { ownerGated: true })).toBe('ask');
  });
});

describe('askOrPark — the one choke point', () => {
  test('parks by default: absent config, absent block, invalid mode', () => {
    expect(askOrPark({})).toBe('park');
    expect(askOrPark(null)).toBe('park');
    expect(askOrPark({ decisions: { mode: 'park' } })).toBe('park');
    expect(askOrPark({ decisions: { mode: 'ASK' } })).toBe('park');
    expect(askOrPark({ decisions: 'ask' })).toBe('park');
  });

  test('asks only when decisions.mode is exactly "ask"', () => {
    expect(askOrPark({ decisions: { mode: 'ask' } })).toBe('ask');
    expect(decisionsMode({ decisions: { mode: 'ask' } })).toBe('ask');
  });

  test('a retired sleep_mode block is ignored either way: it neither parks nor asks', () => {
    expect(askOrPark({ decisions: { mode: 'ask' }, sleep_mode: { enabled: true } })).toBe('ask');
    expect(askOrPark({ sleep_mode: { enabled: false } })).toBe('park');
  });
});

describe('retiredSleepModeWarning', () => {
  test('warns on any sleep_mode block, never throws, and is silent without one', () => {
    const line = 'config.json sleep_mode is retired and ignored (ADR-059 amendment): remove it; an unattended start passes --unattended';
    expect(retiredSleepModeWarning({ sleep_mode: { enabled: true, since: '2026-11-17T02:00:00.000Z' } })).toBe(line);
    expect(retiredSleepModeWarning({ sleep_mode: 'garbage' })).toBe(line);
    expect(retiredSleepModeWarning({ sleep_mode: null })).toBe(line);
    expect(retiredSleepModeWarning({ decisions: { mode: 'park' } })).toBeNull();
    expect(retiredSleepModeWarning(null)).toBeNull();
    expect(retiredSleepModeWarning('x')).toBeNull();
  });
});

describe('pending-decision schema', () => {
  test('the committed fixture is valid and reads back in order', () => {
    const dir = campaign();
    fs.copyFileSync(FIXTURE, path.join(dir, PENDING_DECISIONS_FILE));
    const file = readPendingDecisions(dir);
    expect(file.decisions.map((d) => d.id)).toEqual(['PD-1', 'PD-2']);
    expect(file.next_id).toBe(3);
  });

  test('the next id stays above every id this clone told, with or without a file', () => {
    const dir = campaign();
    noteShownIds(dir, [{ id: 'PD-7', question: 'merge PR 9?' }, { id: 'nonsense', question: 'x' }]);
    expect(readPendingDecisions(dir)).toEqual({ next_id: 8, decisions: [] });
    fs.copyFileSync(FIXTURE, path.join(dir, PENDING_DECISIONS_FILE));
    expect(readPendingDecisions(dir).next_id).toBe(8);
  });

  test('rejects too few or too many options and an out-of-range recommendation', () => {
    const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf-8')).decisions[0] as PendingDecision;
    expect(pendingDecisionError(base)).toBeNull();
    expect(pendingDecisionError({ ...base, options: [{ label: 'Only' }] })).toContain('2 to 4 options');
    const five = Array.from({ length: 5 }, (_, i) => ({ label: `O${i}` }));
    expect(pendingDecisionError({ ...base, options: five })).toContain('2 to 4 options');
    expect(pendingDecisionError({ ...base, recommended: 2 })).toContain('recommends no listed option');
    expect(pendingDecisionError({ ...base, blocks: [0] })).toContain('invalid blocks');
    expect(pendingDecisionError({ ...base, options: [{ label: 'Same' }, { label: 'Same ' }] })).toContain('duplicate option labels');
  });

  test('a malformed file throws instead of reading as empty', () => {
    const dir = campaign();
    fs.writeFileSync(path.join(dir, PENDING_DECISIONS_FILE), JSON.stringify({ decisions: [{ id: 'PD-1' }] }));
    expect(() => readPendingDecisions(dir)).toThrow('has no question');
  });

  const EMPTY = { next_id: 1, decisions: [] };
  const q = { question: 'Q?', options: [{ label: 'A' }, { label: 'B' }], recommended: 0, blocks: [1], created_at: NOW.toISOString() };

  test('the same question parked twice merges its blocks and keeps its id', () => {
    const first = addPendingDecision(EMPTY, q);
    const again = addPendingDecision(first.file, { ...q, blocks: [1, 2] });
    expect(again.file.decisions).toHaveLength(1);
    expect(again.decision).toMatchObject({ id: 'PD-1', blocks: [1, 2] });
  });

  test('re-parking with new evidence replaces stored evidence while keeping id, created_at, and merged blocks/body_hashes', () => {
    const later = '2026-11-18T06:00:00.000Z';
    const first = addPendingDecision(EMPTY, { ...q, evidence: 'session A (stale)', body_hashes: { '1': 'hash-1' } });
    const updated = addPendingDecision(first.file, {
      ...q,
      blocks: [2],
      body_hashes: { '2': 'hash-2' },
      evidence: 'session B (live)',
      created_at: later,
    });
    expect(updated.file.decisions).toHaveLength(1);
    expect(updated.decision).toMatchObject({
      id: 'PD-1',
      created_at: NOW.toISOString(),
      evidence: 'session B (live)',
      blocks: [1, 2],
      body_hashes: { '1': 'hash-1', '2': 'hash-2' },
    });
    // Also works when the initial entry had no evidence.
    const bare = addPendingDecision(EMPTY, q);
    const added = addPendingDecision(bare.file, { ...q, evidence: 'fresh detail', created_at: later });
    expect(added.decision).toMatchObject({ id: 'PD-1', created_at: NOW.toISOString(), evidence: 'fresh detail' });
  });

  test('re-parking with no evidence (or blank evidence) keeps the stored evidence', () => {
    const later = '2026-11-18T06:00:00.000Z';
    const first = addPendingDecision(EMPTY, { ...q, evidence: 'original detail', body_hashes: { '1': 'hash-1' } });
    const withoutEvidence = addPendingDecision(first.file, { ...q, blocks: [2], body_hashes: { '2': 'hash-2' }, created_at: later });
    expect(withoutEvidence.decision).toMatchObject({
      id: 'PD-1',
      created_at: NOW.toISOString(),
      evidence: 'original detail',
      blocks: [1, 2],
      body_hashes: { '1': 'hash-1', '2': 'hash-2' },
    });
    const blankEvidence = addPendingDecision(withoutEvidence.file, { ...q, evidence: '   ', created_at: later });
    expect(blankEvidence.decision.evidence).toBe('original detail');
  });

  test('the same question re-parked with different options is refused, not silently narrowed', () => {
    const first = addPendingDecision(EMPTY, q);
    expect(() => addPendingDecision(first.file, { ...q, evidence: 'new detail', options: [{ label: 'A' }, { label: 'C' }] })).toThrow(
      'PD-1 already parks "Q?" with options A, B',
    );
  });

  test('re-parking a duplicate question validates schema for blocks, recommended, created_at, and merged state', () => {
    const first = addPendingDecision(EMPTY, q);
    for (const badBlocks of [[0], [-5], [1.5], [Number.NaN], [0, -5, 1.5], [2, 0]]) {
      expect(() => addPendingDecision(first.file, { ...q, blocks: badBlocks })).toThrow('The decision PD-1 has invalid blocks.');
    }
    expect(() => addPendingDecision(first.file, { ...q, blocks: null as unknown as number[] })).toThrow(
      'The decision PD-1 has invalid blocks.',
    );
    for (const badRec of [-1, 2, 0.5, Number.NaN]) {
      expect(() => addPendingDecision(first.file, { ...q, recommended: badRec })).toThrow(
        'The decision PD-1 recommends no listed option.',
      );
    }
    expect(() => addPendingDecision(first.file, { ...q, created_at: 'not-a-date' })).toThrow(
      'The decision PD-1 has no created_at.',
    );
    // Corrupt pre-existing twin is also caught when validating merged.
    const corruptFile = { next_id: 2, decisions: [{ ...first.decision, blocks: [0] }] };
    expect(() => addPendingDecision(corruptFile, { ...q, blocks: [2] })).toThrow('The decision PD-1 has invalid blocks.');
    // Valid merge still works and leaves original file untouched.
    const validMerge = addPendingDecision(first.file, { ...q, blocks: [1, 2, 3] });
    expect(validMerge.file.decisions).toHaveLength(1);
    expect(validMerge.decision).toMatchObject({ id: 'PD-1', blocks: [1, 2, 3] });
    expect(pendingDecisionError(validMerge.decision)).toBeNull();
  });

  test('ids never repeat, even after every decision is answered', () => {
    const one = addPendingDecision(EMPTY, q);
    const cleared = resolvePendingDecision(one.file, 'PD-1');
    expect(cleared.file).toEqual({ next_id: 2, decisions: [] });
    expect(addPendingDecision(cleared.file, { ...q, question: 'Other?' }).decision.id).toBe('PD-2');
  });
});

describe('wakeBatch — one round, most-blocking first, four per card', () => {
  test('sorts by blocked-item count and chunks into cards of at most four', () => {
    let file = { next_id: 1, decisions: [] as PendingDecision[] };
    for (let i = 1; i <= 6; i++) {
      file = addPendingDecision(file, {
        question: `Q${i}?`, options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0,
        blocks: Array.from({ length: i % 3 }, (_, k) => i * 10 + k), created_at: `2026-11-16T0${i}:00:00.000Z`,
      }).file;
    }
    const batch = wakeBatch(file.decisions);
    expect(batch.total).toBe(6);
    expect(batch.cards.map((c) => c.length)).toEqual([4, 2]);
    expect(batch.cards.flat().map((q) => q.waiting_items)).toEqual([2, 2, 1, 1, 0, 0]);
    expect(batch.cards[0].map((q) => q.question)).toEqual(['Q2?', 'Q5?', 'Q1?', 'Q4?']);
    expect(batch.blocked_items).toEqual([10, 20, 21, 40, 50, 51]);
  });

  test('nothing parked ⇒ no cards', () => {
    expect(wakeBatch([])).toEqual({ total: 0, blocked_items: [], cards: [] });
  });

  test('a question whose blocked issue already merged or closed names it in landed', () => {
    const { file } = addPendingDecision({ next_id: 1, decisions: [] }, {
      question: 'Move or keep #6960?', options: [{ label: 'Move' }, { label: 'Keep' }], recommended: 0,
      blocks: [6960, 6961, 6962], created_at: '2026-12-08T10:00:00.000Z',
    });
    const issues = { '6960': { status: 'merged', pr: 6992 }, '6961': { status: 'closed' }, '6962': { status: 'ready' } };
    const [question] = wakeBatch(file.decisions, issues).cards.flat();
    expect(question.landed).toEqual([{ issue: 6960, status: 'merged', pr: 6992 }, { issue: 6961, status: 'closed', pr: null }]);
    expect(wakeBatch(file.decisions).cards.flat()[0]).not.toHaveProperty('landed');
    expect(wakeBatch(file.decisions, { '6962': { status: 'ready' } }).cards.flat()[0]).not.toHaveProperty('landed');
  });
});

describe('campaign-record park / decide / resolve', () => {
  test('park writes through the state guard, decide prints the batch, resolve records the answer', () => {
    const dir = campaign();
    const flags = ['--campaign-dir', dir];
    expect(
      runRecord(['park', '--question', 'Approve the plan for #12?', '--options', 'Approve: implement as planned|Rework',
        '--recommended', 'Approve', '--refs', '12,14', '--gate', 'plan-approval', '--evidence', 'Plan PR body', ...flags], NOW),
    ).toBe('Parked PD-1: Approve the plan for #12? (blocks #12, #14; 1 waiting)');
    expect(pending(dir)[0]).toEqual({
      id: 'PD-1', question: 'Approve the plan for #12?',
      options: [{ label: 'Approve', consequence: 'implement as planned' }, { label: 'Rework' }],
      recommended: 0, evidence: 'Plan PR body', blocks: [12, 14], gate: 'plan-approval', created_at: NOW.toISOString(),
    });
    runRecord(['park', '--question', 'Split #30?', '--options', 'Yes|No', '--recommended', 'No', ...flags], NOW);

    expect(runRecord(['ask', ...flags], NOW)).toBe('park');
    const configBefore = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
    const batch = JSON.parse(runRecord(['decide', ...flags], NOW));
    // The round is the answer channel: it leaves parking as it was.
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(configBefore);
    expect(runRecord(['ask', ...flags], NOW)).toBe('park');
    expect(Object.keys(batch)).toEqual(['report', 'total', 'blocked_items', 'cards']);
    expect(batch.report).toContain('- Decisions waiting for you: 2, asked next.');
    expect(batch.total).toBe(2);
    expect(batch.cards[0].map((q: PendingDecision) => q.id)).toEqual(['PD-1', 'PD-2']);

    expect(runRecord(['resolve', '--id', 'PD-1', '--answer', 'Approve', ...flags], NOW)).toBe(
      'Resolved PD-1 → Approve. Unblock #12, #14 (1 still pending)',
    );
    expect(pending(dir).map((d: PendingDecision) => d.id)).toEqual(['PD-2']);
    expect(readDecisions(dir)).toEqual([{ date: '2026-11-17', text: 'Approve the plan for #12? → Approve', evidence: 'Plan PR body', id: 'PD-1', answer: 'Approve', refs: [12, 14], releases: [] }]);

    runRecord(['resolve', '--id', 'PD-2', '--answer', 'No', ...flags], NOW);
    expect(pending(dir)).toEqual([]);
    expect(fs.readdirSync(path.join(dir, 'archive')).some((f) => f.startsWith('pending-decisions-'))).toBe(true);
    // A late answer to the old PD-1 cannot hit the next parked question.
    expect(runRecord(['park', '--question', 'New?', '--options', 'Yes|No', '--recommended', 'Yes', ...flags], NOW)).toContain('Parked PD-3');
    expect(() => runRecord(['resolve', '--id', 'PD-1', '--answer', 'Approve', ...flags], NOW)).toThrow('No pending decision PD-1');
  });

  test('re-parking the same question updates stored evidence and keeps it when omitted', () => {
    const dir = campaign();
    const base = [
      'park', '--gate', 'peers',
      '--question', 'Another campaign may be running: stop, join, or take over?',
      '--options', 'Stop|Join|Take over', '--recommended', 'Take over',
      '--campaign-dir', dir,
    ];
    const later = new Date('2026-11-18T08:00:00.000Z');
    runRecord([...base, '--evidence', 'peer 1 (2026-11-17); join: none'], NOW);
    runRecord([...base, '--evidence', 'peer 2 (2026-11-18); join: mgr-2'], later);
    expect(pending(dir)).toEqual([
      expect.objectContaining({
        id: 'PD-1',
        created_at: NOW.toISOString(),
        evidence: 'peer 2 (2026-11-18); join: mgr-2',
      }),
    ]);
    runRecord(base, new Date('2026-11-19T08:00:00.000Z'));
    expect(pending(dir)[0]).toMatchObject({
      id: 'PD-1',
      created_at: NOW.toISOString(),
      evidence: 'peer 2 (2026-11-18); join: mgr-2',
    });
  });

  test('park refuses a recommendation that is not one of the options, and writes nothing', () => {
    const dir = campaign();
    expect(() =>
      runRecord(['park', '--question', 'Q?', '--options', 'A|B', '--recommended', 'C', '--campaign-dir', dir], NOW),
    ).toThrow('--recommended must name one of the options');
    expect(fs.existsSync(path.join(dir, PENDING_DECISIONS_FILE))).toBe(false);
  });

  test('resolve refuses an unknown id', () => {
    const dir = campaign();
    expect(() => runRecord(['resolve', '--id', 'PD-9', '--answer', 'x', '--campaign-dir', dir], NOW)).toThrow('No pending decision PD-9');
  });

  test('park and resolve preserve unknown row fields on unrelated rows in both stores', () => {
    const dir = campaign();
    const unrelatedPending = {
      id: 'PD-1',
      question: 'Keep my extra fields?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
      blocks: [99],
      created_at: NOW.toISOString(),
      future_key: 1,
      nested_meta: { tag: 'v2' },
    };
    const targetPending = {
      id: 'PD-2',
      question: 'Resolve this one?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
      blocks: [100],
      created_at: NOW.toISOString(),
    };
    fs.writeFileSync(
      path.join(dir, PENDING_DECISIONS_FILE),
      JSON.stringify({ next_id: 3, decisions: [unrelatedPending, targetPending] }, null, 2),
    );
    const existingOwner = {
      date: '2026-12-01',
      text: 'Existing ruling',
      concept_approval: { issue: 1402, body_hash: 'hash-1402' },
      future_key: 1,
    };
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [existingOwner] }, null, 2));

    runRecord(['park', '--question', 'New question?', '--options', 'A|B', '--recommended', 'A', '--campaign-dir', dir], NOW);
    expect(pending(dir)[0]).toEqual(unrelatedPending);

    runRecord(['resolve', '--id', 'PD-2', '--answer', 'Yes', '--campaign-dir', dir], NOW);
    expect(pending(dir)[0]).toEqual(unrelatedPending);

    const ownerWritten = JSON.parse(fs.readFileSync(path.join(dir, 'owner-decisions.json'), 'utf-8'));
    expect(ownerWritten.decisions[0]).toEqual(existingOwner);
  });
});

describe('campaign-record --json-in', () => {
  const parkJson = {
    question: 'Approve the plan for #12?',
    options: [{ label: 'Approve', consequence: 'implement as planned' }, { label: 'Rework' }],
    recommended: 'Rework',
    refs: [12, 14],
    gate: 'plan-approval',
    evidence: 'Plan PR body',
  };
  const writeInput = (dir: string, value: unknown): string => {
    const file = path.join(dir, 'in.json');
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  const snapshot = (dir: string) =>
    ['pending-decisions.json', 'owner-decisions.json'].map((f) => {
      const p = path.join(dir, f);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null;
    });

  test('park prints the created row as JSON and matches the flag form byte for byte', () => {
    const jsonDir = campaign();
    const flagDir = campaign();
    const out = JSON.parse(runRecord(['park', '--json-in', writeInput(jsonDir, parkJson), '--campaign-dir', jsonDir], NOW));
    expect(out).toMatchObject({ id: 'PD-1', recommended: 1, blocks: [12, 14] });
    runRecord(['park', '--question', parkJson.question, '--options', 'Approve: implement as planned|Rework', '--recommended', 'Rework',
      '--refs', '12,14', '--gate', 'plan-approval', '--evidence', 'Plan PR body', '--campaign-dir', flagDir], NOW);
    expect(pending(jsonDir)).toEqual(pending(flagDir));
  });

  test('parking identical JSON again does not duplicate', () => {
    const dir = campaign();
    const file = writeInput(dir, parkJson);
    runRecord(['park', '--json-in', file, '--campaign-dir', dir], NOW);
    runRecord(['park', '--json-in', file, '--campaign-dir', dir], NOW);
    expect(pending(dir)).toHaveLength(1);
  });

  test('park and resolve read stdin through the injected reader', () => {
    const dir = campaign();
    const parked = JSON.parse(runRecord(['park', '--json-in', '-', '--campaign-dir', dir], NOW, undefined, undefined, () => JSON.stringify(parkJson)));
    expect(parked.id).toBe('PD-1');
    const record = JSON.parse(
      runRecord(['resolve', '--json-in', '-', '--campaign-dir', dir], NOW, undefined, undefined, () => JSON.stringify({ id: 'PD-1', answer: 'Rework' })),
    );
    expect(record).toMatchObject({ id: 'PD-1', answer: 'Rework', date: '2026-11-17', refs: [12, 14] });
  });

  test('resolve via --json-in returns the record and empties the pending list', () => {
    const dir = campaign();
    runRecord(['park', '--json-in', writeInput(dir, parkJson), '--campaign-dir', dir], NOW);
    const record = JSON.parse(runRecord(['resolve', '--json-in', writeInput(dir, { id: 'PD-1', answer: 'Approve', date: '2026-11-18' }), '--campaign-dir', dir], NOW));
    expect(record).toEqual({ date: '2026-11-18', text: 'Approve the plan for #12? → Approve', refs: [12, 14], evidence: 'Plan PR body', id: 'PD-1', answer: 'Approve', releases: [] });
    expect(pending(dir)).toEqual([]);
    expect(readDecisions(dir, true)).toHaveLength(1);
  });

  test('refuses before writing: invalid park JSON, unknown id, mixed flags', () => {
    const dir = campaign();
    expect(() => runRecord(['park', '--json-in', writeInput(dir, { ...parkJson, options: undefined }), '--campaign-dir', dir], NOW)).toThrow(/"options"/);
    expect(() => runRecord(['park', '--json-in', writeInput(dir, { ...parkJson, recommended: 'Nope' }), '--campaign-dir', dir], NOW)).toThrow(/recommended/);
    expect(snapshot(dir)).toEqual([null, null]);

    runRecord(['park', '--json-in', writeInput(dir, parkJson), '--campaign-dir', dir], NOW);
    const before = snapshot(dir);
    expect(() => runRecord(['resolve', '--json-in', writeInput(dir, { id: 'PD-9', answer: 'x' }), '--campaign-dir', dir], NOW)).toThrow(/No pending decision PD-9/);
    expect(() => runRecord(['park', '--json-in', writeInput(dir, parkJson), '--question', 'other', '--campaign-dir', dir], NOW)).toThrow(/remove --question/);
    expect(() => runRecord(['resolve', '--json-in', writeInput(dir, { id: 'PD-1', answer: 'x' }), '--answer', 'y', '--campaign-dir', dir], NOW)).toThrow(/remove --answer/);
    expect(snapshot(dir)).toEqual(before);
  });
});
