import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runRecord } from './campaign-record.ts';
import { makeTempDir } from './lib/fs.ts';
import { validateStateWrite } from './lib/state-write-guard.ts';
import { runGit } from './lib/test-fixtures.ts';

// CLI exit-code contract for scripts/route-artifacts.ts against tmp campaign dirs.
const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'route-artifacts.ts');

let dir: string;
beforeEach(() => { dir = makeTempDir('route-artifacts'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const write = (rel: string, data: unknown) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
};
const config = (docs: Record<string, unknown> | undefined) => write('config.json', docs ? { docs_governance: docs } : {});
const ON = { enabled: true };
const route = (flags: Record<string, unknown> = {}) =>
  write('findings-ledger.json', { routing_decisions: [{ id: 'R-00001', issue_ref: 7, route: flags }] });
const approval = (issueNum = 7, bodyHash = 'hash-7') =>
  write('owner-decisions.json', {
    decisions: [{ date: '2026-12-01', text: 'Approve concept → Approve', refs: [issueNum], concept_approval: { issue: issueNum, body_hash: bodyHash } }],
  });
const manifest = (...routes: Array<[string, string]>) =>
  write('staged/7/manifest.json', {
    issue: 7, updated_at: 'x',
    entries: routes.map(([r, target]) => ({
      route: r, sub_mode: null, produced_by: 'planner', declared_at: 'x',
      staged_path: `.blackhole/staged/7/${r}.md`, target_path: target, target_kind: 'new_file',
    })),
  });

const run = async (args: string[]) => {
  const proc = Bun.spawn(['bun', 'run', script, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};
const dispatch = () => run(['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch']);

describe('route-artifacts CLI — usage', () => {
  test('missing --issue exits 2', async () => {
    expect((await run(['--campaign-dir', dir, '--phase', 'dispatch'])).code).toBe(2);
  });
  test('valueless --issue exits 2 and does not coerce true to issue #1', async () => {
    config({ enabled: false });
    write('findings-ledger.json', { routing_decisions: [{ id: 'R-00001', issue_ref: 1, route: {} }] });

    for (const args of [
      ['--issue', '--campaign-dir', dir, '--phase', 'dispatch'],
      ['--campaign-dir', dir, '--phase', 'dispatch', '--issue'],
    ]) {
      const r = await run(args);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('Usage:');
      expect(r.stderr).not.toContain('issue #1');
    }
  });
  test.each(['', '   ', '0', '-1', '1.5', 'abc', 'x'])('invalid --issue %j exits 2', async (badIssue) => {
    config({ enabled: false });
    write('findings-ledger.json', { routing_decisions: [{ id: 'R-00001', issue_ref: 1, route: {} }] });
    const r = await run(['--issue', badIssue, '--campaign-dir', dir, '--phase', 'dispatch']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Usage:');
  });
  test('missing --campaign-dir exits 2', async () => {
    expect((await run(['--issue', '7', '--phase', 'dispatch'])).code).toBe(2);
  });
  test('valueless or blank --campaign-dir exits 2', async () => {
    for (const args of [
      ['--issue', '7', '--campaign-dir', '--phase', 'dispatch'],
      ['--issue', '7', '--campaign-dir', '', '--phase', 'dispatch'],
      ['--issue', '7', '--campaign-dir', '   ', '--phase', 'dispatch'],
    ]) {
      const r = await run(args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('Usage:');
    }
  });
  test('invalid --phase exits 2', async () => {
    expect((await run(['--issue', '7', '--campaign-dir', dir, '--phase', 'merge'])).code).toBe(2);
  });
  test('--phase pr without --diff-file exits 2', async () => {
    expect((await run(['--issue', '7', '--campaign-dir', dir, '--phase', 'pr'])).code).toBe(2);
  });
  test('valueless or blank --diff-file exits 2 in pr and dispatch phases', async () => {
    config({ enabled: false });
    route();
    for (const args of [
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'pr', '--diff-file'],
      ['--issue', '7', '--campaign-dir', dir, '--diff-file', '--phase', 'pr'],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'pr', '--diff-file', ''],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'pr', '--diff-file', '   '],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch', '--diff-file'],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch', '--diff-file', ''],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch', '--diff-file', '   '],
    ]) {
      const r = await run(args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('Usage:');
    }
  });
  test('valueless or blank --base-ref exits 2', async () => {
    config({ enabled: false });
    route();
    for (const args of [
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch', '--base-ref'],
      ['--issue', '7', '--campaign-dir', dir, '--base-ref', '--phase', 'dispatch'],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch', '--base-ref', ''],
      ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch', '--base-ref', '   '],
    ]) {
      const r = await run(args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('Usage:');
    }
  });
});

describe('route-artifacts CLI — campaign dir validity', () => {
  test('missing config.json exits 2, never skipped', async () => {
    const r = await dispatch();
    expect(r.code).toBe(2);
    expect(r.stdout).not.toContain('skipped');
  });
  test('nonexistent campaign dir exits 2', async () => {
    expect((await run(['--issue', '7', '--campaign-dir', path.join(dir, 'nope', '.blackhole'), '--phase', 'dispatch'])).code).toBe(2);
  });
  test('relative campaign dir exits 2', async () => {
    expect((await run(['--issue', '7', '--campaign-dir', '.blackhole', '--phase', 'dispatch'])).code).toBe(2);
  });
});

describe('route-artifacts CLI — governance gate', () => {
  test('enabled not true skips manifest check with exit 0 for plain issue', async () => {
    config({ enabled: false }); route();
    const r = await dispatch();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('skipped');
  });
  test('an absent docs_governance block checks the manifest, and names the command when the plan only has to be staged', async () => {
    config(undefined); route();
    const gap = 'route-artifacts: issue #7 (V-AUTO-03): route "plan" has no staged manifest entry';
    expect((await dispatch()).stderr.trim()).toBe(gap);
    write('plans/issue-7.md', '# Plan\n');
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(gap);
    expect(r.stderr).toContain('run scripts/stage-document.ts plan --issue 7');
  });
  test('a plan edited after it was staged is refused until it is staged again', async () => {
    config(undefined); route(); manifest(['plan', 'documentation/plans/p.md']);
    write('staged/7/plan.md', '---\ntype: plan\n---\n\n# Plan\n');
    write('plans/issue-7.md', '---\ntrack: quick\n---\n\n# Plan\n');
    expect((await dispatch()).code).toBe(0);
    write('plans/issue-7.md', '---\ntrack: quick\n---\n\n# Plan\n\n## Plan Critic Results\n');
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('older than its working copy: run scripts/stage-document.ts plan --issue 7');
  });
  test('a legacy write_governance false is ignored: the gate stays active and does not skip', async () => {
    config({ enabled: true, write_governance: false }); route();
    const r = await dispatch();
    expect(r.stdout.includes('skipped')).toBe(false);
    expect(r.code).toBe(1);
  });
  test('docs_governance.enabled: false still refuses unapproved needs_design (exits 1)', async () => {
    config({ enabled: false }); route({ needs_design: true, body_hash: 'hash-7' });
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): needs_design: no owner concept approval for this issue and body hash');
  });
  test('docs_governance.enabled: false still refuses missing route (exits 1)', async () => {
    config({ enabled: false });
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): no route recorded');
  });
  test.each([
    ['needs_research', 'plans/issue-7-research.md'],
    ['needs_investigation', 'plans/issue-7-investigation.md'],
    ['needs_analysis', 'plans/issue-7-analysis.md'],
  ] as const)('docs_governance.enabled: false checks non-empty %s note', async (flag, noteRel) => {
    config({ enabled: false }); route({ [flag]: true });
    const missing = await dispatch();
    expect(missing.code).toBe(1);
    expect(missing.stderr.trim()).toBe(`route-artifacts: issue #7 (V-AUTO-03): ${flag}: investigator output missing`);

    write(noteRel, '   \n');
    const empty = await dispatch();
    expect(empty.code).toBe(1);
    expect(empty.stderr.trim()).toBe(`route-artifacts: issue #7 (V-AUTO-03): ${flag}: investigator output missing`);

    write(noteRel, '# Findings\nReal evidence.\n');
    expect((await dispatch()).code).toBe(0);
  });
  // Same truth table as the shared resolver (carry-staged-artifacts.test.ts) so the call sites cannot drift.
  test.each([
    ['empty block', {}, false],
    ['enabled not a boolean', { enabled: 'yes' }, true],
    ['enabled unset, legacy write_governance true', { write_governance: true }, false],
    ['enabled true', { enabled: true }, false],
    ['enabled true, legacy write_governance false', { enabled: true, write_governance: false }, false],
  ] as Array<[string, Record<string, unknown>, boolean]>)('%s: skipped=%p', async (_n, block, skipped) => {
    config(block); route();
    const r = await dispatch();
    expect(r.stdout.includes('skipped')).toBe(skipped);
    // Active gate with no manifest for plain route is a V-AUTO-03 failure, never a silent pass.
    expect(r.code).toBe(skipped ? 0 : 1);
  });
});

describe('route-artifacts CLI — dispatch (governance on)', () => {
  test('absent manifest is a gap, never a skip', async () => {
    config(ON); route();
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): route "plan" has no staged manifest entry');
  });
  test('absent route is a gap, never a skip', async () => {
    config(ON);
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): no route recorded');
  });
  test('distinct reason lines for park and concept-approval refusals', async () => {
    config(ON);
    route({ needs_clarification: true });
    manifest(['plan', 'documentation/plans/p.md']);
    expect((await dispatch()).stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): needs_clarification: park');

    route({ needs_split: true });
    expect((await dispatch()).stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): needs_split: park');

    route({ needs_brainstorm: true, body_hash: 'hash-7' });
    manifest(['plan', 'documentation/plans/p.md']);
    expect((await dispatch()).stderr.trim()).toBe(
      'route-artifacts: issue #7 (V-AUTO-03): needs_brainstorm: no owner concept approval for this issue and body hash',
    );
  });
  test('promised design route without a staged design entry exits 1', async () => {
    config(ON); route({ needs_design: true, body_hash: 'hash-7' }); approval(7, 'hash-7');
    manifest(['plan', 'documentation/plans/p.md']);
    const r = await dispatch();
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('route-artifacts: issue #7 (V-AUTO-03): route "design" has no staged manifest entry');
  });
  test('concept approval mismatches and malformed rows fail closed', async () => {
    config(ON); route({ needs_design: true, body_hash: 'hash-7' });
    manifest(['plan', 'documentation/plans/p.md'], ['design', 'documentation/decisions/ADR-1.md']);
    approval(7, 'old-hash');
    expect((await dispatch()).code).toBe(1);

    write('owner-decisions.json', { decisions: [{ date: '2026-12-01', text: 'bad', concept_approval: { issue: '7', body_hash: 'hash-7' } }] });
    expect((await dispatch()).code).toBe(1);

    write('owner-decisions.json', '{broken');
    expect((await dispatch()).code).toBe(1);
  });
  test('every promised route staged and concept-approved exits 0', async () => {
    config(ON); route({ needs_design: true, body_hash: 'hash-7' }); approval(7, 'hash-7');
    manifest(['plan', 'documentation/plans/p.md'], ['design', 'documentation/decisions/ADR-1.md']);
    expect((await dispatch()).code).toBe(0);
  });
});

describe('route-artifacts CLI — pr phase', () => {
  const pr = (diff: string) => {
    write('diff.txt', diff);
    return run(['--issue', '7', '--campaign-dir', dir, '--phase', 'pr', '--diff-file', path.join(dir, 'diff.txt')]);
  };
  test('every staged target in the diff exits 0', async () => {
    config(ON); route(); manifest(['plan', 'documentation/plans/p.md']);
    expect((await pr('src/a.ts\ndocumentation/plans/p.md\n')).code).toBe(0);
  });
  test('a staged target missing from the diff exits 1', async () => {
    config(ON); route(); manifest(['plan', 'documentation/plans/p.md']);
    const r = await pr('src/a.ts\n');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('documentation/plans/p.md');
  });
  test('absent manifest exits 1', async () => {
    config(ON); route();
    expect((await pr('src/a.ts\n')).code).toBe(1);
  });
});

describe('route-artifacts CLI — pr phase of an issue whose first pull request landed its document', () => {
  const target = 'documentation/plans/p.md';
  const staged = '---\ntype: plan\nstatus: current\n---\n\n# Plan\n\nTwo pull requests.\n';
  const landed = '---\ntype: plan\nstatus: archived\nlast_updated: 2026-12-23\n---\n\n# Plan\n\nTwo pull requests.\n';

  /** A checkout whose `ref` holds `onBase` at the target; the campaign stages `inStaging` for it. */
  const check = async (onBase: string | null, inStaging: string | null, opts: { ref?: string; args?: string[]; to?: string } = {}) => {
    const to = opts.to ?? target;
    write('.blackhole/config.json', { target_branch: 'main' });
    write('.blackhole/findings-ledger.json', { routing_decisions: [{ id: 'R-00001', issue_ref: 7, route: {} }] });
    write('.blackhole/staged/7/manifest.json', { issue: 7, updated_at: 'x', entries: [{ route: 'plan', sub_mode: null, produced_by: 'planner', declared_at: 'x', staged_path: '.blackhole/staged/7/plan.md', target_path: to, target_kind: 'new_file' }] });
    if (inStaging !== null) write('.blackhole/staged/7/plan.md', inStaging);
    write('.blackhole/diff.txt', 'src/a.ts\n');
    write('.gitignore', '.blackhole/\n');
    if (onBase !== null) write(to, onBase);
    runGit(dir, ['init', '--quiet', '-b', 'work']);
    runGit(dir, ['add', '-A']);
    runGit(dir, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'base']);
    runGit(dir, ['update-ref', opts.ref ?? 'refs/remotes/origin/main', 'HEAD']);
    return run(['--issue', '7', '--campaign-dir', path.join(dir, '.blackhole'), '--phase', 'pr', '--diff-file', path.join(dir, '.blackhole/diff.txt'), ...(opts.args ?? [])]);
  };

  test('passes when the base holds the staged text, whatever its frontmatter became', async () => {
    expect(await check(landed, staged)).toMatchObject({ code: 0, stderr: '' });
  });
  test.each([
    ['the base holds another text', landed.replace('Two', 'Three'), staged],
    ['the base does not hold the target', null, staged],
    ['the staged file is gone', landed, null],
    ['both documents are empty', '---\ntype: plan\n---\n', '---\ntype: plan\n---\n'],
  ] as const)('is refused when %s', async (_name, onBase, inStaging) => {
    const r = await check(onBase, inStaging);
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(`route-artifacts: issue #7 (V-AUTO-03): staged target ${target} is not in the PR diff, and origin/main does not hold the staged text`);
  });
  test.each([
    ['Proposed', 'accepted', 'accepted'],
    ['proposed', 'proposed', null],
    ['accepted', 'proposed', null],
    ['superseded', 'accepted', null],
    ['proposed  # owner to decide', 'accepted', 'accepted'],
    ['"proposed" # owner to decide', 'accepted', 'accepted'],
    ['proposed<!-- owner to decide -->', 'accepted', 'accepted'],
    ['proposed', 'proposed  <!-- awaiting owner -->', null],
    ['proposed', 'proposed<!-- awaiting owner -->', null],
    ['proposed#1', 'accepted', null],
    ['proposed', '', 'without a status'],
    ['proposed', '# to be decided', 'without a status'],
  ])('an ADR that is "%s" on the base and staged as "%s" is refused as %p', async (onBase, inStaging, named) => {
    const to = 'documentation/decisions/ADR-001-one-queue.md';
    const adr = (status: string) => `---\ntype: adr\nstatus: ${status}\n---\n\n# ADR-001\n\nUse one queue.\n`;
    const r = await check(adr(onBase), adr(inStaging), { to });
    expect(r.code).toBe(named ? 1 : 0);
    expect(r.stderr.trim()).toBe(named ? `route-artifacts: issue #7 (V-AUTO-03): staged target ${to} is not in the PR diff, and origin/main holds the ADR as proposed while the staged copy is ${named}` : '');
  });
  test('passes for another document that is proposed on the base and accepted in staging', async () => {
    const plan = (status: string) => `---\ntype: plan\nstatus: ${status}\n---\n\n# Plan\n\nOne step.\n`;
    expect((await check(plan('proposed'), plan('accepted'))).code).toBe(0);
  });
  test('passes for a landed document larger than the default output buffer', async () => {
    const long = `${staged}${'A line of the plan.\n'.repeat(60_000)}`;
    expect((await check(long, long)).code).toBe(0);
  });
  test('reads the branch a stacked pull request targets when --base-ref names it', async () => {
    const parent = 'refs/remotes/origin/claude/issue-6';
    expect((await check(landed, staged, { ref: parent })).code).toBe(1);
    expect((await run(['--issue', '7', '--campaign-dir', path.join(dir, '.blackhole'), '--phase', 'pr', '--diff-file', path.join(dir, '.blackhole/diff.txt'), '--base-ref', 'origin/claude/issue-6'])).code).toBe(0);
  });
  test.each([[[]], [['-x']], [['a b']]])('--base-ref with %j exits 2', async (value) => {
    expect((await check(landed, staged, { args: ['--base-ref', ...value] })).code).toBe(2);
  });
});

describe('route-artifacts CLI — concept-approval resolve (S1.5)', () => {
  const NOW = new Date('2026-12-01T10:00:00.000Z');

  test('resolving a parked concept-approval decision passes dispatch for design & brainstorm, invalidates on body_hash change, and passes state-write-guard', async () => {
    config({ enabled: false });
    route({ needs_design: true, needs_brainstorm: true, body_hash: 'hash-v1' });

    expect((await dispatch()).code).toBe(1);

    runRecord(
      [
        'park',
        '--question', 'Approve concept for #7?',
        '--options', 'Approve: proceed|Rework: revise',
        '--recommended', 'Approve',
        '--refs', '7',
        '--gate', 'concept-approval',
        '--campaign-dir', dir,
      ],
      NOW,
    );
    runRecord(['resolve', '--id', 'PD-1', '--answer', 'Approve', '--campaign-dir', dir], NOW);

    const decisionsPath = path.join(dir, 'owner-decisions.json');
    const decisions = JSON.parse(fs.readFileSync(decisionsPath, 'utf-8'));
    expect(decisions.decisions[0].concept_approval).toEqual({ issue: 7, body_hash: 'hash-v1' });
    expect(
      validateStateWrite({ tmpPath: decisionsPath, livePath: null, entityKey: 'decisions' }),
    ).toEqual({ ok: true });

    // One approval covers both needs_design and needs_brainstorm (Q3=A).
    expect((await dispatch()).code).toBe(0);

    // Changing route.body_hash invalidates the approval (Q2=A).
    route({ needs_design: true, body_hash: 'hash-v2' });
    const changed = await dispatch();
    expect(changed.code).toBe(1);
    expect(changed.stderr.trim()).toBe(
      'route-artifacts: issue #7 (V-AUTO-03): needs_design: no owner concept approval for this issue and body hash',
    );
  });

  test('rejecting a parked concept-approval decision does not write concept_approval and keeps dispatch blocked', async () => {
    config({ enabled: false });
    route({ needs_design: true, body_hash: 'hash-v1' });
    runRecord(
      [
        'park',
        '--question', 'Approve concept for #7?',
        '--options', 'Approve: proceed|Rework: revise',
        '--recommended', 'Approve',
        '--refs', '7',
        '--gate', 'concept-approval',
        '--campaign-dir', dir,
      ],
      NOW,
    );
    runRecord(['resolve', '--id', 'PD-1', '--answer', 'Rework', '--campaign-dir', dir], NOW);

    const decisions = JSON.parse(fs.readFileSync(path.join(dir, 'owner-decisions.json'), 'utf-8'));
    expect(decisions.decisions[0].concept_approval).toBeUndefined();
    expect((await dispatch()).code).toBe(1);
  });
});

describe('route-artifacts CLI — plan_base_commit ancestry guard (issue #2362)', () => {
  const git = (repo: string, args: string[]) =>
    spawnSync('git', ['-C', repo, ...args], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });

  test('refuses dispatch when plan_base_commit is on an unmerged checkpoint branch and passes when it is on origin/main', async () => {
    const origin = makeTempDir('route-artifacts-origin');
    const repo = makeTempDir('route-artifacts-repo');
    try {
      spawnSync('git', ['init', '--bare', '--initial-branch', 'main', origin]);
      git(repo, ['init', '--initial-branch', 'main']);
      git(repo, ['remote', 'add', 'origin', origin]);
      git(repo, ['commit', '--allow-empty', '-m', 'chore: root']);
      git(repo, ['push', 'origin', 'main']);
      const mainSha = git(repo, ['rev-parse', 'origin/main']).stdout.trim();

      git(repo, ['checkout', '-b', 'claude/campaign-checkpoint-2026-12-14']);
      git(repo, ['commit', '--allow-empty', '-m', 'docs(campaign): checkpoint']);
      const checkpointSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();

      const campaignDir = path.join(repo, '.blackhole');
      fs.mkdirSync(path.join(campaignDir, 'plans'), { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ target_branch: 'main', docs_governance: { enabled: false } }));
      fs.writeFileSync(
        path.join(campaignDir, 'findings-ledger.json'),
        JSON.stringify({ routing_decisions: [{ id: 'R-00001', issue_ref: 7, route: {} }] }),
      );

      // Contaminated base (checkpoint HEAD) -> refused (exit 1).
      const planPath = path.join(campaignDir, 'plans', 'issue-7.md');
      fs.writeFileSync(planPath, `---\nissue: #7\nplan_base_commit: ${checkpointSha}\n---\n# Plan\n`);
      const refused = await run(['--issue', '7', '--campaign-dir', campaignDir, '--phase', 'dispatch']);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('not an ancestor of origin/main');

      // Clean base (origin/main) -> passes even while root checkout stays on checkpoint branch.
      fs.writeFileSync(planPath, `---\nissue: #7\nplan_base_commit: ${mainSha}\n---\n# Plan\n`);
      const ok = await run(['--issue', '7', '--campaign-dir', campaignDir, '--phase', 'dispatch']);
      expect(ok.code).toBe(0);
    } finally {
      fs.rmSync(origin, { recursive: true, force: true });
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
