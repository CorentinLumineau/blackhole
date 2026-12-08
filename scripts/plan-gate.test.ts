import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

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
});
