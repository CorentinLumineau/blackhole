import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { USAGE, main } from './plan-gate.ts';

// CLI exit-code contract for scripts/plan-gate.ts against a tmp campaign dir.
const script = path.join(import.meta.dirname, 'plan-gate.ts');

let dir: string;
beforeEach(() => {
  dir = makeTempDir('plan-gate');
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '7': { size: null, labels: [] }, '8': { labels: ['size:xs'] }, '9': { size: 'xs' } } }));
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const plan = (issue: number, frontmatter: string, body = '') => {
  fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plans', `issue-${issue}.md`), `---\n${frontmatter}\n---\n\n# Plan\n${body}`);
};
const run = (issue: number, route: { ui?: boolean; security_review_required?: boolean }) =>
  Bun.spawnSync(['bun', 'run', script, '--issue', String(issue), '--campaign-dir', dir, '--ui', String(route.ui === true), '--security-review-required', String(route.security_review_required === true)], { stderr: 'pipe', stdout: 'pipe' });

describe('plan-gate CLI', () => {
  test('exit 1 for a ui:true unsized issue whose plan lacks ui_gate', () => {
    plan(7, 'issue: 7\nui_gate: null');
    const r = run(7, { ui: true });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain('plan-gate: issue #7 (V-UI-01)');
  });
  test('exit 0 once ui_gate is approved', () => {
    plan(7, 'issue: 7\nui_gate: approved');
    expect(run(7, { ui: true }).exitCode).toBe(0);
  });
  test('exit 1 when the plan file is missing and the route needs a gate', () => {
    expect(run(7, { ui: true }).exitCode).toBe(1);
  });
  test('size:xs from the label fallback skips the UI leg', () => {
    plan(8, 'issue: 8');
    expect(run(8, { ui: true }).exitCode).toBe(0);
  });
  test('a bare queue size xs skips the UI leg', () => {
    plan(9, 'issue: 9');
    expect(run(9, { ui: true }).exitCode).toBe(0);
  });
  test('security leg: exit 1 without threat_screen_passed or a Threat Model section', () => {
    plan(7, 'issue: 7');
    const r = run(7, { security_review_required: true });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain('threat_screen_passed missing');
  });
  test('security leg: a ## Threat Model heading in the body passes', () => {
    plan(7, 'issue: 7', '\n## Threat Model\n\nSTRIDE table\n');
    expect(run(7, { security_review_required: true }).exitCode).toBe(0);
  });
  test('security leg: threat_screen_passed true passes', () => {
    plan(7, 'issue: 7\nthreat_screen_passed: true');
    expect(run(7, { security_review_required: true }).exitCode).toBe(0);
  });
  test('exit 2 on a non-boolean flag value or the retired --route-json flag', () => {
    const base = ['bun', 'run', script, '--issue', '7', '--campaign-dir', dir];
    expect(Bun.spawnSync([...base, '--ui', 'yes', '--security-review-required', 'false'], { stderr: 'pipe' }).exitCode).toBe(2);
    expect(Bun.spawnSync([...base, '--ui', 'true'], { stderr: 'pipe' }).exitCode).toBe(2);
    expect(Bun.spawnSync([...base, '--route-json', '{}'], { stderr: 'pipe' }).exitCode).toBe(2);
  });
  test('exit 0 with no plan when the route needs no gate; exit 2 on bad usage', () => {
    expect(run(7, {}).exitCode).toBe(0);
    expect(Bun.spawnSync(['bun', 'run', script, '--issue', '7'], { stderr: 'pipe' }).exitCode).toBe(2);
  });

  test('exit 1 when plan_base_commit is on an unmerged checkpoint branch and exit 0 when it is on origin/main', () => {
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
    const origin = makeTempDir('plan-gate-origin');
    const repo = makeTempDir('plan-gate-repo');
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
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ target_branch: 'main' }));
      fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: { '7': { size: null, labels: [] } } }));

      const planPath = path.join(campaignDir, 'plans', 'issue-7.md');
      fs.writeFileSync(planPath, `---\nissue: 7\nplan_base_commit: ${checkpointSha}\nui_gate: approved\n---\n# Plan\n`);
      const bad = Bun.spawnSync(
        ['bun', 'run', script, '--issue', '7', '--campaign-dir', campaignDir, '--ui', 'true', '--security-review-required', 'false'],
        { stderr: 'pipe', stdout: 'pipe' },
      );
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr.toString()).toContain('not an ancestor of origin/main');

      fs.writeFileSync(planPath, `---\nissue: 7\nplan_base_commit: ${mainSha}\nui_gate: approved\n---\n# Plan\n`);
      const ok = Bun.spawnSync(
        ['bun', 'run', script, '--issue', '7', '--campaign-dir', campaignDir, '--ui', 'true', '--security-review-required', 'false'],
        { stderr: 'pipe', stdout: 'pipe' },
      );
      expect(ok.exitCode).toBe(0);
    } finally {
      fs.rmSync(origin, { recursive: true, force: true });
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  test('exit 2 on valueless --issue instead of coercing true to issue #1 (#3683)', () => {
    plan(1, 'issue: 1\nui_gate: approved');
    const noGate = Bun.spawnSync(
      ['bun', 'run', script, '--issue', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false'],
      { stderr: 'pipe', stdout: 'pipe' },
    );
    expect(noGate.exitCode).toBe(2);
    expect(noGate.stdout.toString()).toBe('');
    expect(noGate.stderr.toString()).toContain(USAGE);

    const uiGate = Bun.spawnSync(
      ['bun', 'run', script, '--issue', '--campaign-dir', dir, '--ui', 'true', '--security-review-required', 'false'],
      { stderr: 'pipe', stdout: 'pipe' },
    );
    expect(uiGate.exitCode).toBe(2);
    expect(uiGate.stdout.toString()).toBe('');

    const trailing = Bun.spawnSync(
      ['bun', 'run', script, '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false', '--issue'],
      { stderr: 'pipe', stdout: 'pipe' },
    );
    expect(trailing.exitCode).toBe(2);
  });

  test('exit 2 on empty, whitespace, float, non-numeric, or out-of-range --issue (#3683)', () => {
    for (const bad of ['', '   ', ' 7 ', '0', '-1', '07', '1.5', '1e2', 'abc', '7a', '9999999999999999999999']) {
      const r = Bun.spawnSync(
        ['bun', 'run', script, '--issue', bad, '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false'],
        { stderr: 'pipe', stdout: 'pipe' },
      );
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
    }
  });

  test('exit 2 on valueless, empty, whitespace, or relative --campaign-dir and unexpected args (#3683)', () => {
    const cases: string[][] = [
      ['--issue', '7', '--campaign-dir', '--ui', 'false', '--security-review-required', 'false'],
      ['--issue', '7', '--campaign-dir', '', '--ui', 'false', '--security-review-required', 'false'],
      ['--issue', '7', '--campaign-dir', '   ', '--ui', 'false', '--security-review-required', 'false'],
      ['--issue', '7', '--campaign-dir', '.blackhole', '--ui', 'false', '--security-review-required', 'false'],
      ['--issue', '7', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false', '--extra', '1'],
      ['--issue', '7', 'stray', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false'],
      ['--issue', '7', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false', '--'],
    ];
    for (const args of cases) {
      const r = Bun.spawnSync(['bun', 'run', script, ...args], { stderr: 'pipe', stdout: 'pipe' });
      expect(r.exitCode).toBe(2);
    }
  });

  test('a bad value hidden by a later good one is refused', () => {
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    const good = ['--issue', '7', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false'];
    try {
      for (const bad of [['--ui'], ['--ui', ''], ['--security-review-required', '   '], ['--issue'], ['--__proto__']]) {
        expect(main([...bad, ...good])).toBe(2);
        expect(errSpy).toHaveBeenLastCalledWith(USAGE);
      }
    } finally {
      errSpy.mockRestore();
    }
  });

  test('importing scripts/plan-gate.ts has no side effects and main() returns exit codes directly (#3683)', () => {
    const imported = Bun.spawnSync(
      [process.execPath, '-e', `const mod = await import(${JSON.stringify(script)}); console.log(typeof mod.main);`],
      { stderr: 'pipe', stdout: 'pipe' },
    );
    expect(imported.exitCode).toBe(0);
    expect(imported.stdout.toString().trim()).toBe('function');
    expect(imported.stderr.toString()).toBe('');

    const logSpy = spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(main(['--issue', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false'])).toBe(2);
      expect(main(['--issue', '7', '--campaign-dir', dir, '--ui', 'false', '--security-review-required', 'false'])).toBe(0);
      plan(7, 'issue: 7\nui_gate: null');
      expect(main(['--issue', '7', '--campaign-dir', dir, '--ui', 'true', '--security-review-required', 'false'])).toBe(1);
      plan(7, 'issue: 7\nui_gate: approved');
      expect(main(['--issue', '7', '--campaign-dir', dir, '--ui', 'true', '--security-review-required', 'false'])).toBe(0);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
