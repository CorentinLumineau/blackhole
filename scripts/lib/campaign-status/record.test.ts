import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runRecord } from '../../campaign-record.ts';
import { holdInForce } from '../hold-rulings.ts';
import { addDecision, addScopeEntry, isAffirmativeAnswer, isConceptRejection, readDecisions, readScopeEntries, scopeEntryFor } from './record.ts';
import type { OwnerDecision, ScopeEntry } from './types.ts';

const dirs: string[] = [];
function campaign(config: Record<string, unknown> = { repo: 'acme/widgets', merge_mode: 'leave-open' }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-record-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  return dir;
}
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const NOW = new Date('2026-11-13T09:00:00.000Z');
const config = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));

describe('addScopeEntry — the record says what holds now', () => {
  const filter: ScopeEntry = { kind: 'in', text: 'Open issues in milestone v1.0', set_at: '2026-11-10', filter: true };

  test('a new filter line replaces the old one', () => {
    const next = addScopeEntry([filter], { ...filter, text: 'Open issues labelled bug', set_at: '2026-11-12' });
    expect(next).toEqual([{ kind: 'in', text: 'Open issues labelled bug', set_at: '2026-11-12', filter: true }]);
  });

  test('an entry naming refs takes them from older entries, and drops an entry left empty', () => {
    const parked: ScopeEntry = { kind: 'parked', text: 'Export rework', set_at: '2026-11-11', refs: [12, 14] };
    const back = addScopeEntry([filter, parked], { kind: 'in', text: 'Export rework is back', set_at: '2026-11-12', refs: [12, 14] });
    expect(back.map((e) => e.kind)).toEqual(['in', 'in']);
    const partial = addScopeEntry([filter, parked], { kind: 'out', text: 'Not ours', set_at: '2026-11-12', refs: [14] });
    expect(partial[1]).toMatchObject({ kind: 'parked', refs: [12] });
    expect(scopeEntryFor(partial, 14)?.kind).toBe('out');
  });

  test('the same entry twice is recorded once', () => {
    const e: ScopeEntry = { kind: 'deferred', text: 'Docs pass', set_at: '2026-11-12' };
    expect(addScopeEntry(addScopeEntry([], e), e)).toHaveLength(1);
  });

  test('re-recording an entry with refs, or the filter line, on a later day keeps its place and its date', () => {
    const parked: ScopeEntry = { kind: 'parked', text: 'Export rework', set_at: '2026-11-11', refs: [12, 14] };
    const deferred: ScopeEntry = { kind: 'deferred', text: 'Docs pass', set_at: '2026-11-11' };
    const entries = [filter, parked, deferred];
    expect(addScopeEntry(entries, { ...parked, set_at: '2026-11-13' })).toEqual(entries);
    expect(addScopeEntry(entries, { ...filter, set_at: '2026-11-13' })).toEqual(entries);
  });
});

describe('readScopeEntries / readDecisions — malformed state is skipped, never guessed', () => {
  test('entries with an unknown kind, no text or a bad date are dropped', () => {
    const entries = readScopeEntries({
      campaign_scope: {
        entries: [
          { kind: 'in', text: 'ok', set_at: '2026-11-10' },
          { kind: 'maybe', text: 'x', set_at: '2026-11-10' },
          { kind: 'out', text: '', set_at: '2026-11-10' },
          { kind: 'out', text: 'y', set_at: 'yesterday' },
          { kind: 'parked', text: 'z', set_at: '2026-11-10', refs: [3, 'x', -1, 3] },
        ],
      },
    });
    expect(entries).toEqual([
      { kind: 'in', text: 'ok', set_at: '2026-11-10' },
      { kind: 'parked', text: 'z', set_at: '2026-11-10', refs: [3] },
    ]);
    expect(readScopeEntries({})).toEqual([]);
  });
});

describe('campaign-record CLI', () => {
  test('scope writes config.json campaign_scope and keeps every other field', () => {
    const dir = campaign();
    runRecord(['scope', '--kind', 'in', '--text', 'Open issues in milestone v1.0', '--filter', '--campaign-dir', dir], NOW);
    runRecord(['scope', '--kind', 'blocked-upstream', '--text', 'Waits on the vendor API', '--refs', '#7', '--reason', 'vendor ticket open', '--campaign-dir', dir], NOW);
    const c = config(dir);
    expect(c.repo).toBe('acme/widgets');
    expect(c.merge_mode).toBe('leave-open');
    expect(c.campaign_scope.entries).toEqual([
      { kind: 'in', text: 'Open issues in milestone v1.0', set_at: '2026-11-13', filter: true },
      { kind: 'blocked_upstream', text: 'Waits on the vendor API', set_at: '2026-11-13', reason: 'vendor ticket open', refs: [7] },
    ]);
  });

  test('re-running the same command changes nothing (idempotent)', () => {
    const dir = campaign();
    const args = ['scope', '--kind', 'parked', '--text', 'Theme work', '--refs', '4', '--campaign-dir', dir];
    runRecord(args, NOW);
    const once = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
    runRecord(args, NOW);
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(once);
  });

  test('re-running a refs entry and the filter line after other entries, on a later day, leaves the file unchanged', () => {
    const dir = campaign();
    const filterArgs = ['scope', '--kind', 'in', '--text', 'Open issues in milestone v1.0', '--filter', '--campaign-dir', dir];
    const parkedArgs = ['scope', '--kind', 'parked', '--text', 'Theme work', '--refs', '4,5', '--reason', 'needs a design', '--campaign-dir', dir];
    runRecord(filterArgs, NOW);
    runRecord(parkedArgs, NOW);
    runRecord(['scope', '--kind', 'deferred', '--text', 'Docs pass', '--campaign-dir', dir], NOW);
    const once = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
    const later = new Date('2026-11-20T09:00:00.000Z');
    runRecord(parkedArgs, later);
    runRecord(filterArgs, later);
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(once);
  });

  test('decision appends to owner-decisions.json with today as the default date', () => {
    const dir = campaign();
    runRecord(['decision', '--text', 'Merge the dependency bumps first', '--campaign-dir', dir], NOW);
    runRecord(['decision', '--text', 'Park the theme work', '--refs', '4', '--date', '2026-11-12', '--campaign-dir', dir], NOW);
    runRecord(['decision', '--text', 'Park the theme work', '--refs', '4', '--date', '2026-11-12', '--campaign-dir', dir], NOW);
    expect(readDecisions(dir)).toEqual([
      { date: '2026-11-13', text: 'Merge the dependency bumps first' },
      { date: '2026-11-12', text: 'Park the theme work', refs: [4], releases: [] },
    ]);
  });

  test('resolve records the PD id and the bare answer; a row without them still reads', () => {
    const dir = campaign();
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [{ date: '2026-11-01', text: 'Old question → yes' }] }));
    runRecord(['park', '--question', 'Ship PR 9?', '--options', 'Approve|Hold', '--recommended', 'Approve', '--refs', '9', '--campaign-dir', dir], NOW);
    runRecord(['resolve', '--id', 'PD-1', '--answer', 'Approve', '--campaign-dir', dir], NOW);
    const rows = readDecisions(dir);
    expect(rows.find((d) => d.id === 'PD-1')).toEqual({ date: '2026-11-13', text: 'Ship PR 9? → Approve', refs: [9], id: 'PD-1', answer: 'Approve', evidence: '', releases: [] });
    expect(rows.find((d) => d.text === 'Old question → yes')).toEqual({ date: '2026-11-01', text: 'Old question → yes' });
  });

  test('resolve keeps id and answer on earlier rows', () => {
    const dir = campaign();
    const earlier = [
      { date: '2026-11-01', text: 'First → Approve', id: 'PD-1', answer: 'Approve' },
      { date: '2026-11-02', text: 'Second → Hold', refs: [3], id: 'PD-2', answer: 'Hold' },
      { date: '2026-11-03', text: 'Third → yes', id: 'PD-3', answer: 'yes', note: 'kept verbatim' },
    ];
    const file = path.join(dir, 'owner-decisions.json');
    fs.writeFileSync(file, JSON.stringify({ decisions: earlier }));
    runRecord(['park', '--question', 'Ship PR 9?', '--options', 'Approve|Hold', '--recommended', 'Approve', '--refs', '9', '--campaign-dir', dir], NOW);
    const parked = JSON.parse(fs.readFileSync(path.join(dir, 'pending-decisions.json'), 'utf-8'));
    const newId = (Array.isArray(parked) ? parked : parked.decisions ?? parked.pending)[0].id as string;
    runRecord(['resolve', '--id', newId, '--answer', 'Approve', '--campaign-dir', dir], NOW);
    expect(readDecisions(dir).slice(0, 3)).toEqual(earlier);
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')).decisions;
    expect(raw.slice(0, 3)).toEqual(earlier);
    expect(raw[3]).toMatchObject({ id: newId, answer: 'Approve' });
  });

  test('answer matchers: rejection and approval are disjoint', () => {
    expect(isConceptRejection('Hold for now')).toBe(true);
    expect(isAffirmativeAnswer('Approve')).toBe(true);
    expect(isAffirmativeAnswer('yes, go')).toBe(true);
    expect(isAffirmativeAnswer('no')).toBe(false);
    expect(isAffirmativeAnswer('Hold')).toBe(false);
    expect(isAffirmativeAnswer('maybe later')).toBe(false);
  });

  test('bad input throws and writes nothing', () => {
    const dir = campaign();
    const before = fs.readFileSync(path.join(dir, 'config.json'), 'utf-8');
    expect(() => runRecord(['scope', '--kind', 'maybe', '--text', 'x', '--campaign-dir', dir], NOW)).toThrow(/--kind must be one of/);
    expect(() => runRecord(['scope', '--kind', 'out', '--campaign-dir', dir], NOW)).toThrow(/--text is required/);
    expect(() => runRecord(['scope', '--kind', 'out', '--text', 'x', '--filter', '--campaign-dir', dir], NOW)).toThrow(/--filter/);
    expect(() => runRecord(['scope', '--kind', 'out', '--text', 'x', '--refs', 'a', '--campaign-dir', dir], NOW)).toThrow(/--refs/);
    expect(() => runRecord(['decision', '--text', 'x', '--date', '13/11', '--campaign-dir', dir], NOW)).toThrow(/YYYY-MM-DD/);
    expect(() => runRecord(['note', '--campaign-dir', dir], NOW)).toThrow(/Unknown subcommand/);
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).toBe(before);
    expect(fs.existsSync(path.join(dir, 'owner-decisions.json'))).toBe(false);
  });

  test('a decisions file it cannot read is refused, not overwritten', () => {
    const dir = campaign();
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), '{"decisions": "oops"}');
    expect(() => runRecord(['decision', '--text', 'x', '--campaign-dir', dir], NOW)).toThrow(/no "decisions" array/);
    expect(fs.readFileSync(path.join(dir, 'owner-decisions.json'), 'utf-8')).toBe('{"decisions": "oops"}');
    expect(readDecisions(dir)).toEqual([]);
  });

  test.each([
    ['a date with a time', { date: '2026-12-22T10:00', text: 'Hold the release' }, /decision 2 has no valid "date" \(YYYY-MM-DD\) or "text"/],
    ['no text', { date: '2026-12-22', text: ' ' }, /decision 2 has no valid "date"/],
    ['a row that is not an object', null, /decision 2 has no valid "date"/],
    ['a ref that is not an issue number', { date: '2026-12-22', text: 'Hold', refs: [4, '#5'] }, /decision 2 has "refs" that are not issue numbers/],
  ])('a decision row with %s is refused by the writer, not erased', (_name, row, message) => {
    const dir = campaign();
    const file = path.join(dir, 'owner-decisions.json');
    const before = JSON.stringify({ decisions: [{ date: '2026-11-01', text: 'First' }, row] });
    fs.writeFileSync(file, before);
    expect(() => runRecord(['decision', '--text', 'x', '--campaign-dir', dir], NOW)).toThrow(message);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
    expect(readDecisions(dir)[0]).toEqual({ date: '2026-11-01', text: 'First' });
  });

  test('decision preserves unknown row fields and nested concept_approval fields', () => {
    const dir = campaign();
    const existing = {
      date: '2026-12-01',
      text: 'Approve concept #1402 → Approve',
      refs: [1402],
      concept_approval: { issue: 1402, body_hash: 'abc123', extra_nested: 'keep' },
      future_key: 1,
    };
    fs.writeFileSync(path.join(dir, 'owner-decisions.json'), JSON.stringify({ decisions: [existing] }, null, 2));

    runRecord(['decision', '--text', 'Another owner ruling', '--campaign-dir', dir], NOW);

    const written = JSON.parse(fs.readFileSync(path.join(dir, 'owner-decisions.json'), 'utf-8'));
    expect(written.decisions).toHaveLength(2);
    expect(written.decisions[0]).toEqual(existing);
  });
});

describe('addDecision — refs and cross-ref hold release (#3508)', () => {
  test('same-day non-hold decisions with identical text and different refs are both recorded, and repeats are idempotent', () => {
    const first: OwnerDecision = { date: '2026-12-18', text: 'Defer to v2', refs: [10] };
    const second: OwnerDecision = { date: '2026-12-18', text: 'Defer to v2', refs: [20] };
    const afterFirst = addDecision([], first);
    const afterSecond = addDecision(afterFirst, second);

    expect(afterSecond).toHaveLength(2);
    expect(afterSecond.map((d) => d.refs)).toEqual([[10], [20]]);
    expect(addDecision(afterSecond, first)).toBe(afterSecond);
    expect(addDecision(afterSecond, second)).toBe(afterSecond);
  });

  test('same-day non-hold decisions distinguish ref-less rows from ref-scoped rows, and cover subset refs', () => {
    const general: OwnerDecision = { date: '2026-12-18', text: 'Defer to v2' };
    const emptyRefs: OwnerDecision = { date: '2026-12-18', text: 'Defer to v2', refs: [] };
    const scoped: OwnerDecision = { date: '2026-12-18', text: 'Defer to v2', refs: [10] };
    const wider: OwnerDecision = { date: '2026-12-18', text: 'Defer to v2', refs: [10, 20] };

    // Ref-less then ref-scoped
    const generalThenScoped = addDecision(addDecision([], general), scoped);
    expect(generalThenScoped).toHaveLength(2);
    expect(addDecision(generalThenScoped, general)).toBe(generalThenScoped);
    expect(addDecision(generalThenScoped, emptyRefs)).toBe(generalThenScoped);

    // Ref-scoped then ref-less
    const scopedThenGeneral = addDecision(addDecision([], scoped), general);
    expect(scopedThenGeneral).toHaveLength(2);
    expect(addDecision(scopedThenGeneral, general)).toBe(scopedThenGeneral);

    // Partial overlap records the wider row; subset / reordered refs are already covered
    const expanded = addDecision(addDecision([], scoped), wider);
    expect(expanded).toHaveLength(2);
    expect(addDecision(expanded, { date: '2026-12-18', text: 'Defer to v2', refs: [20] })).toBe(expanded);
    expect(addDecision(expanded, { date: '2026-12-18', text: 'Defer to v2', refs: [20, 10] })).toBe(expanded);
  });

  test('same-day non-hold decision re-records to release a cross-ref hold added since, then stays idempotent', () => {
    const goIssue: OwnerDecision = { date: '2026-12-18', text: 'go', refs: [7], answer: 'go' };
    const holdPr: OwnerDecision = { date: '2026-12-18', text: 'hold', refs: [50], answer: 'hold' };

    const initial = addDecision([], goIssue);
    const held = addDecision(initial, holdPr);
    expect(holdInForce(held, [7, 50])).toBe(held[1]);

    const released = addDecision(held, goIssue);
    expect(released).toHaveLength(3);
    expect(released[2]?.releases).toHaveLength(1);
    expect(holdInForce(released, [7, 50])).toBeUndefined();

    // Repeating after the release is stamped is idempotent
    expect(addDecision(released, goIssue)).toBe(released);
  });
});
