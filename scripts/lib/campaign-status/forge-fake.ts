import type { ForgeAdapter, ForgeAuthor, ForgeCheck, ForgeIssue, ForgePr, ForgeType, IssueComment } from '../forge-adapter/types.ts';

/** What a test script of the status page answers; a read it leaves out fails as the forge would. */
export type FakeForge = {
  forge?: ForgeType;
  issues?: ForgeIssue[];
  /** Pull requests by state: `all` answers a list of any state, `open` one of open PRs. */
  prs?: { open?: ForgePr[]; all?: ForgePr[] };
  /** The PR row `prView` answers, by number; a number left out rejects. */
  views?: Record<number, ForgePr>;
  /** The checks `prChecks` answers, by number; a number left out rejects. */
  checks?: Record<number, ForgeCheck[]>;
  /** The comments `issueComments` answers, by issue number; a number left out rejects. */
  comments?: Record<number, IssueComment[]>;
  /** What `issueView` answers, by issue number; null is an issue the forge says is gone, a number left out rejects. */
  issueViews?: Record<number, ForgeIssue | null>;
  /** The association `associationReader` answers, by login; a login left out rejects. Without it the fake has no reader, as GitHub. */
  associations?: Record<string, string>;
  /** What `textTimes` answers, by issue number, with the text of the scripted row unless it names another; a number left out rejects. Only the GitHub fake has it, as the adapters. */
  textTimes?: Record<number, { title?: string; body?: string; edited: string | null; labelled: string | null }>;
};

/** A `wait` for a forge adapter that counts how often waiting was served: calls made while one is running share it. */
export function countedWaits(): { wait: (ms: number) => Promise<void>; served: () => number } {
  let served = 0;
  let running: Promise<void> | null = null;
  const start = async (): Promise<void> => {
    await Bun.sleep(1);
    served++;
    running = null;
  };
  return { wait: () => (running ??= start()), served: () => served };
}

export type FakeForgeAdapter = ForgeAdapter & { calls: string[] };

const missing = (what: string): never => {
  throw new Error(`fake forge: ${what} is not scripted`);
};

/** A `ForgeAdapter` for the status page's forge reads, recording each call as `name:argument`. */
export function fakeForge(script: FakeForge = {}): FakeForgeAdapter {
  const calls: string[] = [];
  const adapter = {
    forge: script.forge ?? 'gitea',
    repo: 'acme/widgets',
    calls,
    async issueList() {
      calls.push('issueList');
      return script.issues ?? missing('issueList');
    },
    async issueView(n: number) {
      calls.push(`issueView:${n}`);
      const row = script.issueViews?.[n];
      return row === undefined ? missing(`issueView ${n}`) : row;
    },
    async prList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number } = {}) {
      calls.push(`prList:${filter.state ?? 'open'}:${filter.limit ?? ''}`);
      const rows = filter.state === 'open' || filter.state === undefined ? script.prs?.open : script.prs?.all;
      return rows?.slice(0, filter.limit) ?? missing(`prList ${filter.state}`);
    },
    async prView(n: number) {
      calls.push(`prView:${n}`);
      return script.views?.[n] ?? missing(`prView ${n}`);
    },
    async prChecks(n: number) {
      calls.push(`prChecks:${n}`);
      return script.checks?.[n] ?? missing(`prChecks ${n}`);
    },
    async issueComments(n: number) {
      calls.push(`issueComments:${n}`);
      return script.comments?.[n] ?? missing(`issueComments ${n}`);
    },
    ...(script.forge === 'github' && {
      textTimes: async (n: number) => {
        calls.push(`textTimes:${n}`);
        const row = script.issueViews?.[n] ?? script.issues?.find((i) => i.number === n);
        return { title: row?.title ?? '', body: row?.body ?? '', ...(script.textTimes?.[n] ?? missing(`textTimes ${n}`)) };
      },
    }),
    ...(script.associations && {
      associationReader: () => async ({ login }: ForgeAuthor) => {
        calls.push(`association:${login}`);
        return script.associations?.[login] ?? missing(`association of ${login}`);
      },
    }),
  };
  return adapter as unknown as FakeForgeAdapter;
}

/** A pull request row with the fields the status page reads; override what a test cares about. */
export const prRow = (number: number, extra: Partial<ForgePr> = {}): ForgePr => ({
  number,
  title: `PR ${number}`,
  body: '',
  headRefName: `branch-${number}`,
  headRefOid: `sha${number}`,
  state: 'OPEN',
  mergedAt: null,
  ...extra,
});
