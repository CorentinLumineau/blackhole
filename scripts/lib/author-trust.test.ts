import { describe, expect, test } from 'bun:test';
import { acceptanceOf, asHeld, awaitsAcceptance, isOutsidePr, isTrustedAuthor, OUTSIDE_AUTHOR, OUTSIDE_AUTHOR_NO_LABEL, readTrustedAuthors, TEXT_CHANGED, textDigest, withAssociations, withoutText } from './author-trust.ts';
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

  test('the label accepts the text it was put on, and that acceptance outlives the label', () => {
    expect(acceptanceOf(issue(), undefined, rules)).toEqual({ held: true, note: OUTSIDE_AUTHOR });
    const accepted = acceptanceOf(issue({ labels: READY }), undefined, rules);
    expect(accepted).toEqual({ held: false, accepted_text: textDigest(issue()) });
    expect(acceptanceOf(issue(), accepted, rules)).toEqual(accepted);
  });

  test('a changed text waits again, until the label was off and is back', () => {
    const accepted = { accepted_text: textDigest(issue()) };
    const changed = issue({ body: 'As PDF.' });
    const labelled = acceptanceOf({ ...changed, labels: READY }, accepted, rules);
    expect(labelled).toEqual({ held: true, note: TEXT_CHANGED, ...accepted });
    const off = acceptanceOf(changed, accepted, rules);
    expect(off).toEqual({ held: true, note: OUTSIDE_AUTHOR });
    expect(acceptanceOf({ ...changed, labels: READY }, off, rules)).toMatchObject({ held: false });
  });

  test('a label accepts nothing where an author may set it', () => {
    expect(acceptanceOf(issue({ labels: READY }), undefined, { trusted, labelAccepts: false })).toEqual({ held: true, note: OUTSIDE_AUTHOR_NO_LABEL });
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

test('asHeld takes the worker off and keeps another wait', () => {
  const dispatch = { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-11-17T12:00:00.000Z' };
  expect(asHeld({ status: 'in-flight', notes: 'x', dispatch }, OUTSIDE_AUTHOR)).toEqual({ status: 'blocked', notes: OUTSIDE_AUTHOR, awaiting_acceptance: true });
  expect(asHeld({ status: 'blocked', notes: 'awaiting-user: which one?' }, OUTSIDE_AUTHOR).notes).toBe('awaiting-user: which one?');
  expect(asHeld({ status: 'blocked', notes: TEXT_CHANGED }, OUTSIDE_AUTHOR).notes).toBe(OUTSIDE_AUTHOR);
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
    expect((await withAssociations([issue({ authorAssociation: undefined })], down, trusted, (l) => unread.push(l)))[0].authorAssociation).toBeUndefined();
    expect(unread).toEqual(['someone']);
  });

  test('a forge with no lookup leaves the rows as they are', async () => {
    const rows = [issue({ authorAssociation: undefined })];
    expect(await withAssociations(rows, undefined, trusted, () => {})).toBe(rows);
  });
});
