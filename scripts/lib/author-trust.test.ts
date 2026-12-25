import { describe, expect, test } from 'bun:test';
import { acceptanceOf, asHeld, awaitsAcceptance, INGEST_NOTE, isAcceptComment, isOutsidePr, isTrustedAuthor, OUTSIDE_AUTHOR, OUTSIDE_AUTHOR_NO_LABEL, readTrustedAuthors, TEXT_CHANGED, textDigest, withAssociations, withoutHold, withoutText } from './author-trust.ts';
import type { ForgeIssue, ForgePr } from './forge-adapter/types.ts';

const trusted = readTrustedAuthors({ trusted_authors: ['Helper[bot]'] });
const issue = (extra: Partial<ForgeIssue> = {}): ForgeIssue => ({ number: 1, title: 'Add export', body: 'As CSV.', labels: [], milestone: null, state: 'OPEN', author: { login: 'someone' }, authorAssociation: 'NONE', ...extra });
const READY = [{ name: 'ready' }];

describe('isTrustedAuthor', () => {
  test.each([
    ['the owner', { author: { login: 'a' }, authorAssociation: 'OWNER' }, true],
    ['a member', { author: { login: 'a' }, authorAssociation: 'MEMBER' }, true],
    ['a collaborator, in any case', { author: { login: 'a' }, authorAssociation: 'collaborator' }, true],
    ['a contributor', { author: { login: 'a' }, authorAssociation: 'CONTRIBUTOR' }, false],
    ['an outside account', { author: { login: 'a' }, authorAssociation: 'NONE' }, false],
    ['a listed bot', { author: { login: 'helper[bot]' }, authorAssociation: 'NONE' }, true],
    ['a listed bot with no association', { author: { login: 'helper[bot]' } }, true],
    ['a bot that is not listed', { author: { login: 'other[bot]' }, authorAssociation: 'NONE' }, false],
    ['a person with the name of a listed bot', { author: { login: 'helper' }, authorAssociation: 'NONE' }, false],
    ['a missing association', { author: { login: 'a' } }, false],
    ['an empty association', { author: { login: 'a' }, authorAssociation: '' }, false],
    ['no author data at all', {}, false],
  ])('%s', (_name, row, expected) => expect(isTrustedAuthor(row, trusted)).toBe(expected));
});

test('trusted_authors is a list of logins or refused', () => {
  expect(readTrustedAuthors({}).size).toBe(0);
  for (const bad of ['helper[bot]', [1], [''], {}]) expect(() => readTrustedAuthors({ trusted_authors: bad })).toThrow('trusted_authors');
});

test('only a pull request from a fork by an author who is not trusted is an outside one', () => {
  const pr = (extra: Partial<ForgePr>): ForgePr => ({ number: 1, title: '', body: '', headRefName: 'b', state: 'OPEN', mergedAt: null, ...extra });
  expect(isOutsidePr(pr({ headRepoIsFork: true }))).toBe(true);
  expect(isOutsidePr(pr({ headRepoIsFork: true, authorAssociation: 'MEMBER' }))).toBe(false);
  expect(isOutsidePr(pr({ headRepoIsFork: true, author: { login: 'helper[bot]' } }), trusted)).toBe(false);
  expect(isOutsidePr(pr({ headRepoIsFork: false, authorAssociation: 'NONE' }))).toBe(false);
});

describe('acceptanceOf', () => {
  const rules = { trusted, labelAccepts: true };

  const text = textDigest(issue());
  const changed = issue({ body: 'As PDF.' });
  const newText = textDigest(changed);

  test('the label accepts the text it was put on, and that acceptance outlives the label', () => {
    expect(acceptanceOf(issue(), undefined, rules)).toEqual({ held: true, note: OUTSIDE_AUTHOR, waiting_text: text });
    for (const seen of [undefined, { waiting_text: text, labels: ['bug'] }]) {
      expect(acceptanceOf(issue({ labels: READY }), seen, rules)).toEqual({ held: false, accepted_text: text });
    }
    expect(acceptanceOf(issue(), { accepted_text: text }, rules)).toEqual({ held: false, accepted_text: text });
  });

  test('a text changed beside or after the label waits, until the label was off for one sync and is back', () => {
    const labelled = { ...changed, labels: READY };
    const again = { held: true, note: TEXT_CHANGED, waiting_text: newText } as const;
    expect(acceptanceOf(labelled, { accepted_text: text, labels: ['ready'] }, rules)).toEqual(again);
    expect(acceptanceOf(labelled, { waiting_text: text, labels: [] }, rules)).toEqual(again);
    expect(acceptanceOf(labelled, { waiting_text: newText, labels: ['ready'] }, rules)).toEqual(again);
    expect(acceptanceOf(changed, { accepted_text: text, waiting_text: newText, labels: ['ready'] }, rules)).toEqual({ held: true, note: OUTSIDE_AUTHOR, waiting_text: newText });
    expect(acceptanceOf(labelled, { accepted_text: text, waiting_text: newText, labels: [] }, rules)).toEqual({ held: false, accepted_text: newText });
  });

  test('a label accepts nothing where an author may set it', () => {
    expect(acceptanceOf(issue({ labels: READY }), undefined, { trusted, labelAccepts: false })).toEqual({ held: true, note: OUTSIDE_AUTHOR_NO_LABEL, waiting_text: text });
  });

  test('a closed issue is not judged, unless it was waiting', () => {
    const row = issue({ state: 'CLOSED', authorAssociation: undefined });
    expect(acceptanceOf(row, { status: 'in-flight' }, rules)).toEqual({ held: false });
    expect(acceptanceOf(row, { status: 'blocked', awaiting_acceptance: true }, rules)).toMatchObject({ held: true });
  });

  test('a trusted author needs no acceptance', () => {
    expect(acceptanceOf(issue({ authorAssociation: 'OWNER' }), { accepted_text: 'x' }, rules)).toEqual({ held: false });
  });
});

test('the digest ignores a scored Pareto line and spacing, and nothing else', () => {
  const plain = textDigest(issue());
  expect(textDigest(issue({ body: 'As CSV.\r\n\r\nPareto: gain=6 effort=3 priority=48' }))).toBe(plain);
  expect(textDigest(issue({ body: 'As CSV.\n\nPareto: do this first' }))).not.toBe(plain);
  expect(textDigest(issue({ body: 'As CSV.\n\nPareto rationale: do this first' }))).not.toBe(plain);
  expect(textDigest(issue({ title: 'Other' }))).not.toBe(plain);
});

test('withoutText keeps the author and none of the text', () => {
  expect(withoutText(issue())).toMatchObject({ title: 'Issue by someone', body: '' });
  expect(withoutText(issue({ author: { login: 'helper[bot]' } })).title).toBe('Issue by helper[bot]');
  expect(withoutText(issue({ author: undefined })).title).toBe('Issue by an unknown author');
  expect(withoutText(issue({ author: { login: 'a b\nc' } })).title).toBe('Issue by an unknown author');
});

test.each([
  ['Owner decision PD-0', true],
  ['Looks fine.\r\n\r\nowner decision pd-0.\r\nThanks', true],
  ['> Owner decision PD-0\n\nNo, this is not for you to decide.', false],
  ['This waits until somebody comments `Owner decision PD-0`.', false],
  ['```\nOwner decision PD-0\n```', false],
  ['```\nOwner decision PD-0', false],
  ['```\ncode\n```\nOwner decision PD-0', true],
  ['Owner decision PD-0: rejected', false],
  ['Owner decision PD-12', false],
])('isAcceptComment reads %j as %p', (body, expected) => expect(isAcceptComment(body)).toBe(expected));

test('asHeld takes the worker off, and withoutHold gives back the wait or note that lay under it', () => {
  const dispatch = { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-11-17T12:00:00.000Z' };
  const under = (entry: Parameters<typeof asHeld>[0]) => withoutHold(asHeld(asHeld(entry, OUTSIDE_AUTHOR), TEXT_CHANGED));
  expect(asHeld({ status: 'in-flight', notes: 'x', dispatch }, OUTSIDE_AUTHOR)).toEqual({ status: 'blocked', notes: OUTSIDE_AUTHOR, awaiting_acceptance: true, held_from: { status: 'ready', notes: 'x' } });
  expect(under({ status: 'in-flight', notes: 'x', dispatch })).toEqual({ status: 'ready', notes: 'x' });
  expect(under({ status: 'ready', notes: INGEST_NOTE })).toEqual({ status: 'ready', notes: null });
  expect(under({ status: 'blocked', notes: 'awaiting-user: which one?' })).toEqual({ status: 'blocked', notes: 'awaiting-user: which one?' });
  expect(under({ status: 'blocked', phase: 'done' })).toEqual({ status: 'blocked', phase: 'done', notes: null });
  expect(withoutHold({ status: 'blocked', notes: OUTSIDE_AUTHOR })).toEqual({ status: 'ready', notes: null });
  expect(withoutHold({ status: 'merged', awaiting_acceptance: true, notes: 'done' })).toEqual({ status: 'merged', notes: 'done' });
  expect(withoutHold({ status: 'blocked', notes: 'awaiting-user: x' })).toEqual({ status: 'blocked', notes: 'awaiting-user: x' });
});

test('awaitsAcceptance reads the field, and the note alone of an earlier version', () => {
  expect(awaitsAcceptance({ notes: OUTSIDE_AUTHOR })).toBe(true);
  expect(awaitsAcceptance({ notes: `${OUTSIDE_AUTHOR}; low information` })).toBe(true);
  expect(awaitsAcceptance({ awaiting_acceptance: true, notes: null })).toBe(true);
  expect(awaitsAcceptance({ notes: 'awaiting-user: x' })).toBe(false);
  expect(awaitsAcceptance(undefined)).toBe(false);
});

describe('withAssociations', () => {
  test('asks once per unlisted author the row says nothing about', async () => {
    const asked: string[] = [];
    const rows = [issue({ authorAssociation: undefined }), issue({ authorAssociation: undefined }), issue({ authorAssociation: undefined, author: { login: 'helper[bot]' } }), issue({ author: undefined, authorAssociation: undefined }), issue()];
    const out = await withAssociations(rows, async ({ login }) => (asked.push(login), 'MEMBER'), trusted, () => {});
    expect(asked).toEqual(['someone']);
    expect(out.map((r) => r.authorAssociation)).toEqual(['MEMBER', 'MEMBER', undefined, undefined, 'NONE']);
  });

  test('a failed read is tried again, then reported and left unknown', async () => {
    const unread: string[] = [];
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls === 1) throw new Error('HTTP 500');
      return 'OWNER';
    };
    expect((await withAssociations([issue({ authorAssociation: undefined })], flaky, trusted, (l) => unread.push(l)))[0].authorAssociation).toBe('OWNER');
    const down = async () => Promise.reject(new Error('HTTP 500'));
    const [row] = await withAssociations([issue({ authorAssociation: undefined })], down, trusted, (l) => unread.push(l));
    expect(row).toMatchObject({ authorAssociation: undefined, associationUnread: true });
    expect(unread).toEqual(['someone']);
  });

  test('a forge with no lookup leaves the rows as they are', async () => {
    const rows = [issue({ authorAssociation: undefined })];
    expect(await withAssociations(rows, undefined, trusted, () => {})).toBe(rows);
  });
});
