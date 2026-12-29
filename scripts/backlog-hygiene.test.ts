import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ForgeAdapter, ForgeIssue, ForgePr, IssueComment, ReleaseResult } from './lib/forge-adapter/types.ts';
import type { DetectResult } from './lib/peer-campaigns.ts';
import { ISSUE_LIMIT } from './lib/pareto-score.ts';
import { staleAgentPrWarnBody } from './lib/open-pr-cap.ts';
import { GH_CMD_STUB_UNRESOLVED, prependPath, writeBunCliStub } from './lib/test-fixtures.ts';
import { formatReportLine, parseHygieneCli, runClose, runDetect, runHygiene, UsageError } from './backlog-hygiene.ts';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const STALE = '2026-11-29T00:00:00Z';

const makeIssue = (number: number, extra: Partial<ForgeIssue> = {}): ForgeIssue => ({
  number,
  title: `feat: issue ${number}`,
  body: '',
  labels: [],
  milestone: null,
  state: 'OPEN',
  updatedAt: STALE,
  authorAssociation: 'OWNER',
  ...extra,
});

const makePr = (number: number, extra: Partial<ForgePr> = {}): ForgePr => ({
  number,
  title: `PR ${number}`,
  body: '',
  headRefName: `feat/pr-${number}`,
  state: 'OPEN',
  mergedAt: null,
  ...extra,
});

const soloPeers: DetectResult = {
  verdict: 'solo',
  reach: 'clone',
  unreadable: 0,
  unreadable_files: [],
  peers: [],
};

function makeFakeForge(opts: {
  issues?: ForgeIssue[];
  prs?: ForgePr[];
  comments?: Record<number, IssueComment[]>;
  failOn?: { release?: number; labelAdd?: number; issueClose?: number };
  failClosedLabelRead?: boolean;
} = {}) {
  const writes: Array<{ op: string; args: unknown[] }> = [];
  const adapter: ForgeAdapter = {
    forge: 'github',
    repo: 'owner/repo',
    authStatus: async () => ({ ok: true, forge: 'github', host: 'github.com' }),
    issueList: async (filter) => {
      if (opts.failClosedLabelRead && filter?.state === 'closed' && filter.labels?.length) throw new Error('closed read failed');
      const wanted = filter?.labels ?? [];
      const all = (opts.issues ?? []).filter((i) => wanted.every((w) => i.labels.some((l) => l.name === w)));
      if (filter?.state === 'closed') return all.filter((i) => i.state === 'CLOSED');
      if (filter?.state === 'open') return all.filter((i) => i.state === 'OPEN');
      return all;
    },
    issueView: async (n) => (opts.issues ?? []).find((i) => i.number === n) ?? null,
    issueCreate: async () => {
      throw new Error('not expected');
    },
    issueEdit: async (...args) => void writes.push({ op: 'issueEdit', args }),
    issueClose: async (...args) => {
      if (opts.failOn?.issueClose === args[0]) throw new Error('close failed');
      writes.push({ op: 'issueClose', args });
    },
    issueComment: async (...args) => void writes.push({ op: 'issueComment', args }),
    prList: async (filter) => {
      const all = opts.prs ?? [];
      if (filter?.state === 'open') return all.filter((p) => p.state === 'OPEN');
      return all;
    },
    prView: async (n) => {
      const found = (opts.prs ?? []).find((p) => p.number === n);
      if (!found) throw new Error(`PR #${n} not found`);
      return found;
    },
    prCreate: async () => {
      throw new Error('not expected');
    },
    prComment: async (...args) => void writes.push({ op: 'prComment', args }),
    prClose: async (...args) => void writes.push({ op: 'prClose', args }),
    issueComments: async (n) => opts.comments?.[n] ?? [],
    labelAdd: async (entity, labels) => {
      if (opts.failOn?.labelAdd === entity.number) throw new Error('labelAdd failed');
      writes.push({ op: 'labelAdd', args: [entity, labels] });
    },
    labelRemove: async (...args) => void writes.push({ op: 'labelRemove', args }),
    prChecks: async () => [],
    prFiles: async () => [],
    prChangeBase: async () => ({ ok: true, base: 'main' }),
    prUpdateBranch: async () => ({ verdict: 'UPDATED' }),
    getDependencies: async () => ({ native: false, blockedBy: [] }),
    setDependencies: async () => ({ native: false, blockedBy: [] }),
    getSubIssues: async () => ({ supported: false, children: [] }),
    addSubIssue: async () => {},
    removeSubIssue: async () => {},
    claim: async () => ({ verdict: 'CLAIMED' }),
    release: async (issue, lane): Promise<ReleaseResult> => {
      if (opts.failOn?.release === issue) throw new Error('release failed');
      writes.push({ op: 'release', args: [issue, lane] });
      return { verdict: 'RELEASED' };
    },
    setPhase: async (target, phase) => {
      writes.push({ op: 'setPhase', args: [target, phase] });
      return { verdict: 'UPDATED', phase, label: `phase:${phase}`, added: true, removed: [], removeErrors: [] };
    },
    clearPhase: async (target) => {
      writes.push({ op: 'clearPhase', args: [target] });
      return { verdict: 'CLEARED', removed: [], removeErrors: [] };
    },
    upsertStateComment: async (issue, marker, body) => {
      writes.push({ op: 'upsertStateComment', args: [issue, marker, body] });
      return 'created';
    },
    viewerLogin: async () => 'blackhole-bot',
  };
  return { adapter, writes };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backlog-hygiene-cli-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      repo: 'owner/repo',
      forge: 'github',
      issue_labels: { apps: { 'app:web': ['apps/web/**'] } },
    }),
  );
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: {} }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('scripts/backlog-hygiene.ts', () => {
  test('--dry-run calls zero write methods and prints every action it would take', async () => {
    const fake = makeFakeForge({
      issues: [
        makeIssue(1, {
          title: 'feat: add button',
          body: 'See `apps/web/btn.tsx`',
          labels: [{ name: 'in-progress:claude' }],
        }),
      ],
    });
    const result = await runHygiene(dir, {
      adapter: fake.adapter,
      now: NOW,
      dryRun: true,
      peers: soloPeers,
    });
    expect(fake.writes).toEqual([]);
    expect(result.actions.some((a) => a.includes('would release #1'))).toBe(true);
    expect(result.actions.some((a) => a.includes('would label #1'))).toBe(true);
    expect(result.reportLine).toMatch(/^Backlog hygiene: released 1, closed 0, relabelled 1/);
  });

  test('real run releases stale claim via adapter.release, posts backlog-release comment, and adds category labels', async () => {
    const fake = makeFakeForge({
      issues: [
        makeIssue(1, {
          title: 'feat: add button',
          body: 'See `apps/web/btn.tsx`',
          labels: [{ name: 'in-progress:claude' }],
        }),
        makeIssue(2, { title: 'Unprefixed title' }),
      ],
    });
    const result = await runHygiene(dir, {
      adapter: fake.adapter,
      now: NOW,
      peers: soloPeers,
    });
    expect(fake.writes.filter((w) => w.op === 'labelRemove')).toEqual([]);
    expect(fake.writes).toContainEqual({ op: 'release', args: [1, 'claude'] });
    const comment = fake.writes.find((w) => w.op === 'issueComment');
    expect(comment?.args[0]).toBe(1);
    expect(String(comment?.args[1])).toContain('<!-- blackhole:backlog-release -->');
    expect(fake.writes).toContainEqual({
      op: 'labelAdd',
      args: [{ type: 'issue', number: 1 }, ['kind/feature', 'app:web']],
    });
    expect(result.reportLine).toMatch(/^Backlog hygiene: released 1, closed 0, relabelled 1, held 0, unresolved 1/);
  });

  test('run aborts stale-claim release fail-closed when peers are unreadable', async () => {
    const fake = makeFakeForge({
      issues: [makeIssue(1, { title: 'feat: thing', labels: [{ name: 'in-progress:claude' }] })],
    });
    const result = await runHygiene(dir, {
      adapter: fake.adapter,
      now: NOW,
      peers: { verdict: 'unknown', reach: 'clone', unreadable: 1, unreadable_files: ['x.json'], peers: [] },
    });
    expect(fake.writes.filter((w) => w.op === 'release')).toEqual([]);
    expect(result.reportLine).toContain('held: peers unreadable');
  });

  test('detect returns claims, candidates, and labels JSON without writing', async () => {
    const fake = makeFakeForge({
      issues: [
        makeIssue(1, { title: 'feat: item', labels: [{ name: 'in-progress:claude' }] }),
      ],
      prs: [makePr(90, { state: 'MERGED', body: 'Refs #1', mergedAt: STALE })],
    });
    const detected = await runDetect(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes).toEqual([]);
    expect(detected.claims).toEqual([{ issue: 1, lane: 'claude', label: 'in-progress:claude' }]);
    expect(detected.candidates).toHaveLength(1);
    expect(detected.candidates[0]!.mergedPrs).toEqual([90]);
    expect(detected.labels).toEqual([{ number: 1, add: ['kind/feature'], unresolved: ['app'] }]);
  });

  test('an issue that waits for the owner to accept it gets no label from its title', async () => {
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '1': { status: 'blocked', awaiting_acceptance: true } } }));
    const fake = makeFakeForge({ issues: [makeIssue(1, { title: 'feat: item' })] });
    expect((await runDetect(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers })).labels).toEqual([]);
    await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.filter((w) => w.op === 'labelAdd')).toEqual([]);
  });

  test('an issue no sync has judged is read for its author first, and only a trusted one is worked on', async () => {
    const associations: Record<string, string> = { member: 'MEMBER', someone: 'NONE' };
    const row = (n: number, login: string) => makeIssue(n, { title: 'feat: item', author: { login }, authorAssociation: undefined });
    const fake = makeFakeForge({ issues: [row(1, 'member'), row(2, 'someone'), row(3, 'unreadable')] });
    const adapter: ForgeAdapter = {
      ...fake.adapter,
      associationReader: () => async ({ login }) => associations[login] ?? Promise.reject(new Error('HTTP 500')),
    };
    const opts = { adapter, now: NOW, peers: soloPeers };
    const detected = await runDetect(dir, opts);
    expect(detected.candidates.map((c) => c.number)).toEqual([1]);
    expect(detected.labels.map((l) => l.number)).toEqual([1]);
    await runHygiene(dir, opts);
    expect(fake.writes.filter((w) => w.op === 'labelAdd').map((w) => w.args[0])).toEqual([{ type: 'issue', number: 1 }]);
    const proposals = path.join(dir, 'proposals.json');
    const refutations = [{ attempt: 'a', result: 'failed' }, { attempt: 'b', result: 'failed' }];
    fs.writeFileSync(proposals, JSON.stringify([{ number: 2, verdict: 'duplicate', evidence: { duplicate_of: 1, note: 'same' }, refutations }]));
    expect((await runClose(dir, proposals, opts)).actions).toEqual(['rejected #2: issue #2 waits for the owner to accept it']);
  });

  test('an outside fork PR does not hold an expired claim, while a trusted_authors fork PR still does', async () => {
    const fresh = new Date(NOW - 3_600_000).toISOString();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        repo: 'owner/repo',
        forge: 'github',
        claim_labels: ['claimed'],
        trusted_authors: ['trusted-forker'],
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({
        issues: {
          '3': { status: 'merged' },
          '4': { status: 'merged' },
        },
      }),
    );
    const issues = [
      makeIssue(1, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }] }),
      makeIssue(2, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }] }),
      makeIssue(3, { labels: [{ name: 'claimed' }, { name: 'kind/feature' }] }),
      makeIssue(4, { labels: [{ name: 'claimed' }, { name: 'kind/feature' }] }),
    ];
    const prs = [
      makePr(101, { body: 'Closes #1', headRepoIsFork: true, author: { login: 'outsider' }, authorAssociation: 'NONE', updatedAt: fresh }),
      makePr(102, { body: 'Closes #2', headRepoIsFork: true, author: { login: 'trusted-forker' }, authorAssociation: 'NONE' }),
      makePr(103, { body: 'Closes #3', headRepoIsFork: true, author: { login: 'outsider' }, authorAssociation: 'NONE', updatedAt: fresh }),
      makePr(104, { body: 'Closes #4', headRepoIsFork: true, author: { login: 'trusted-forker' }, authorAssociation: 'NONE' }),
    ];
    const detected = await runDetect(dir, { adapter: makeFakeForge({ issues, prs }).adapter, now: NOW, peers: soloPeers });
    expect(detected.claims.map((c) => c.issue)).toEqual([1]);

    const fake = makeFakeForge({ issues, prs });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.filter((w) => w.op === 'release').map((w) => w.args)).toEqual([[1, 'claude']]);
    expect(fake.writes.filter((w) => w.op === 'labelRemove').map((w) => w.args)).toEqual([
      [{ type: 'issue', number: 3 }, ['claimed']],
    ]);
    expect(result.actions).toContain('held state labels on #4: open-pr');
  });

  test('open fork PRs without authorAssociation are resolved via associationReader, and one whose author cannot be read keeps the claim', async () => {
    const associations: Record<string, string> = { member: 'MEMBER', outsider: 'NONE' };
    const issues = [
      makeIssue(1, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }] }),
      makeIssue(2, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }] }),
      makeIssue(3, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }] }),
    ];
    const prs = [
      makePr(201, { body: 'Closes #1', headRepoIsFork: true, author: { login: 'member' }, authorAssociation: undefined }),
      makePr(202, { body: 'Closes #2', headRepoIsFork: true, author: { login: 'outsider' }, authorAssociation: undefined }),
      makePr(203, { body: 'Closes #3', headRepoIsFork: true, author: { login: 'unreadable' }, authorAssociation: undefined }),
    ];
    const fake = makeFakeForge({ issues, prs });
    const adapter: ForgeAdapter = {
      ...fake.adapter,
      associationReader: () => async ({ login }) => associations[login] ?? Promise.reject(new Error('HTTP 500')),
    };
    const detected = await runDetect(dir, { adapter, now: NOW, peers: soloPeers });
    expect(detected.claims.map((c) => c.issue)).toEqual([2]);
    await runHygiene(dir, { adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.filter((w) => w.op === 'release').map((w) => w.args)).toEqual([[2, 'claude']]);
  });

  test.each([
    ['a disabled block', { enabled: false, close_mode: 'off' }],
    ['a wrong-typed block', []],
  ])('a legacy backlog_hygiene key (%s) in config.json is ignored: detect still finds candidates and hygiene still runs', async (_name, legacy) => {
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ repo: 'owner/repo', forge: 'github', backlog_hygiene: legacy, issue_labels: { apps: { 'app:web': ['apps/web/**'] } } }),
    );
    const issues = [makeIssue(1, { title: 'feat: item', labels: [{ name: 'in-progress:claude' }] })];
    const prs = [makePr(90, { state: 'MERGED', body: 'Refs #1', mergedAt: STALE })];
    const detected = await runDetect(dir, { adapter: makeFakeForge({ issues, prs }).adapter, now: NOW, peers: soloPeers });
    expect(detected.candidates.map((c) => c.number)).toEqual([1]);
    const ran = await runHygiene(dir, { adapter: makeFakeForge({ issues, prs }).adapter, now: NOW, peers: soloPeers });
    expect(ran.actions.join('\n')).not.toContain('skipped');
    expect(ran.reportLine).toContain('released 1');
  });

  test('close posts evidence comment with <!-- blackhole:backlog-close --> then calls issueClose; rejects invalid proposals', async () => {
    const proposalsFile = path.join(dir, 'proposals.json');
    fs.writeFileSync(
      proposalsFile,
      JSON.stringify([
        {
          number: 1,
          verdict: 'done',
          evidence: {
            pr: 90,
            covered: [{ item: 'Add item', file_line: 'src/item.ts:5' }],
            note: 'Shipped in #90',
          },
          refutations: [
            { attempt: 'Checked git log for revert', result: 'failed' },
            { attempt: 'Checked open follow-up issues', result: 'failed' },
          ],
        },
        {
          number: 2,
          verdict: 'done',
          evidence: { pr: 90, covered: [{ item: 'x', file_line: 'src/x.ts:1' }], note: 'bad' },
          refutations: [{ attempt: 'only one', result: 'failed' }],
        },
      ]),
    );

    const fake = makeFakeForge({
      issues: [makeIssue(1), makeIssue(2)],
      prs: [makePr(90, { state: 'MERGED', mergedAt: STALE, body: 'Closes #1' })],
    });

    const result = await runClose(dir, proposalsFile, { adapter: fake.adapter, peers: soloPeers });
    expect(fake.writes).toHaveLength(2);
    expect(fake.writes[0]!.op).toBe('issueComment');
    expect(String(fake.writes[0]!.args[1])).toContain('<!-- blackhole:backlog-close -->');
    expect(String(fake.writes[0]!.args[1])).toContain('src/item.ts:5');
    expect(fake.writes[1]).toEqual({ op: 'issueClose', args: [1, 'completed'] });
    expect(result.actions.some((a) => a.includes('rejected #2'))).toBe(true);
    expect(result.reportLine).toMatch(/^Backlog hygiene: released 0, closed 1, relabelled 0/);
  });

  test('forge error on one issue lands in failed and the pass continues', async () => {
    const fake = makeFakeForge({
      issues: [
        makeIssue(1, { title: 'feat: one', labels: [{ name: 'in-progress:claude' }] }),
        makeIssue(2, { title: 'feat: two', labels: [{ name: 'in-progress:claude' }] }),
      ],
      failOn: { release: 1, labelAdd: 1 },
    });
    const result = await runHygiene(dir, {
      adapter: fake.adapter,
      now: NOW,
      peers: soloPeers,
    });
    expect(result.failedCount).toBe(2);
    expect(fake.writes).toContainEqual({ op: 'release', args: [2, 'claude'] });
    expect(fake.writes).toContainEqual({
      op: 'labelAdd',
      args: [{ type: 'issue', number: 2 }, ['kind/feature']],
    });
    expect(result.reportLine).toMatch(/^Backlog hygiene: released 1, closed 0, relabelled 1/);
  });

  test('CLI exits 2 on unknown flags, unknown command, close missing --proposals-file, blank --proposals-file, or blank --campaign-dir', () => {
    const runCli = (...args: string[]) =>
      Bun.spawnSync(['bun', path.join(import.meta.dir, 'backlog-hygiene.ts'), ...args], {
        stderr: 'pipe',
        stdout: 'pipe',
      });

    for (const args of [
      ['run', '--bogus'],
      ['unknown'],
      ['close', '--campaign-dir', dir],
      ['run', '--campaign-dir', dir, '--proposals-file', ''],
      ['run', '--campaign-dir', dir, '--proposals-file', '   '],
      ['run', '--campaign-dir', dir, '--proposals-file'],
      ['run', '--proposals-file', '--campaign-dir', dir],
      ['close', '--campaign-dir', dir, '--proposals-file', ''],
      ['close', '--campaign-dir', dir, '--proposals-file', '   '],
      ['close', '--campaign-dir', dir, '--proposals-file'],
      ['run', '--campaign-dir', ''],
      ['run', '--campaign-dir', '   '],
      ['run', '--campaign-dir'],
      ['detect', '--campaign-dir', ''],
      ['run', '--campaign-dir', dir, '--dry-run', 'true'],
    ]) {
      const r = runCli(...args);
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('Usage:');
      expect(r.stdout.toString()).toBe('');
    }
    for (const args of [['unknown'], []]) {
      const r = runCli(...args);
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString().startsWith('Usage: ')).toBe(true);
      expect(r.stdout.toString()).toBe('');
    }
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED)('CLI rejects blank or valueless --proposals-file with exit 2 before any forge call', () => {
    const bin = path.join(dir, 'bin');
    const marker = path.join(dir, 'gh-invoked');
    writeBunCliStub(
      bin,
      'gh',
      `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(marker)}, 'called'); console.log("[]");`,
    );
    for (const args of [
      ['run', '--campaign-dir', dir, '--proposals-file', ''],
      ['run', '--campaign-dir', dir, '--proposals-file', '   '],
      ['run', '--campaign-dir', dir, '--proposals-file'],
      ['run', '--proposals-file', '--campaign-dir', dir],
      ['close', '--campaign-dir', dir, '--proposals-file', ''],
    ]) {
      const r = Bun.spawnSync(['bun', path.join(import.meta.dir, 'backlog-hygiene.ts'), ...args], {
        stderr: 'pipe',
        stdout: 'pipe',
        env: { ...process.env, PATH: prependPath(bin) },
      });
      expect(r.exitCode).toBe(2);
      expect(r.stderr.toString()).toContain('--proposals-file needs a value');
      expect(fs.existsSync(marker)).toBe(false);
    }
  });

  test('parseHygieneCli validates commands, --campaign-dir, --proposals-file, and --dry-run', () => {
    expect(parseHygieneCli(['run'])).toEqual({
      command: 'run',
      campaignDir: path.resolve(process.cwd(), '.blackhole'),
      opts: { dryRun: false, lane: undefined, proposalsFile: undefined },
    });
    expect(parseHygieneCli(['close', '--campaign-dir', dir, '--proposals-file', 'p.json', '--dry-run'])).toEqual({
      command: 'close',
      campaignDir: path.resolve(process.cwd(), dir),
      opts: { dryRun: true, lane: undefined, proposalsFile: 'p.json' },
    });
    for (const argv of [
      ['run', '--proposals-file', ''],
      ['run', '--proposals-file', '   '],
      ['run', '--proposals-file'],
      ['run', '--proposals-file', '--dry-run'],
      ['close', '--proposals-file', ''],
      ['close', '--proposals-file', '   '],
      ['close', '--proposals-file'],
      ['detect', '--proposals-file', ''],
    ]) {
      expect(() => parseHygieneCli(argv)).toThrow(UsageError);
      expect(() => parseHygieneCli(argv)).toThrow('--proposals-file needs a value');
    }
    for (const argv of [
      ['run', '--campaign-dir', ''],
      ['run', '--campaign-dir', '   '],
      ['run', '--campaign-dir'],
      ['detect', '--campaign-dir', ''],
    ]) {
      expect(() => parseHygieneCli(argv)).toThrow(UsageError);
      expect(() => parseHygieneCli(argv)).toThrow('--campaign-dir needs a value');
    }
    expect(() => parseHygieneCli(['close'])).toThrow('close requires --proposals-file <json>');
    expect(() => parseHygieneCli([])).toThrow(UsageError);
    expect(() => parseHygieneCli(['nope'])).toThrow(UsageError);
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED)('CLI dry-run prints the report line on the last stdout line', () => {
    // Dry-run via CLI subprocess with gh stub on PATH
    const bin = path.join(dir, 'bin');
    writeBunCliStub(bin, 'gh', 'console.log("[]");');
    const ok = Bun.spawnSync(
      ['bun', path.join(import.meta.dir, 'backlog-hygiene.ts'), 'run', '--dry-run', '--campaign-dir', dir],
      { stderr: 'pipe', stdout: 'pipe', env: { ...process.env, PATH: prependPath(bin) } },
    );
    expect(ok.exitCode).toBe(0);
    const lines = ok.stdout.toString().trim().split('\n');
    expect(lines[lines.length - 1]).toMatch(/^Backlog hygiene: released \d+, closed \d+, relabelled \d+/);
  });

  test('formatReportLine formats counts and optional notes cleanly', () => {
    expect(
      formatReportLine({
        released: 2,
        closed: 1,
        relabelled: 3,
        held: 1,
        unresolved: 4,
        appPassSkipped: true,
      }),
    ).toBe('Backlog hygiene: released 2, closed 1, relabelled 3, held 1, unresolved 4; app labels skipped: issue_labels.apps unset');
  });

  test('keeps phase:* labels on an open lease-less issue that has an in-flight queue entry', async () => {
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ issues: { '4': { status: 'in-flight', phase: 'implement' } } }),
    );
    const fake = makeFakeForge({
      issues: [
        makeIssue(4, { state: 'OPEN', labels: [{ name: 'phase:implement' }], updatedAt: new Date(NOW).toISOString() }),
        makeIssue(5, { state: 'OPEN', labels: [{ name: 'phase:plan' }], updatedAt: new Date(NOW).toISOString() }),
      ],
    });
    await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.filter((w) => w.op === 'labelRemove')).toEqual([
      { op: 'labelRemove', args: [{ type: 'issue', number: 5 }, ['phase:plan']] },
    ]);
  });

  test('sweeps stray phase:* labels on closed items and unclaimed open issues while keeping live claimed ones', async () => {
    const fake = makeFakeForge({
      issues: [
        makeIssue(1, { state: 'OPEN', labels: [{ name: 'in-progress:antigravity' }, { name: 'phase:implement' }], updatedAt: new Date(NOW).toISOString() }),
        makeIssue(2, { state: 'OPEN', labels: [{ name: 'phase:plan' }, { name: 'ready' }], updatedAt: new Date(NOW).toISOString() }),
        makeIssue(3, { state: 'CLOSED', labels: [{ name: 'phase:review' }] }),
      ],
      prs: [
        makePr(10, { state: 'MERGED', labels: ['phase:loop'] }),
        makePr(11, { state: 'OPEN', labels: ['phase:review'] }),
      ],
    });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    const removals = fake.writes.filter((w) => w.op === 'labelRemove');
    expect(removals).toEqual([
      { op: 'labelRemove', args: [{ type: 'issue', number: 2 }, ['phase:plan']] },
      { op: 'labelRemove', args: [{ type: 'issue', number: 3 }, ['phase:review']] },
      { op: 'labelRemove', args: [{ type: 'pr', number: 10 }, ['phase:loop']] },
    ]);
    expect(result.actions.some((a) => a.includes('cleared stray phase label(s) on issue #2'))).toBe(true);
  });
});

describe('state-label repair in run', () => {
  const FRESH = new Date(NOW).toISOString();
  const withClaimLabels = () => {
    const configPath = path.join(dir, 'config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    fs.writeFileSync(configPath, JSON.stringify({ ...config, claim_labels: ['in-progress:claude'] }));
  };
  const inFlightFixture = () => {
    withClaimLabels();
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ issues: { '1': { status: 'in-flight', phase: 'implement' } } }),
    );
    return makeFakeForge({ issues: [makeIssue(1, { labels: [{ name: 'kind/feature' }], updatedAt: FRESH })] });
  };

  test('repairs an in-flight entry that lacks its claim and phase', async () => {
    const fake = inFlightFixture();
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes).toEqual([
      { op: 'setPhase', args: [{ type: 'issue', number: 1 }, 'implement'] },
      { op: 'labelAdd', args: [{ type: 'issue', number: 1 }, ['in-progress:claude']] },
    ]);
    expect(result.actions).toContain('repaired state labels on #1: +in-progress:claude +phase:implement');
    expect(result.reportLine).toContain('state labels 1');
  });

  test('--dry-run plans the repair and writes nothing', async () => {
    const fake = inFlightFixture();
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, dryRun: true, peers: soloPeers });
    expect(fake.writes).toEqual([]);
    expect(result.actions).toContain('would repair state labels on #1: +in-progress:claude +phase:implement');
  });

  test('removes the claim label from a closed issue found by the targeted closed read', async () => {
    withClaimLabels();
    const fake = makeFakeForge({
      issues: [makeIssue(7, { state: 'CLOSED', labels: [{ name: 'in-progress:claude' }, { name: 'kind/bug' }] })],
    });
    await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes).toEqual([{ op: 'labelRemove', args: [{ type: 'issue', number: 7 }, ['in-progress:claude']] }]);
  });

  test('cleans a closed issue carrying both a stray phase label and a claim label in one run', async () => {
    withClaimLabels();
    const fake = makeFakeForge({
      issues: [makeIssue(7, { state: 'CLOSED', labels: [{ name: 'in-progress:claude' }, { name: 'phase:review' }] })],
    });
    await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes).toEqual([
      { op: 'labelRemove', args: [{ type: 'issue', number: 7 }, ['phase:review']] },
      { op: 'labelRemove', args: [{ type: 'issue', number: 7 }, ['in-progress:claude']] },
    ]);
  });

  test('an open list at its limit plans no state labels, even when an earlier pass wrote one of its issues', async () => {
    withClaimLabels();
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ issues: { '1': { status: 'in-flight', phase: 'implement' } } }),
    );
    const issues = Array.from({ length: ISSUE_LIMIT }, (_, i) =>
      makeIssue(i + 1, { labels: [{ name: 'kind/feature' }], updatedAt: FRESH }),
    );
    issues[1] = makeIssue(2, { labels: [{ name: 'kind/feature' }, { name: 'phase:plan' }], updatedAt: FRESH });
    const fake = makeFakeForge({ issues });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes).toEqual([{ op: 'labelRemove', args: [{ type: 'issue', number: 2 }, ['phase:plan']] }]);
    expect(result.reportLine).toContain('state labels held: open issue list incomplete');
  });

  test('reports an issue the planner holds', async () => {
    withClaimLabels();
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ issues: { '1': { status: 'in-flight', phase: 'implement' } } }),
    );
    const fake = makeFakeForge({
      issues: [makeIssue(1, { labels: [{ name: 'kind/feature' }, { name: 'in-progress:cursor' }, { name: 'phase:implement' }], updatedAt: FRESH })],
    });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes).toEqual([]);
    expect(result.actions).toContain('held state labels on #1: another-lane');
    expect(result.reportLine).toContain('state held 1');
  });

  test('a failing closed-issue read stops the run before any write', async () => {
    withClaimLabels();
    const fake = makeFakeForge({
      issues: [makeIssue(2, { labels: [{ name: 'phase:plan' }], updatedAt: FRESH })],
      failClosedLabelRead: true,
    });
    await expect(runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers })).rejects.toThrow('closed read failed');
    expect(fake.writes).toEqual([]);
  });

  test('notes an unset claim_labels when open issues carry in-progress labels', async () => {
    const fake = makeFakeForge({
      issues: [
        makeIssue(1, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }], updatedAt: FRESH }),
        makeIssue(2, { labels: [{ name: 'in-progress:claude' }, { name: 'kind/feature' }], updatedAt: FRESH }),
        makeIssue(3, { labels: [{ name: 'kind/feature' }], updatedAt: FRESH }),
      ],
    });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(result.reportLine).toContain('claim_labels unset: 2 open issues carry in-progress:*');
  });

  test('formatReportLine adds the state-label notes only when they are non-zero', () => {
    const base = { released: 0, closed: 0, relabelled: 0 };
    expect(formatReportLine(base)).toBe('Backlog hygiene: released 0, closed 0, relabelled 0, held 0, unresolved 0');
    expect(formatReportLine({ ...base, stateLabels: 3, stateDeferred: 2, stateCap: 30 })).toBe(
      'Backlog hygiene: released 0, closed 0, relabelled 0, held 0, unresolved 0; state labels 3; deferred 2 (cap 30)',
    );
  });

  test('warns 7-day inactive agent PRs, closes 3 days later keeping branches, and skips human/owner-approved PRs', async () => {
    const dayMs = 86_400_000;
    const ago = (d: number) => new Date(NOW - d * dayMs).toISOString();
    const fake = makeFakeForge({
      prs: [
        makePr(301, { headRefName: 'antigravity/issue-301', updatedAt: ago(8), labels: [] }),
        makePr(302, { headRefName: 'claude/issue-302', updatedAt: ago(3), labels: [] }),
        makePr(303, { headRefName: 'feat/human-pr', updatedAt: ago(20), labels: [] }),
        makePr(304, { headRefName: 'antigravity/issue-304', updatedAt: ago(20), labels: ['owner-approved'] }),
      ],
      comments: {
        301: [],
        302: [{ id: 1, body: staleAgentPrWarnBody(), createdAt: ago(3), authorAssociation: 'OWNER' }],
      },
    });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.map((w) => `${w.op}:${w.args[0]}`)).toEqual(['prComment:301', 'prClose:302', 'prComment:302']);
    expect(result.reportLine).toContain('stale agent PRs warned 1');
    expect(result.reportLine).toContain('stale agent PRs closed 1');
  });

  test('a stale PR whose issue is still queued, or that waits on a person, is neither warned nor closed', async () => {
    const old = new Date(NOW - 20 * 86_400_000).toISOString();
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '301': { status: 'ready', phase: 'review', pr: 301 }, '305': { status: 'ready', phase: 'implement' } } }));
    const fake = makeFakeForge({
      issues: [makeIssue(301, { updatedAt: FRESH }), makeIssue(305, { updatedAt: FRESH })],
      prs: [
        makePr(301, { headRefName: 'blackhole/issue-301', updatedAt: old, labels: [] }),
        makePr(302, { headRefName: 'claude/issue-302', updatedAt: old, labels: ['needs-chef'] }),
        makePr(303, { headRefName: 'claude/issue-303', updatedAt: old, labels: [] }),
        makePr(304, { headRefName: 'claude/issue-304-again', body: 'Closes #305', updatedAt: old, labels: [] }),
      ],
      comments: { 301: [], 302: [], 303: [], 304: [] },
    });
    await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.filter((w) => w.op.startsWith('pr')).map((w) => `${w.op}:${w.args[0]}`)).toEqual(['prComment:303']);
  });

  test('closes a quiet PR whose issue another PR finished, and names that PR', async () => {
    const quiet = new Date(NOW - 2 * 86_400_000).toISOString();
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'merged', phase: 'done', pr: 41 } } }));
    const prs = [makePr(40, { headRefName: 'blackhole/issue-7', body: 'Closes #7', updatedAt: quiet }), makePr(42, { headRefName: 'claude/issue-7', body: 'Closes #7', updatedAt: FRESH })];
    const dry = makeFakeForge({ prs });
    expect((await runHygiene(dir, { adapter: dry.adapter, now: NOW, peers: soloPeers, dryRun: true })).actions).toContain('would close agent PR #40, superseded by #41 (blackhole/issue-7, branch kept)');
    expect(dry.writes).toEqual([]);
    const fake = makeFakeForge({ prs });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.map((w) => `${w.op}:${w.args[0]}`)).toEqual(['prClose:40', 'prComment:40']);
    expect(String(fake.writes[1].args[1])).toContain('#41 finished the work');
    expect(result.reportLine).toContain('superseded agent PRs closed 1');
  });

  test('leaves a quiet follow-up of a merged PR open', async () => {
    const quiet = new Date(NOW - 30 * 3_600_000).toISOString();
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'merged', phase: 'done', pr: 41 } } }));
    const prs = [
      makePr(60, { headRefName: 'claude/issue-7', body: 'Closes #7', updatedAt: quiet }),
      makePr(61, { headRefName: 'claude/issue-7-part2', body: 'Follows #7', updatedAt: quiet }),
    ];
    const fake = makeFakeForge({ issues: [makeIssue(7, { updatedAt: FRESH })], prs });
    await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers });
    expect(fake.writes.filter((w) => w.op.startsWith('pr'))).toEqual([]);
  });
});

describe('hygiene write failures are reported and the pass continues', () => {
  const quiet = new Date(NOW - 20 * 86_400_000).toISOString();
  const reject = (message: string) => async (): Promise<never> => {
    throw new Error(message);
  };

  test('run applies the close proposals file and counts a failed close', async () => {
    const proposalsFile = path.join(dir, 'proposals.json');
    const refutations = [
      { attempt: 'Checked git log for revert', result: 'failed' },
      { attempt: 'Checked open follow-up issues', result: 'failed' },
    ];
    const proposal = (number: number) => ({ number, verdict: 'done', evidence: { pr: 90, covered: [{ item: 'x', file_line: 'src/x.ts:1' }], note: 'shipped' }, refutations });
    fs.writeFileSync(proposalsFile, JSON.stringify([proposal(1), proposal(2)]));
    const fake = makeFakeForge({
      issues: [makeIssue(1), makeIssue(2)],
      prs: [makePr(90, { state: 'MERGED', mergedAt: STALE, body: 'Closes #1, closes #2' })],
      failOn: { issueClose: 2 },
    });
    const result = await runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers, proposalsFile });
    expect(result.reportLine).toContain('closed 1');
    expect(result.failedCount).toBe(1);
    expect(fake.writes.filter((w) => w.op === 'issueClose').map((w) => w.args[0])).toEqual([1]);
  });

  test('an unusable close proposals file stops the run before any write', async () => {
    const malformed = path.join(dir, 'malformed.json');
    fs.writeFileSync(malformed, '{not json');
    const invalid = path.join(dir, 'invalid.json');
    fs.writeFileSync(invalid, JSON.stringify([{ verdict: 'done' }]));
    for (const proposalsFile of [path.join(dir, 'missing.json'), malformed, invalid]) {
      const fake = makeFakeForge({ issues: [makeIssue(1, { labels: [{ name: 'in-progress:claude' }] })] });
      await expect(runHygiene(dir, { adapter: fake.adapter, now: NOW, peers: soloPeers, proposalsFile })).rejects.toThrow();
      expect(fake.writes).toEqual([]);
    }
  });

  test('a superseded PR that cannot be closed and a stale PR that cannot be warned are named', async () => {
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'merged', phase: 'done', pr: 41 } } }));
    const fake = makeFakeForge({
      prs: [makePr(40, { headRefName: 'blackhole/issue-7', body: 'Closes #7', updatedAt: quiet }), makePr(50, { headRefName: 'claude/issue-50', updatedAt: quiet })],
      comments: { 50: [] },
    });
    const adapter: ForgeAdapter = { ...fake.adapter, prClose: reject('closing refused'), prComment: reject('comment refused') };
    const result = await runHygiene(dir, { adapter, now: NOW, peers: soloPeers });
    expect(result.actions).toContain('failed superseded agent PR #40: closing refused');
    expect(result.actions.some((a) => a.startsWith('failed stale agent PR #50 (') && a.endsWith('comment refused'))).toBe(true);
  });

  test('a forge without prClose reports each superseded PR', async () => {
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'merged', phase: 'done', pr: 41 } } }));
    const fake = makeFakeForge({ prs: [makePr(40, { headRefName: 'blackhole/issue-7', body: 'Closes #7', updatedAt: quiet })] });
    const adapter = { ...fake.adapter, prClose: undefined } as unknown as ForgeAdapter;
    const result = await runHygiene(dir, { adapter, now: NOW, peers: soloPeers });
    expect(result.actions).toContain('failed superseded agent PR #40: forge adapter does not support prClose');
  });

  test('a blank proposalsFile rejects with UsageError in runHygiene and runClose before any forge read or write', async () => {
    for (const proposalsFile of ['', '   ']) {
      let reads = 0;
      const fake = makeFakeForge({ issues: [makeIssue(1, { labels: [{ name: 'in-progress:claude' }] })] });
      const adapter: ForgeAdapter = {
        ...fake.adapter,
        issueList: async (filter) => {
          reads += 1;
          return fake.adapter.issueList(filter);
        },
        prList: async (filter) => {
          reads += 1;
          return fake.adapter.prList(filter);
        },
      };
      await expect(runHygiene(dir, { adapter, now: NOW, peers: soloPeers, proposalsFile })).rejects.toThrow(UsageError);
      await expect(runHygiene(dir, { adapter, now: NOW, peers: soloPeers, proposalsFile })).rejects.toThrow('--proposals-file needs a value');
      await expect(runClose(dir, proposalsFile, { adapter, peers: soloPeers })).rejects.toThrow(UsageError);
      await expect(runClose(dir, proposalsFile, { adapter, peers: soloPeers })).rejects.toThrow('--proposals-file needs a value');
      expect(reads).toBe(0);
      expect(fake.writes).toEqual([]);
    }
  });

  test('a stray phase label that cannot be cleared is named', async () => {
    const fake = makeFakeForge({ issues: [makeIssue(3, { state: 'CLOSED', labels: [{ name: 'phase:implement' }] })] });
    const adapter: ForgeAdapter = { ...fake.adapter, labelRemove: reject('label locked') };
    const result = await runHygiene(dir, { adapter, now: NOW, peers: soloPeers });
    expect(result.actions).toContain('failed phase clear on issue #3: label locked');
  });
});
