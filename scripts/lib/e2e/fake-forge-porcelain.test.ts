import { describe, expect, test } from 'bun:test';
import { PORCELAIN_HANDLERS, porcelain, porcelainForm, resolveBranchPr } from './fake-forge-porcelain.ts';
import { FIXED_TIME, type ForgeState } from './fake-forge-state.ts';

const sampleState = (): ForgeState => ({
  repo: 'acme/widgets',
  issues: [{ number: 1, title: 'Bug', body: 'Details', labels: ['bug'] }],
  prs: [
    { number: 10, title: 'Old closed', state: 'closed', head: { ref: 'feat/x', sha: '1'.repeat(40), repo: { full_name: 'acme/widgets' } } },
    { number: 11, title: 'Open PR', state: 'open', head: { ref: 'feat/x', sha: '2'.repeat(40), repo: { full_name: 'acme/widgets' } }, mergeable: true },
    { number: 12, title: 'Merged PR', state: 'closed', merged_at: FIXED_TIME, head: { ref: 'feat/done', sha: '3'.repeat(40), repo: { full_name: 'acme/widgets' } } },
  ],
  checkRuns: {
    ['2'.repeat(40)]: [
      { id: 1, name: 'lint', status: 'completed', conclusion: 'success' },
      { id: 2, name: 'test', status: 'in_progress', conclusion: null },
    ],
  },
  statuses: {
    ['2'.repeat(40)]: [{ context: 'deploy', state: 'neutral' }],
  },
});

describe('fake-forge-porcelain', () => {
  test('PORCELAIN_HANDLERS covers every supported issue and pr subcommand', () => {
    expect(Object.keys(PORCELAIN_HANDLERS).sort()).toEqual([
      'issue list',
      'issue view',
      'pr checks',
      'pr create',
      'pr diff',
      'pr edit',
      'pr list',
      'pr merge',
      'pr view',
    ]);
  });

  test('porcelainForm maps valid commands and returns null for unsupported forms or invalid flags', () => {
    const state = sampleState();
    expect(porcelainForm(state, ['repo', 'view'], {})).toBeNull();
    expect(porcelainForm(state, ['issue', 'view', '1', '--json', 'nope'], {})).toBeNull();
    expect(porcelainForm(state, ['pr', 'list', '--limit', '0'], {})).toBeNull();

    const edited = porcelainForm(state, ['pr', 'edit', '11', '-t', 'Renamed', '--base', 'release'], {});
    expect(edited && 'argv' in edited).toBe(true);
    if (edited && 'argv' in edited) {
      expect(edited.argv).toEqual(['api', '-X', 'PATCH', 'repos/acme/widgets/pulls/11', '--input', '-']);
      expect(JSON.parse(edited.stdin)).toEqual({ title: 'Renamed', base: 'release' });
      expect(edited.render('{}')).toBe('https://github.com/acme/widgets/pull/11\n');
    }

    const created = porcelainForm(state, ['pr', 'create', '-t', 'New', '-H', 'feat/y'], {});
    expect(created && 'argv' in created).toBe(true);
    if (created && 'argv' in created) {
      expect(JSON.parse(created.stdin)).toEqual({ title: 'New', body: '', head: 'feat/y', base: 'main' });
      expect(created.render('{"number":13}')).toBe('https://github.com/acme/widgets/pull/13\n');
    }
  });

  test('pr merge refuses missing method or already merged PR, and accepts --delete-branch', () => {
    const state = sampleState();
    expect(porcelainForm(state, ['pr', 'merge', '11'], {})).toEqual({
      answer: { status: 1, stdout: '', stderr: '--merge, --rebase, or --squash required when not running interactively\n' },
    });
    expect(porcelainForm(state, ['pr', 'merge', '12', '--squash'], {})).toEqual({
      answer: { status: 1, stdout: '', stderr: 'Pull request acme/widgets#12 was already merged\n' },
    });
    expect(porcelainForm(state, ['pr', 'merge', '11', '--squash', '--rebase'], {})).toBeNull();

    const mapped = porcelainForm(state, ['pr', 'merge', '11', '--squash', '-d', '--match-head-commit', '2'.repeat(40)], {});
    expect(mapped && 'argv' in mapped).toBe(true);
    if (mapped && 'argv' in mapped) {
      expect(JSON.parse(mapped.stdin)).toEqual({ merge_method: 'squash', sha: '2'.repeat(40) });
      expect(mapped.render('{}')).toBe('✓ Merged pull request acme/widgets#11\n');
    }
  });

  test('pr checks buckets statuses (pass/pending/skipping/fail) and pr diff delegates to ctx.diff', () => {
    const state = sampleState();
    const pending = porcelainForm(state, ['pr', 'checks', '11'], {});
    expect(pending).toEqual({
      answer: { status: 8, stdout: 'lint\tpass\t0\t\ntest\tpending\t0\t\ndeploy\tskipping\t0\t\n', stderr: '' },
    });
    expect(porcelainForm(state, ['pr', 'checks', '999'], {})).toEqual({
      answer: { status: 1, stdout: '', stderr: 'could not find pull request #999\n' },
    });
    expect(porcelainForm(state, ['pr', 'checks', '12'], {})).toEqual({
      answer: { status: 1, stdout: '', stderr: "no checks reported on the 'feat/done' branch\n" },
    });

    expect(porcelainForm(state, ['pr', 'diff', '11'], {})).toBeNull();
    expect(porcelainForm(state, ['pr', 'diff', '11'], { diff: (b, h) => `${b}...${h}\n` })).toEqual({
      answer: { status: 0, stdout: 'main...feat/x\n', stderr: '' },
    });
  });

  test('porcelain enforces --jq rules with and without host jq', () => {
    const state = sampleState();
    expect(porcelain(state, ['pr', 'view', '11', '--jq', '.title'], {})).toBeNull();
    expect(porcelain(state, ['pr', 'list', '--json', 'title', '--jq', '.[0].title'], {})).toBeNull();
    const viewPath = porcelain(state, ['pr', 'view', '11', '--json', 'title', '-q', '.title'], {});
    expect(viewPath && 'jq' in viewPath ? viewPath.jq : null).toBe('.title');

    const withHostJq = porcelain(state, ['pr', 'list', '--json', 'title', '--jq', '.[0].title'], { jq: () => ({ ok: true, out: 'Open PR\n' }) });
    expect(withHostJq && 'jq' in withHostJq ? withHostJq.jq : null).toBe('.[0].title');
  });

  test('resolveBranchPr resolves current/named branches, prefers open PR, and handles detached HEAD and missing PRs', () => {
    const state = sampleState();
    expect(resolveBranchPr(state, ['pr', 'view', '--json', 'title'], { branch: 'feat/x' })).toEqual(['pr', 'view', '11', '--json', 'title']);
    expect(resolveBranchPr(state, ['pr', 'checks', 'feat/done'], {})).toEqual(['pr', 'checks', '12']);
    expect(resolveBranchPr(state, ['pr', 'view', '#11'], {})).toEqual(['pr', 'view', '#11']);
    expect(resolveBranchPr(state, ['pr', 'view', 'https://github.com/acme/widgets/pull/11'], {})).toEqual([
      'pr',
      'view',
      'https://github.com/acme/widgets/pull/11',
    ]);
    expect(resolveBranchPr(state, ['pr', 'diff'], {})).toMatchObject({ status: 1, stderr: expect.stringContaining('not on any branch') });
    expect(resolveBranchPr(state, ['pr', 'view', 'missing-branch'], {})).toMatchObject({
      status: 1,
      stderr: 'no pull requests found for branch "missing-branch"\n',
    });
  });
});
