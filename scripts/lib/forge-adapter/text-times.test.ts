import { describe, expect, test } from 'bun:test';
import { readTextTimes, textTimesRequest } from './text-times.ts';

const at = (hour: number): string => `2026-11-17T${String(hour).padStart(2, '0')}:00:00Z`;
const labelled = (hour: number, login: string | null, name = 'ready', type = 'User') => ({ __typename: 'LabeledEvent', createdAt: at(hour), actor: login ? { __typename: type, login } : null, label: { name } });
const removed = (hour: number, name = 'ready') => ({ __typename: 'UnlabeledEvent', createdAt: at(hour), label: { name } });
const renamed = (hour: number) => ({ __typename: 'RenamedTitleEvent', createdAt: at(hour) });
const TEXT = { title: 'Add export', body: 'As CSV.' };
const answer = (nodes: Array<ReturnType<typeof labelled> | ReturnType<typeof removed> | ReturnType<typeof renamed>>, lastEditedAt: string | null = null, author: string | null = 'someone') => ({
  data: { repository: { issue: { ...TEXT, lastEditedAt, author: author ? { login: author } : null, timelineItems: { nodes } } } },
});

describe('readTextTimes', () => {
  test.each([
    ['a text never edited, with no label', answer([]), { edited: null, labelled: null }],
    ['the later of a body edit and a rename', answer([renamed(9)], at(8)), { edited: at(9), labelled: null }],
    ['the body edit when it is the later one', answer([renamed(7)], at(8)), { edited: at(8), labelled: null }],
    ['the last time somebody else set the label', answer([labelled(8, 'boss'), labelled(10, 'boss'), labelled(9, 'boss')]), { edited: null, labelled: at(10) }],
    ['no time for a label the author set', answer([labelled(8, 'boss'), labelled(10, 'someone')]), { edited: null, labelled: at(8) }],
    ['no time for a label of an unknown account', answer([labelled(8, null)]), { edited: null, labelled: null }],
    ['no time for a label a bot set', answer([labelled(8, 'boss'), labelled(10, 'helper', 'ready', 'Bot')]), { edited: null, labelled: at(8) }],
    ['no time for a label taken off since, also when a bot set it again', answer([labelled(8, 'boss'), removed(9), labelled(10, 'helper', 'ready', 'Bot')]), { edited: null, labelled: null }],
    ['the time of a label set again after it was taken off', answer([labelled(8, 'boss'), removed(9), labelled(10, 'boss')]), { edited: null, labelled: at(10) }],
    ['the time of a label when another one was taken off', answer([labelled(8, 'boss'), removed(9, 'bug')]), { edited: null, labelled: at(8) }],
    ['no time for another label', answer([labelled(8, 'boss', 'bug')]), { edited: null, labelled: null }],
  ])('states %s', (_name, given, expected) => expect(readTextTimes(given, 'ready')).toEqual({ ...TEXT, ...expected }));

  test('an answer without the issue throws, so nothing is accepted on it', () => {
    for (const given of [{}, { data: { repository: null } }, { data: { repository: { issue: null } } }]) expect(() => readTextTimes(given, 'ready')).toThrow('no edit times');
  });
});

test('the request names the repository and the issue as variables, not in the query text', () => {
  const { query, variables } = textTimesRequest('acme/widgets', 7);
  expect(variables).toEqual({ owner: 'acme', name: 'widgets', number: 7 });
  expect(query).not.toContain('acme');
  expect(query).toMatch(/\btitle\s+body\s+lastEditedAt\b/);
});
