import type { ForgeAdapter, ForgeIssue } from './types.ts';

export type TextTimes = Awaited<ReturnType<NonNullable<ForgeAdapter['textTimes']>>>;

/** A comment moves the update time of its issue to its own time or a moment later, and must still count as written after the last edit. */
const COMMENT_WRITE_MS = 2000;

/**
 * `ForgeAdapter.textTimes` of a forge that states no edit time (Gitea, GitLab): any later activity on the issue may have been an
 * edit, so only a comment that came last is known to follow the text. Who set a label is not known, so none counts.
 */
export function textTimesOfUpdate(row: ForgeIssue | null): TextTimes {
  const at = Date.parse(row?.updatedAt ?? '');
  if (Number.isNaN(at)) throw new Error('the forge states no update time for the issue');
  return { edited: new Date(at - COMMENT_WRITE_MS).toISOString(), labelled: null };
}

const TEXT_TIMES_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      lastEditedAt
      author { login }
      timelineItems(last: 100, itemTypes: [LABELED_EVENT, RENAMED_TITLE_EVENT]) {
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { __typename login } label { name } }
          ... on RenamedTitleEvent { createdAt }
        }
      }
    }
  }
}`;

type Actor = { login: string } | null;
type TimelineNode = { __typename: string; createdAt: string; actor?: { __typename: string; login: string } | null; label?: { name: string } };
type TextTimesAnswer = { data?: { repository?: { issue?: { lastEditedAt: string | null; author: Actor; timelineItems: { nodes: TimelineNode[] } } | null } | null } };

/** The GraphQL request behind GitHub's `textTimes`; its REST rows carry no edit time. */
export const textTimesRequest = (repo: string, number: number): { query: string; variables: { owner: string; name: string; number: number } } => {
  const [owner, name] = repo.split('/');
  return { query: TEXT_TIMES_QUERY, variables: { owner, name, number } };
};

const latest = (times: Array<string | null>): string | null => times.reduce((a, b) => (a === null || (b !== null && Date.parse(b) > Date.parse(a)) ? b : a), null);

/** A label the author put on, as an issue form does while filing, is not the owner's; nor is one of a bot or an unknown account. */
export function readTextTimes(answer: TextTimesAnswer, label: string): TextTimes {
  const issue = answer.data?.repository?.issue;
  if (!issue) throw new Error('the forge gave no edit times for the issue');
  const { nodes } = issue.timelineItems;
  const byOthers = nodes.filter((n) => n.__typename === 'LabeledEvent' && n.label?.name === label && n.actor?.__typename === 'User' && n.actor.login !== issue.author?.login);
  const renames = nodes.filter((n) => n.__typename === 'RenamedTitleEvent');
  return { edited: latest([issue.lastEditedAt, ...renames.map((n) => n.createdAt)]), labelled: latest(byOthers.map((n) => n.createdAt)) };
}
