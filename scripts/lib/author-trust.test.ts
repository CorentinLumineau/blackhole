import { describe, expect, test } from 'bun:test';
import { acceptanceOf, asHeld, awaitsAcceptance, INGEST_NOTE, isAcceptComment, isAcceptedOnForge, isOutsidePr, isTrustedAuthor, isUnacceptedText, OUTSIDE_AUTHOR, OUTSIDE_AUTHOR_NOT_ACCEPTABLE, readTrustedAuthors, TEXT_CHANGED, textDigest, waitsOnForge, withAssociations, withoutHold, withoutText } from './author-trust.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr } from './forge-adapter/types.ts';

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
  const rules = { trusted };
  const accepting = { trusted, accepted: new Set([1]) };
  const text = textDigest(issue());
  const changed = issue({ body: 'As PDF.', labels: READY });

  test('an acceptance read on the forge covers the text it was given for, and outlives the label', () => {
    expect(acceptanceOf(issue({ labels: READY }), undefined, rules)).toEqual({ held: true, note: OUTSIDE_AUTHOR });
    expect(acceptanceOf(issue(), undefined, { trusted, accepted: new Set([2]) })).toEqual({ held: true, note: OUTSIDE_AUTHOR });
    expect(acceptanceOf(issue(), undefined, accepting)).toEqual({ held: false, accepted_text: text });
    expect(acceptanceOf(issue(), { accepted_text: text }, rules)).toEqual({ held: false, accepted_text: text });
  });

  test('a changed text waits until it is accepted itself', () => {
    expect(acceptanceOf(changed, { accepted_text: text }, rules)).toEqual({ held: true, note: TEXT_CHANGED });
    expect(acceptanceOf(changed, { accepted_text: text }, accepting)).toEqual({ held: false, accepted_text: textDigest(changed) });
  });

  test('where nothing on the forge accepts, the note asks for no label or comment, also for a text accepted elsewhere', () => {
    for (const entry of [undefined, { accepted_text: 'x' }]) expect(acceptanceOf(issue(), entry, { trusted, noAcceptance: true })).toEqual({ held: true, note: OUTSIDE_AUTHOR_NOT_ACCEPTABLE });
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

test('the digest ignores the kind of line end and blanks at the end, and nothing else', () => {
  const plain = textDigest(issue());
  expect(textDigest(issue({ body: 'As CSV.\r\n' }))).toBe(plain);
  expect(textDigest(issue({ body: 'a\r\nb' }))).toBe(textDigest(issue({ body: 'a\nb' })));
  for (const body of ['As\nCSV.', 'As  CSV.', '    As CSV.']) expect(textDigest(issue({ body }))).not.toBe(plain);
  expect(textDigest(issue({ body: 'As CSV.\n\nPareto: gain=6 effort=3 priority=48' }))).not.toBe(plain);
  expect(textDigest(issue({ title: 'Other' }))).not.toBe(plain);
  expect(isUnacceptedText({ accepted_text: plain }, issue())).toBe(false);
  expect(isUnacceptedText({ accepted_text: plain }, issue({ title: 'Other' }))).toBe(true);
  expect(isUnacceptedText({}, issue())).toBe(false);
  expect(isUnacceptedText(undefined, issue())).toBe(false);
});

const EDITED = '2026-11-17T12:00:00Z';
const BEFORE = '2026-11-17T11:59:59Z';
const AFTER = '2026-11-17T12:00:01Z';
type Said = { createdAt: string | null; authorAssociation?: string; body?: string };
/** `now` is the text the forge has when it is asked for the times: that of the row, unless it changed since. */
const forge = (opts: { edited?: string | null; labelled?: string | null; said?: Said[]; row?: ForgeIssue | null; now?: { title?: string; body?: string } } = {}) => {
  const calls: string[] = [];
  const adapter = {
    issueView: async () => (calls.push('issueView'), opts.row === undefined ? issue() : opts.row),
    issueComments: async () => (calls.push('issueComments'), (opts.said ?? []).map((c) => ({ body: 'Owner decision PD-0', authorAssociation: 'OWNER', ...c }))),
    textTimes: async () => {
      calls.push('textTimes');
      const { title, body } = opts.row ?? issue();
      return { title, body, ...opts.now, edited: opts.edited ?? null, labelled: opts.labelled ?? null };
    },
  };
  return { adapter: adapter as unknown as ForgeAdapter, calls };
};

describe('isAcceptedOnForge', () => {
  const labelled = issue({ labels: READY });
  test.each([
    ['a label on a text never edited', labelled, { labelled: BEFORE }, true],
    ['a label after the edit', labelled, { edited: EDITED, labelled: AFTER }, true],
    ['a label before the edit', labelled, { edited: EDITED, labelled: BEFORE }, false],
    ['a label in the second of the edit', labelled, { edited: EDITED, labelled: EDITED }, false],
    ['a label nobody but the author is known to have set', labelled, { labelled: null }, false],
    ['a label that is off again', issue(), { labelled: AFTER }, false],
    ['a comment after the edit', issue(), { edited: EDITED, said: [{ createdAt: AFTER }] }, true],
    ['a comment before the edit', issue(), { edited: EDITED, said: [{ createdAt: BEFORE }] }, false],
    ['a comment on a body that came after the row', issue(), { edited: EDITED, said: [{ createdAt: AFTER }], now: { body: 'As PDF.' } }, false],
    ['a comment on a title that came after the row', issue(), { edited: EDITED, said: [{ createdAt: AFTER }], now: { title: 'Other' } }, false],
    ['a label on a body that came after the row', labelled, { edited: EDITED, labelled: AFTER, now: { body: 'As PDF.' } }, false],
    ['a comment on the same text with other line ends', issue({ body: 'As\nCSV.' }), { edited: EDITED, said: [{ createdAt: AFTER }], now: { body: 'As\r\nCSV.\r\n' } }, true],
    ['a newer remark behind an accepting comment', issue(), { edited: EDITED, said: [{ createdAt: AFTER }, { createdAt: AFTER, body: 'Thanks' }] }, true],
    ['a comment of a contributor', issue(), { said: [{ createdAt: AFTER, authorAssociation: 'CONTRIBUTOR' }] }, false],
    ['a comment with another text', issue(), { said: [{ createdAt: AFTER, body: 'Owner decision PD-3' }] }, false],
    ['a comment with no time', issue(), { said: [{ createdAt: null }] }, false],
    ['no answer of the owner', issue(), {}, false],
  ])('%s', async (_name, row, state, expected) => expect(await isAcceptedOnForge(forge(state).adapter, row)).toBe(expected));

  test('a forge that states no times accepts nothing, and a failed read throws', async () => {
    const { adapter } = forge({ labelled: AFTER, said: [{ createdAt: AFTER }] });
    expect(await isAcceptedOnForge({ ...adapter, textTimes: undefined }, labelled)).toBe(false);
    await expect(isAcceptedOnForge({ ...adapter, textTimes: async () => Promise.reject(new Error('HTTP 500')) }, labelled)).rejects.toThrow('HTTP 500');
  });

  test('the times are asked only where a label or comment may accept', async () => {
    const f = forge();
    await isAcceptedOnForge(f.adapter, issue());
    expect(f.calls).toEqual(['issueComments']);
  });
});

describe('waitsOnForge', () => {
  const text = textDigest(issue());
  const waits = async (entry: QueueIssue | undefined, opts: Parameters<typeof forge>[0] = {}, extra: Partial<ForgeAdapter> = {}) => {
    const f = forge(opts);
    const unread: string[] = [];
    return { waits: await waitsOnForge({ ...f.adapter, ...extra }, 1, entry, trusted, (what) => unread.push(what)), calls: f.calls, unread };
  };

  test('an entry that waits, or one of a trusted author, is not asked about', async () => {
    expect(await waits({ awaiting_acceptance: true })).toEqual({ waits: true, calls: [], unread: [] });
    expect(await waits({ status: 'ready' })).toEqual({ waits: false, calls: [], unread: [] });
  });

  test.each([
    ['the accepted text', { accepted_text: text }, {}, false],
    ['a text edited since', { accepted_text: text }, { row: issue({ body: 'As PDF.' }), edited: EDITED, said: [{ createdAt: BEFORE }] }, true],
    ['an edited text accepted again', { accepted_text: text }, { row: issue({ body: 'As PDF.' }), edited: EDITED, said: [{ createdAt: AFTER }] }, false],
    ['a text read before the one the owner accepted', undefined, { edited: EDITED, said: [{ createdAt: AFTER }], now: { body: 'As PDF.' } }, true],
    ['an outside issue with no entry', undefined, {}, true],
    ['a trusted issue with no entry', undefined, { row: issue({ authorAssociation: 'OWNER' }) }, false],
    ['an issue of a listed bot with no entry', undefined, { row: issue({ author: { login: 'helper[bot]' } }) }, false],
    ['an issue with no author and no entry', undefined, { row: issue({ author: undefined, authorAssociation: undefined }) }, true],
    ['a number the forge does not know', undefined, { row: null }, false],
  ])('%s', async (_name, entry, opts, expected) => expect((await waits(entry, opts)).waits).toBe(expected));

  test('what cannot be read is reported and waits', async () => {
    const down = async () => Promise.reject(new Error('HTTP 500'));
    expect(await waits(undefined, {}, { issueComments: down })).toMatchObject({ waits: true, unread: ['the acceptance of #1'] });
    const row = issue({ authorAssociation: undefined });
    expect(await waits(undefined, { row }, { associationReader: () => down })).toMatchObject({ waits: true, unread: ['the access of someone'] });
  });
});

test('withoutText keeps the author and none of the text', () => {
  expect(withoutText(issue())).toMatchObject({ title: 'Issue by someone', body: '' });
  expect(withoutText(issue({ author: { login: 'helper[bot]' } })).title).toBe('Issue by helper[bot]');
  expect(withoutText(issue({ author: undefined })).title).toBe('Issue by an unknown author');
  expect(withoutText(issue({ author: { login: 'a b\nc' } })).title).toBe('Issue by an unknown author');
});

test.each([
  ['Owner decision PD-0', true],
  ['\r\n \r\nowner decision pd-0. \r\nThanks', true],
  ['Looks fine.\n\nOwner decision PD-0', false],
  ['`\nOwner decision PD-0\n`', false],
  ['[x]: /u "\nOwner decision PD-0\n"', false],
  ['- never write\n\n  Owner decision PD-0', false],
  ['  Owner decision PD-0', false],
  ['\n    Owner decision PD-0', false],
  ['Do not write\u2028Owner decision PD-0', false],
  ['Owner decision PD-0\u2028is what I will not write', false],
  ['> Owner decision PD-0\n\nNo, this is not for you to decide.', false],
  ['This waits until somebody comments `Owner decision PD-0`.', false],
  ['```\nOwner decision PD-0\n```', false],
  ['```\nOwner decision PD-0', false],
  ['Owner decision PD-0\n\n```\ncode\n```', true],
  ['```\ncode\n```\nOwner decision PD-0', false],
  ['````\n```\nOwner decision PD-0\n```\n````', false],
  ['- ~~~\n  Owner decision PD-0\n  ~~~', false],
  ['For example:\n\n    Owner decision PD-0', false],
  ['For example:\n\n\tOwner decision PD-0', false],
  ['<!--\nOwner decision PD-0\n-->', false],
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
