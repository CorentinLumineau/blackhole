import type { ForgeAdapter } from './types.ts';

export type TextTimes = Awaited<ReturnType<NonNullable<ForgeAdapter['textTimes']>>>;

const TEXT_TIMES_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      title
      body
      lastEditedAt
      author { login }
      timelineItems(last: 100, itemTypes: [LABELED_EVENT, UNLABELED_EVENT, RENAMED_TITLE_EVENT]) {
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { __typename login } label { name } }
          ... on UnlabeledEvent { createdAt label { name } }
          ... on RenamedTitleEvent { createdAt }
        }
      }
    }
  }
}`;

type Actor = { login: string } | null;
type TimelineNode = { __typename: string; createdAt: string; actor?: { __typename: string; login: string } | null; label?: { name: string } };
type TextTimesAnswer = { data?: { repository?: { issue?: { title: string; body: string; lastEditedAt: string | null; author: Actor; timelineItems: { nodes: TimelineNode[] } } | null } | null } };

/** The GraphQL request behind GitHub's `textTimes`; its REST rows carry no edit time. */
export const textTimesRequest = (repo: string, number: number): { query: string; variables: { owner: string; name: string; number: number } } => {
  const [owner, name] = repo.split('/');
  return { query: TEXT_TIMES_QUERY, variables: { owner, name, number } };
};

const latest = (times: Array<string | null>): string | null => times.reduce((a, b) => (a === null || (b !== null && Date.parse(b) > Date.parse(a)) ? b : a), null);

/**
 * A label the author put on, as an issue form does while filing, is not the owner's; nor is one of a bot or an unknown account.
 * One taken off since does not count: the label the issue has now is then one that somebody else set after it.
 */
export function readTextTimes(answer: TextTimesAnswer, label: string): TextTimes {
  const issue = answer.data?.repository?.issue;
  if (!issue) throw new Error('the forge gave no edit times for the issue');
  const { nodes } = issue.timelineItems;
  const removed = latest(nodes.filter((n) => n.__typename === 'UnlabeledEvent' && n.label?.name === label).map((n) => n.createdAt));
  const stands = (at: string): boolean => removed === null || Date.parse(at) > Date.parse(removed);
  const byOthers = nodes.filter((n) => n.__typename === 'LabeledEvent' && n.label?.name === label && n.actor?.__typename === 'User' && n.actor.login !== issue.author?.login && stands(n.createdAt));
  const renames = nodes.filter((n) => n.__typename === 'RenamedTitleEvent');
  return { title: issue.title, body: issue.body, edited: latest([issue.lastEditedAt, ...renames.map((n) => n.createdAt)]), labelled: latest(byOthers.map((n) => n.createdAt)) };
}
