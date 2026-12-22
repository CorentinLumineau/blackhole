import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildAuditContext } from './audit-context.ts';
import { requiredAuditModules } from './lib/audit-module-triggers.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-ctx-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const git = (...args: string[]) => {
  const r = Bun.spawnSync({ cmd: ['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
};
const put = (rel: string, body = 'x') => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};

git('init', '-q', '-b', 'main');
put('README.md');
git('add', '.');
git('commit', '-q', '-m', 'base');
git('checkout', '-q', '-b', 'pr');
put('templates/hooks/a.ts');
put('scripts/hooks.test.ts');
put('documentation/reference/product-principles.md');
put('.blackhole/plan.md', '---\ntrack: standard\n---\n## Threat Model\nrows\n');
put('.blackhole/config.json', JSON.stringify({ docs_governance: { enabled: true } }));
put('.blackhole/queue.json', JSON.stringify({ pipeline_detection: { actionman_workclaude: true }, issues: { '7': { size: 'xs', route: { ui: true, task_type: 'feature' } } } }));
git('add', '.');
git('commit', '-q', '-m', 'pr');

const input = {
  repoDir: dir,
  baseRef: 'main',
  head: 'HEAD',
  dispatch: 'full' as const,
  issueRef: '7',
  planFile: path.join(dir, '.blackhole/plan.md'),
  configFile: path.join(dir, '.blackhole/config.json'),
  queueFile: path.join(dir, '.blackhole/queue.json'),
};

describe('buildAuditContext', () => {
  test('collects the diff paths, plan, config, route (size normalised), queue and dispatch facts', () => {
    const ctx = buildAuditContext(input);
    expect(ctx.changedFiles).toContain('templates/hooks/a.ts');
    expect(ctx.planText).toContain('## Threat Model');
    expect(ctx.config?.docs_governance?.enabled).toBe(true);
    expect(ctx.route).toMatchObject({ ui: true, size: 'size:xs', task_type: 'feature' });
    expect(ctx.queue?.pipeline_detection?.actionman_workclaude).toBe(true);
    expect(ctx.dispatch).toEqual({ recheck: false });
    expect(ctx.productPrinciplesExists).toBe(true);
  });

  test('the built context drives the trigger table end to end', () => {
    const required = requiredAuditModules(buildAuditContext(input));
    expect(required).toContain('16-threat-model-audit.md');
    expect(required).toContain('28-actionman-workclaude-discipline-audit.md');
    expect(required).toContain('30-v-test09-hooks-claim-audit.md');
    expect(required).not.toContain('21-ui-interpretation-gate-audit.md');
  });

  test('a recheck dispatch sets the recheck flag', () => {
    expect(buildAuditContext({ ...input, dispatch: 'recheck' }).dispatch).toEqual({ recheck: true });
  });

  test('every input is required: a missing or unreadable file throws a named error', () => {
    const missingPlan = path.join(dir, 'no-such-plan.md');
    expect(() => buildAuditContext({ ...input, planFile: missingPlan })).toThrow(`plan file ${missingPlan} is missing or unreadable`);
    expect(() => buildAuditContext({ ...input, configFile: path.join(dir, 'nope.json') })).toThrow('config file');
    expect(() => buildAuditContext({ ...input, queueFile: path.join(dir, 'nope.json') })).toThrow('queue file');
    put('.blackhole/bad.json', '{not json');
    expect(() => buildAuditContext({ ...input, configFile: path.join(dir, '.blackhole/bad.json') })).toThrow('config file');
  });

  test('an issue absent from the queue throws instead of yielding an empty route', () => {
    expect(() => buildAuditContext({ ...input, issueRef: '999' })).toThrow('issue 999 is absent from queue file');
  });

  test('the plan is either read or declared absent with a reason, never both and never neither', () => {
    const { planFile: _omit, ...noPlan } = input;
    expect(() => buildAuditContext(noPlan)).toThrow('exactly one of plan-file or no-plan-reason');
    expect(() => buildAuditContext({ ...input, noPlanReason: 'skip track' })).toThrow('exactly one of plan-file or no-plan-reason');
    const ctx = buildAuditContext({ ...noPlan, noPlanReason: 'skip track has no plan' });
    expect(ctx.planText).toBeUndefined();
  });

  test('the CLI exits 1 naming each missing required flag', () => {
    const r = Bun.spawnSync({ cmd: ['bun', 'run', path.join(import.meta.dirname, 'audit-context.ts'), '--repo-dir', dir, '--base-ref', 'main', '--head', 'HEAD', '--dispatch', 'full'], stdout: 'pipe', stderr: 'pipe' });
    expect(r.exitCode).toBe(1);
    const err = r.stderr.toString();
    for (const flag of ['--issue-ref', '--config-file', '--queue-file', '--plan-file or --no-plan-reason']) expect(err).toContain(flag);
  });

  test('frontendDiff follows the detect-frontend.sh keyword set, not a private extension list', () => {
    // Fixture repo is a frontend (it has apps/web); a changed file under that UI directory counts.
    git('checkout', '-q', '-b', 'ui');
    put('apps/web/server.ts');
    git('add', '.');
    git('commit', '-q', '-m', 'ui');
    expect(buildAuditContext({ ...input, baseRef: 'pr' }).frontendDiff).toBe(true);
    expect(buildAuditContext(input).frontendDiff).toBe(true);
    git('checkout', '-q', 'pr');
  });

  test('an unresolvable base ref throws instead of yielding an empty diff', () => {
    expect(() => buildAuditContext({ ...input, baseRef: 'no-such-ref' })).toThrow('failed');
  });

  test('--no-plan-reason is refused when a plan artifact exists, and the reason is recorded otherwise', () => {
    const { planFile: _omit, ...noPlan } = input;
    put('.blackhole/plans/issue-7.md', 'plan');
    expect(() => buildAuditContext({ ...noPlan, noPlanReason: 'skip' })).toThrow('plan artifact(s) exist for issue 7');
    fs.rmSync(path.join(dir, '.blackhole/plans'), { recursive: true });
    expect(buildAuditContext({ ...noPlan, noPlanReason: 'skip track' }).noPlanReason).toBe('skip track');
  });

  test('a plan whose working copy is gone is read from the committed document, and still counts as a plan', () => {
    const { planFile: _omit, ...noPlan } = input;
    put('documentation/plans/plan-a.md', '---\nissue: "#7"\ntrack: quick\n---\ncommitted\n');
    expect(buildAuditContext({ ...input, planFile: path.join(dir, '.blackhole/plans/issue-7.md') }).planText).toContain('track: quick');
    expect(() => buildAuditContext({ ...noPlan, noPlanReason: 'skip' })).toThrow('plan artifact(s) exist for issue 7');
    put('documentation/plans/plan-a.md', '---\nissue: "#6"\n---\n\n## Issues\n\n### #6\n- #6.1: a\n\n### #7\n- #7.1: b\n');
    expect(() => buildAuditContext({ ...noPlan, noPlanReason: 'skip' })).toThrow('plan artifact(s) exist for issue 7');
    fs.rmSync(path.join(dir, 'documentation/plans'), { recursive: true });
  });

  test('an empty diff (base equals head) throws a named error', () => {
    expect(() => buildAuditContext({ ...input, baseRef: 'HEAD' })).toThrow('is empty');
  });

  test('the route is the latest ledger routing_decisions row, else the queue entry', () => {
    put('.blackhole/findings-ledger.json', JSON.stringify({ routing_decisions: [
      { id: 'r1', issue_ref: 7, route: { ui: false, task_type: 'old' } },
      { id: 'r2', issue_ref: 7, route: { ui: true, task_type: 'newest' } },
    ] }));
    expect(buildAuditContext(input).route).toMatchObject({ task_type: 'newest', size: 'size:xs' });
    fs.rmSync(path.join(dir, '.blackhole/findings-ledger.json'));
    expect(buildAuditContext(input).route).toMatchObject({ task_type: 'feature' });
  });

  test('a rename out of templates/hooks lists both source and destination', () => {
    const rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-ctx-rename-'));
    try {
      const g = (...a: string[]) => {
        const r = Bun.spawnSync({ cmd: ['git', '-C', rdir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], stdout: 'pipe', stderr: 'pipe' });
        if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      };
      g('init', '-q', '-b', 'main');
      fs.mkdirSync(path.join(rdir, 'templates/hooks'), { recursive: true });
      fs.writeFileSync(path.join(rdir, 'templates/hooks/moved.ts'), 'export const moved = true;\n'.repeat(20));
      g('add', '.');
      g('commit', '-q', '-m', 'base');
      g('checkout', '-q', '-b', 'pr');
      g('mv', 'templates/hooks/moved.ts', 'scripts-moved.ts');
      g('commit', '-q', '-am', 'move');
      const ctx = buildAuditContext({ ...input, repoDir: rdir });
      expect(ctx.changedFiles.sort()).toEqual(['scripts-moved.ts', 'templates/hooks/moved.ts']);
      expect(requiredAuditModules(ctx)).toContain('30-v-test09-hooks-claim-audit.md');
    } finally {
      fs.rmSync(rdir, { recursive: true, force: true });
    }
  });

  test('CLI --required-modules prints requiredAuditModules(ctx) and keeps --out writing full context', () => {
    const outFile = path.join(dir, '.blackhole/audit-ctx-out.json');
    const cli = path.join(import.meta.dirname, 'audit-context.ts');
    const baseArgs = [
      'bun', 'run', cli,
      '--repo-dir', input.repoDir,
      '--base-ref', input.baseRef,
      '--head', input.head,
      '--issue-ref', input.issueRef,
      '--dispatch', input.dispatch,
      '--plan-file', input.planFile,
      '--config-file', input.configFile,
      '--queue-file', input.queueFile,
    ];
    const req = Bun.spawnSync({ cmd: [...baseArgs, '--required-modules'], stdout: 'pipe', stderr: 'pipe' });
    expect(req.exitCode).toBe(0);
    const parsed = JSON.parse(req.stdout.toString());
    const expected = requiredAuditModules(buildAuditContext(input));
    expect(parsed).toEqual({ required_modules: expected });
    expect(parsed.required_modules).toContain('19-owner-ruling-violation-audit.md');

    const withOut = Bun.spawnSync({ cmd: [...baseArgs, '--required-modules', '--out', outFile], stdout: 'pipe', stderr: 'pipe' });
    expect(withOut.exitCode).toBe(0);
    expect(JSON.parse(withOut.stdout.toString())).toEqual({ required_modules: expected });
    const written = JSON.parse(fs.readFileSync(outFile, 'utf-8'));
    expect(written.productPrinciplesExists).toBe(true);
    expect(written.changedFiles).toContain('templates/hooks/a.ts');
    fs.rmSync(outFile, { force: true });

    const plain = Bun.spawnSync({ cmd: baseArgs, stdout: 'pipe', stderr: 'pipe' });
    expect(plain.exitCode).toBe(0);
    const plainParsed = JSON.parse(plain.stdout.toString());
    expect(plainParsed.changedFiles).toContain('templates/hooks/a.ts');
    expect('required_modules' in plainParsed).toBe(false);
  });
});
