import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { UsageError } from './lib/claim-cli.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr } from './lib/forge-adapter/types.ts';
import { runStagedFolderCleanup } from './staged-folder-cleanup.ts';

const PLAN = '---\ntype: plan\nstatus: current\n---\n# Plan\n\nBody.\n';
const LANDED_PLAN = '---\ntype: plan\nstatus: archived\noutcome: implemented\n---\n# Plan\n\nBody.\n';

let tmp: string;
let repo: string;
let campaignDir: string;

const git = (args: string[]): string => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

const write = (rel: string, content: string): void => {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

const land = (files: Record<string, string>): void => {
  for (const [rel, content] of Object.entries(files)) write(rel, content);
  git(['add', '--', ...Object.keys(files)]);
  git(['commit', '-qm', 'docs']);
  git(['push', '-q', 'origin', 'main']);
};

const planEntry = (issue: number, extra: Record<string, unknown> = {}) => ({
  route: 'plan',
  sub_mode: null,
  produced_by: 'planner',
  declared_at: '2026-12-01T00:00:00Z',
  staged_path: `.blackhole/staged/${issue}/plan.md`,
  target_path: `documentation/plans/plan-${issue}.md`,
  target_kind: 'new_file',
  ...extra,
});

const stage = (issue: number, entries: unknown[] = [planEntry(issue)], files: Record<string, string> = { 'plan.md': PLAN }): void => {
  write(`.blackhole/staged/${issue}/manifest.json`, JSON.stringify({ issue, updated_at: 'x', entries }));
  for (const [name, content] of Object.entries(files)) write(`.blackhole/staged/${issue}/${name}`, content);
};

/** A finished issue: staged, carried to main with the status the carry step gives a plan. */
const finished = (issue: number): void => {
  stage(issue);
  land({ [`documentation/plans/plan-${issue}.md`]: LANDED_PLAN });
};

const exists = (issue: number): boolean => fs.existsSync(path.join(campaignDir, 'staged', String(issue)));

type Forge = { issues?: Record<number, Partial<ForgeIssue> | null | Error>; prs?: ForgePr[] | Error; prFiles?: Record<number, string[] | Error> };

let viewed: number[];
const forge = ({ issues = {}, prs = [], prFiles = {} }: Forge = {}): ForgeAdapter =>
  ({
    forge: 'github',
    repo: 'owner/repo',
    issueView: async (n: number) => {
      viewed.push(n);
      const hit = issues[n];
      if (hit instanceof Error) throw hit;
      return hit === null ? null : { number: n, state: 'CLOSED', ...hit };
    },
    prList: async () => {
      if (prs instanceof Error) throw prs;
      return prs;
    },
    prFiles: async (n: number) => {
      const files = prFiles[n] ?? [];
      if (files instanceof Error) throw files;
      return files;
    },
  }) as unknown as ForgeAdapter;

const openPr = (number: number): ForgePr => ({
  number,
  title: 'open',
  body: '',
  headRefName: `claude/issue-${number}`,
  headRefOid: 'a'.repeat(40),
  baseRefName: 'main',
  headRepoIsFork: false,
  state: 'OPEN',
  mergedAt: null,
}) as ForgePr;

const run = (args: string[] = [], adapter = forge()) =>
  runStagedFolderCleanup(['--campaign-dir', campaignDir, '--repo-root', repo, ...args], { adapter });

beforeEach(() => {
  viewed = [];
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'staged-cleanup-')));
  repo = path.join(tmp, 'repo');
  campaignDir = path.join(repo, '.blackhole');
  fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q', '--bare', path.join(tmp, 'remote.git')]);
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  git(['remote', 'add', 'origin', path.join(tmp, 'remote.git')]);
  write('.blackhole/config.json', JSON.stringify({ repo: 'owner/repo', forge: 'github' }));
  land({ 'README.md': 'x\n' });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('staged-folder-cleanup deletes finished folders', () => {
  test('a closed issue whose documents are on the target branch, with no queue row', async () => {
    finished(7);
    const report = await run();
    expect(report.deleted).toEqual([7]);
    expect(exists(7)).toBe(false);
    expect(fs.existsSync(path.join(campaignDir, 'staged'))).toBe(true);
    expect(fs.readdirSync(path.join(campaignDir, '.tmp'))).toEqual([]);
  });

  test('sweeps every older finished folder, or only --issue', async () => {
    finished(7);
    finished(8);
    expect((await run(['--issue', '8'])).deleted).toEqual([8]);
    expect(exists(7)).toBe(true);
    expect((await run()).deleted).toEqual([7]);
  });

  test('an appended row that is in the target index counts as carried', async () => {
    const row = '| ADR-007-a.md | A | adr | accepted | on ADR acceptance |';
    const entry = planEntry(7, { route: 'design', target_kind: 'append_row', target_path: 'documentation/decisions/INDEX.md', staged_path: '.blackhole/staged/7/row.md' });
    stage(7, [entry], { 'row.md': row });
    land({ 'documentation/decisions/INDEX.md': `| path | summary | type | status | review_trigger |\n|---|---|---|---|---|\n${row}\n` });
    expect((await run()).deleted).toEqual([7]);
  });

  test('--dry-run names the folder and leaves it', async () => {
    finished(7);
    const report = await run(['--dry-run']);
    expect(report).toMatchObject({ dryRun: true, deleted: [7] });
    expect(exists(7)).toBe(true);
  });

  test('stops at the per-run limit and says how many wait', async () => {
    finished(7);
    finished(8);
    const report = await runStagedFolderCleanup(['--campaign-dir', campaignDir, '--repo-root', repo], { adapter: forge(), limit: 1 });
    expect(report.deleted).toEqual([7]);
    expect(report.kept).toEqual({ 'next-run': [8] });
    expect(exists(8)).toBe(true);
  });
});

describe('staged-folder-cleanup keeps and reports', () => {
  const keptAs = async (reason: string, adapter = forge()): Promise<void> => {
    const report = await run([], adapter);
    expect(report.deleted).toEqual([]);
    expect(report.kept).toEqual({ [reason]: [7] });
    expect(exists(7)).toBe(true);
  };

  test('a document that never landed', async () => {
    stage(7);
    await keptAs('not-carried');
    expect(viewed).toEqual([]);
  });

  test.each(['plan', 'design', 'review', 'analyze'])('a target that holds a different %s document, also when the queue says merged', async (route) => {
    stage(7, [planEntry(7, { route })]);
    write('.blackhole/queue.json', JSON.stringify({ issues: { 7: { status: 'merged' } } }));
    land({ 'documentation/plans/plan-7.md': '# Another plan\n' });
    const report = await run();
    expect(report.deleted).toEqual([]);
    expect(Object.values(report.kept)).toEqual([[7]]);
    expect(exists(7)).toBe(true);
  });

  test('a waived entry, even one whose document landed', async () => {
    finished(7);
    stage(7, [planEntry(7, { waiver_reason: 'not needed' })]);
    await keptAs('waived');
  });

  test('a file the manifest does not list', async () => {
    finished(7);
    write('.blackhole/staged/7/notes/extra.md', 'only copy');
    await keptAs('unlisted-file');
  });

  test('an interrupted write', async () => {
    finished(7);
    write('.blackhole/staged/7/manifest.json.tmp', '{');
    await keptAs('unlisted-file');
  });

  test('a listed file that is missing, so nothing can be compared', async () => {
    finished(7);
    fs.rmSync(path.join(campaignDir, 'staged/7/plan.md'));
    await keptAs('staged-file-missing');
  });

  test('an entry that points outside its folder', async () => {
    finished(7);
    write('.blackhole/plans/issue-7.md', PLAN);
    stage(7, [planEntry(7, { staged_path: '.blackhole/plans/issue-7.md' })], {});
    fs.rmSync(path.join(campaignDir, 'staged/7/plan.md'));
    await keptAs('path-outside-folder');
  });

  test('a symlink in the folder, or as the folder', async () => {
    finished(7);
    fs.renameSync(path.join(campaignDir, 'staged/7/plan.md'), path.join(tmp, 'plan.md'));
    fs.symlinkSync(path.join(tmp, 'plan.md'), path.join(campaignDir, 'staged/7/plan.md'));
    await keptAs('symlink');
    fs.rmSync(path.join(campaignDir, 'staged/7'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'real'));
    fs.symlinkSync(path.join(tmp, 'real'), path.join(campaignDir, 'staged/7'));
    await keptAs('symlink');
  });

  test.each([
    ['no entries', JSON.stringify({ issue: 7, entries: [] })],
    ['a zero-byte manifest', ''],
    ['a bare array', JSON.stringify([planEntry(7)])],
    ['a manifest of another issue', JSON.stringify({ issue: 8, entries: [planEntry(7)] })],
  ])('%s', async (_name, manifest) => {
    finished(7);
    write('.blackhole/staged/7/manifest.json', manifest);
    await keptAs('manifest-unusable');
  });

  test('an open issue, although its documents landed', async () => {
    finished(7);
    write('.blackhole/queue.json', JSON.stringify({ issues: { 7: { status: 'merged' } } }));
    await keptAs('issue-open', forge({ issues: { 7: { state: 'OPEN' } } }));
  });

  test('a number the forge does not hold as an issue', async () => {
    finished(7);
    await keptAs('issue-not-found', forge({ issues: { 7: null } }));
    await keptAs('issue-not-found', forge({ issues: { 7: { pullRequest: true } } }));
  });

  test('every candidate once the forge cannot be read, after one failed call', async () => {
    finished(7);
    finished(8);
    const report = await run([], forge({ issues: { 7: new Error('rate limit') } }));
    expect(report.kept).toEqual({ 'forge-unreadable': [7, 8] });
    expect(report.errors.join()).toContain('rate limit');
    expect(viewed).toEqual([7]);
  });

  test('a folder an open pull request edits', async () => {
    finished(7);
    finished(8);
    const report = await run([], forge({ prs: [openPr(90)], prFiles: { 90: ['.blackhole/staged/7/plan.md', 'src/a.ts'] } }));
    expect(report).toMatchObject({ deleted: [8], kept: { 'open-pull-request': [7] } });
    expect(exists(7)).toBe(true);
  });

  test('every candidate when the open pull requests, or the files of one, cannot be read', async () => {
    finished(7);
    await keptAs('open-pull-requests-unknown', forge({ prs: new Error('down') }));
    await keptAs('open-pull-requests-unknown', forge({ prs: [openPr(90)], prFiles: { 90: new Error('down') } }));
    expect(viewed).toEqual([]);
  });

  test('a folder that changed while the forge was read', async () => {
    finished(7);
    const adapter = forge();
    const view = adapter.issueView.bind(adapter);
    adapter.issueView = async (n) => {
      write('.blackhole/staged/7/late.md', 'new work');
      return view(n);
    };
    await keptAs('unlisted-file', adapter);
  });
});

describe('staged-folder-cleanup refuses to run', () => {
  test('on bad flags', async () => {
    await expect(run(['--bogus'])).rejects.toThrow(UsageError);
    await expect(run(['--issue', '0'])).rejects.toThrow(UsageError);
    await expect(run(['--issue'])).rejects.toThrow(UsageError);
    await expect(run(['--dry-run', 'true'])).rejects.toThrow(UsageError);
  });

  test('when the target branch cannot be read', async () => {
    finished(7);
    write('.blackhole/config.json', JSON.stringify({ repo: 'owner/repo', forge: 'github', target_branch: 'gone' }));
    await expect(run()).rejects.toThrow('origin/gone');
    expect(exists(7)).toBe(true);
  });

  test('when tracked state is behind the target branch', async () => {
    finished(7);
    git(['add', '-f', '.blackhole']);
    git(['commit', '-qm', 'state']);
    git(['push', '-q', 'origin', 'main']);
    git(['reset', '-q', '--hard', 'HEAD~1']);
    stage(7);
    git(['add', '-f', '.blackhole/staged']);
    await expect(run()).rejects.toThrow('behind origin/main');
    expect(exists(7)).toBe(true);
  });

  test('never touches the forge when nothing is staged', async () => {
    expect(await run([], forge({ prs: new Error('down') }))).toMatchObject({ swept: 0, deleted: [], kept: {}, errors: [] });
  });
});
