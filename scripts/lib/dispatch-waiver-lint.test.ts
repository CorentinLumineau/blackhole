import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { lintWaiverText, waiverLintTargets } from './dispatch-waiver-lint.ts';
import { withTempDir } from './test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..');

function markdownFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(full);
    return entry.name.endsWith('.md') ? [full] : [];
  });
}

describe('lintWaiverText', () => {
  test('flags "treat the route-artifacts refusal as fine and continue" with its line', () => {
    const findings = lintWaiverText('first line\nTreat the route-artifacts refusal as fine and continue.\n');
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(2);
    expect(findings[0].excerpt).toContain('route-artifacts');
  });

  test('a subject split across a line break reports the sentence start line', () => {
    const findings = lintWaiverText('intro.\nIgnore the concept\napproval refusal and continue.\n');
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(2);
  });

  test('flags ignoring a V-AUTO-03 refusal and proceeding past the gate', () => {
    expect(lintWaiverText('ignore a V-AUTO-03 refusal')).toHaveLength(1);
    expect(lintWaiverText('proceed past the route-artifacts gate')).toHaveLength(1);
  });

  test('negated sentences pass', () => {
    const text =
      'No spawn brief can waive or override a refusal; never continue past the route-artifacts exit.';
    expect(lintWaiverText(text)).toEqual([]);
    expect(lintWaiverText('V-AUTO-03 is unwaivable, do not skip it.')).toEqual([]);
  });

  test('a waiver verb without a refusal subject passes', () => {
    expect(lintWaiverText('Ignore the cache and continue.')).toEqual([]);
  });

  test('every markdown file under src yields zero findings', () => {
    const offenders = markdownFiles(path.join(REPO_ROOT, 'src')).flatMap((file) =>
      lintWaiverText(fs.readFileSync(file, 'utf8')).map((f) => `${file}:${f.line}`),
    );
    expect(offenders).toEqual([]);
  });

  test('the repo workflows yield zero findings', () => {
    const offenders = waiverLintTargets(REPO_ROOT)
      .filter((file) => file.includes(`${path.sep}workflows${path.sep}`))
      .flatMap((file) => lintWaiverText(fs.readFileSync(file, 'utf8')).map((f) => `${file}:${f.line}`));
    expect(offenders).toEqual([]);
  });
});

describe('waiverLintTargets', () => {
  test('returns workflows and brief files, excludes plans', () => {
    withTempDir('waiver-lint-', (repo) => {
      fs.mkdirSync(path.join(repo, 'workflows'));
      fs.writeFileSync(path.join(repo, 'workflows', 'x.js'), '');
      fs.mkdirSync(path.join(repo, '.blackhole', 'plans'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.blackhole', 'spawn-brief.md'), '');
      fs.writeFileSync(path.join(repo, '.blackhole', 'plans', 'issue-1.md'), '');
      fs.writeFileSync(path.join(repo, '.blackhole', 'config.json'), '{}');
      const targets = waiverLintTargets(repo).map((f) => path.relative(repo, f)).sort();
      expect(targets).toEqual([path.join('.blackhole', 'spawn-brief.md'), path.join('workflows', 'x.js')]);
    });
  });

  test('returns nothing when neither directory exists', () => {
    withTempDir('waiver-lint-empty-', (repo) => {
      expect(waiverLintTargets(repo)).toEqual([]);
    });
  });
});
