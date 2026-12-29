import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { parseFrontmatterFields, parseMdFrontmatter } from './lib/build/content.ts';
import { carryManifest, loadManifest } from './lib/carry-staged-artifacts.ts';
import { landedPlan, planBody, stagedPlanIsStale } from './lib/stage-document.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { runStageDocument } from './stage-document.ts';

const NOW = '2026-01-02T03:04:05.000Z';
const PLAN = '---\nissue: #7\nplan_base_commit: abc123\ntrack: quick\nui_gate: approved\nrelated:\n  - documentation/decisions/ADR-001-a.md\n---\n\n# Plan - Issue #7\n\n## Touch-Paths\n- `src/a.ts`\n';
const TITLE = 'Warm the "north" pool';

function withRepo(files: Record<string, string>, run: (r: { root: string; stage: (...argv: string[]) => ReturnType<typeof runStageDocument>; text: (rel: string) => string; fm: (rel: string) => Record<string, string> }) => void): void {
  withTempDir('stage-document-', (root) => {
    const all = { '.blackhole/queue.json': JSON.stringify({ issues: { 7: { title: TITLE } } }), ...files };
    for (const [rel, content] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
    const text = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
    run({ root, text, fm: (rel) => parseFrontmatterFields(parseMdFrontmatter(text(rel)).frontmatter), stage: (...argv) => runStageDocument([...argv, '--campaign-dir', path.join(root, '.blackhole')], NOW) });
  });
}

describe('stage-document plan', () => {
  test('the durable copy keeps the body and its lists, drops the gate keys and carries into documentation/plans', () => {
    withRepo({ '.blackhole/plans/issue-7.md': PLAN }, ({ root, stage, text, fm }) => {
      const out = stage('plan', '--issue', '7');
      expect(out).toEqual({ staged_path: '.blackhole/staged/7/plan-warm-the-north-pool.md', target_path: 'documentation/plans/plan-warm-the-north-pool.md', entry: 'added' });
      const copy = text(out.staged_path);
      expect(fm(out.staged_path)).toMatchObject({ type: 'plan', status: 'current', summary: JSON.stringify(TITLE), issue: '"#7"', review_trigger: '"on issue-close #7"', created: '2026-01-02', last_updated: '2026-01-02' });
      expect(copy).toContain('related:\n  - documentation/decisions/ADR-001-a.md\n---\n\n# Plan - Issue #7');
      expect(copy).not.toMatch(/plan_base_commit|ui_gate/);
      expect(copy).toContain('\ntrack: quick\n');
      expect(text('.blackhole/plans/issue-7.md')).toBe(PLAN);

      const carried = carryManifest(loadManifest(path.join(root, '.blackhole/staged/7/manifest.json'))!, root);
      expect(carried.skippedEntries).toEqual([]);
      expect(carried.carriedPaths).toContain(out.target_path);
      expect(landedPlan(root, 7)).toBe(path.join(root, out.target_path));
    });
  });

  test('a second run refreshes the one copy, also after a new title', () => {
    withRepo({ '.blackhole/plans/issue-7.md': PLAN }, ({ root, stage, text, fm }) => {
      const first = stage('plan', '--issue', '7');
      fs.appendFileSync(path.join(root, '.blackhole/plans/issue-7.md'), '\nLater line\n');
      expect(stagedPlanIsStale(path.join(root, '.blackhole'), 7, first.staged_path)).toBe(true);
      const later = runStageDocument(['plan', '--issue', '7', '--title', 'Another title', '--campaign-dir', path.join(root, '.blackhole')], '2026-02-09T00:00:00.000Z');
      expect(later).toEqual({ ...first, entry: 'kept' });
      expect(fm(first.staged_path)).toMatchObject({ created: '2026-01-02', last_updated: '2026-02-09' });
      expect(stagedPlanIsStale(path.join(root, '.blackhole'), 7, first.staged_path)).toBe(false);
      expect(text(first.staged_path)).toContain('Later line');
      expect(loadManifest(path.join(root, '.blackhole/staged/7/manifest.json'))!.entries).toHaveLength(1);
    });
  });

  test('a sub-package with its own documentation keeps its plan there', () => {
    const plan = PLAN.replace('track: quick', 'package_root: apps/web');
    withRepo({ '.blackhole/plans/issue-7.md': plan, 'apps/web/documentation/a.md': 'x' }, ({ root, stage }) => {
      const { target_path } = stage('plan', '--issue', '7');
      expect(target_path).toBe('apps/web/documentation/plans/plan-warm-the-north-pool.md');
      carryManifest(loadManifest(path.join(root, '.blackhole/staged/7/manifest.json'))!, root, { packageRoot: 'apps/web' });
      expect(landedPlan(root, 7)).toBe(path.join(root, target_path));
    });
    withRepo({ '.blackhole/plans/issue-7.md': plan }, ({ stage }) => {
      expect(stage('plan', '--issue', '7').target_path).toBe('documentation/plans/plan-warm-the-north-pool.md');
    });
  });

  test('an issue with the title of another one does not take its document', () => {
    const name = 'documentation/plans/plan-warm-the-north-pool';
    withRepo({ '.blackhole/plans/issue-7.md': PLAN, [`${name}.md`]: '---\nissue: "#3"\n---\n# Older\n' }, ({ stage }) => {
      expect(stage('plan', '--issue', '7').target_path).toBe(`${name}-7.md`);
    });
    withRepo({ '.blackhole/plans/issue-7.md': PLAN, [`${name}.md`]: '---\nissue: #7\n---\n# Own\n' }, ({ stage }) => {
      expect(stage('plan', '--issue', '7').target_path).toBe(`${name}.md`);
    });
    withRepo({ '.blackhole/plans/issue-7.md': PLAN, '.blackhole/plans/issue-8.md': PLAN }, ({ stage }) => {
      stage('plan', '--issue', '7');
      expect(stage('plan', '--issue', '8', '--title', TITLE).target_path).toBe(`${name}-8.md`);
    });
  });

  test('a member of a group plan finds it, and its own plan first', () => {
    const doc = (issue: number, body: string): string => `---\nissue: "#${issue}"\n---\n${body}`;
    const group = doc(7, '\n## Issues\n\n### #7\n- #7.1: a - test: `a.test.ts`\n\n### #8\n- #8.1: b - test: `b.test.ts`\n\n### #9\n- #9.1: c - test: `c.test.ts`\n\n## Notes\n\n### #10\n');
    withRepo({ 'documentation/plans/plan-a-group.md': group, 'documentation/plans/plan-b-own.md': doc(9, '# Own\n') }, ({ root }) => {
      const found = [7, 8, 9, 10].map((n) => landedPlan(root, n)?.replace(`${root}${path.sep}documentation${path.sep}plans${path.sep}`, '') ?? null);
      expect(found).toEqual(['plan-a-group.md', 'plan-a-group.md', 'plan-b-own.md', null]);
      fs.writeFileSync(path.join(root, 'documentation/plans/plan-a-group.md'), group.replaceAll('\n', '\r\n'));
      expect(landedPlan(root, 8)).toBe(path.join(root, 'documentation/plans/plan-a-group.md'));
      expect(planBody(group.replaceAll('\n', '\r\n'))).toBe(planBody(group));
    });
  });

  test('a key the repo\'s own contract requires is asked for, not left out', () => {
    const contract = JSON.stringify({ schema_version: 1, lifecycle: { required_keys: ['type', 'status', 'owner'] } });
    withRepo({ '.blackhole/plans/issue-7.md': PLAN, 'documentation/schema/doc-contract.json': contract }, ({ root, stage }) => {
      expect(() => stage('plan', '--issue', '7')).toThrow(/also requires owner/);
      expect(fs.existsSync(path.join(root, '.blackhole/staged'))).toBe(false);
    });
  });

  test('a missing plan and an unknown title are refused', () => {
    withRepo({}, ({ stage }) => expect(() => stage('plan', '--issue', '7')).toThrow(/nothing to stage/));
    withRepo({ '.blackhole/plans/issue-9.md': PLAN }, ({ stage }) => expect(() => stage('plan', '--issue', '9')).toThrow(/pass --title/));
  });

  test('a null entry in own or another issue manifest does not crash stage-document and still uses the valid entry', () => {
    const validPlanEntry = {
      route: 'plan',
      sub_mode: null,
      produced_by: 'planner',
      declared_at: NOW,
      staged_path: '.blackhole/staged/7/plan-warm-the-north-pool.md',
      target_path: 'documentation/plans/plan-warm-the-north-pool.md',
      target_kind: 'new_file',
    };
    const manifestWithNull = JSON.stringify({ issue: 7, updated_at: NOW, entries: [null, validPlanEntry] });
    const messages: string[] = [];
    const err = spyOn(console, 'error').mockImplementation((msg: unknown) => {
      messages.push(String(msg));
    });
    try {
      withRepo(
        {
          '.blackhole/plans/issue-7.md': PLAN,
          '.blackhole/plans/issue-8.md': PLAN,
          '.blackhole/staged/7/manifest.json': manifestWithNull,
          '.blackhole/staged/7/plan-warm-the-north-pool.md': '---\ncreated: 2026-01-01\n---\n# Old\n',
        },
        ({ stage }) => {
          // Own manifest with [null, valid]: refreshes the existing entry without throwing
          expect(stage('plan', '--issue', '7')).toEqual({
            staged_path: validPlanEntry.staged_path,
            target_path: validPlanEntry.target_path,
            entry: 'kept',
          });
          expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);

          // Another issue's manifest with [null, valid]: isStagedElsewhere detects the collision without throwing
          messages.length = 0;
          expect(stage('plan', '--issue', '8', '--title', TITLE).target_path).toBe(
            'documentation/plans/plan-warm-the-north-pool-8.md',
          );
          expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);
        },
      );
    } finally {
      err.mockRestore();
    }
  });
});

describe('stage-document note and hunt-report', () => {
  test.each([
    ['research', 'research', 'documentation/investigations/research-warm-the-north-pool.md'],
    ['investigate', 'investigation', 'documentation/investigations/warm-the-north-pool.md'],
    ['analyze', 'analysis', 'documentation/audits/analysis-warm-the-north-pool.md'],
  ])('a %s note goes to its folder', (kind, file, target) => {
    withRepo({ [`.blackhole/plans/issue-7-${file}.md`]: '---\nissue: 7\nconfidence: 80\n---\n\n# Note\n' }, ({ root, stage, fm }) => {
      expect(stage('note', '--issue', '7', '--kind', kind).target_path).toBe(target);
      const carried = carryManifest(loadManifest(path.join(root, '.blackhole/staged/7/manifest.json'))!, root);
      expect(carried.carriedPaths).toContain(target);
      expect(fm(target)).toMatchObject({ status: 'current', summary: JSON.stringify(TITLE) });
    });
  });

  test('a hunt report keeps the one an earlier campaign landed for the same wave number', () => {
    const landed = 'documentation/audits/hunt-quickwins-wave-1.md';
    withRepo({ [landed]: '# Old campaign\n', '.blackhole/plans/hunt-quickwins-wave-1.md': '# New campaign\n' }, ({ root, stage, text }) => {
      const out = stage('hunt-report', '--issue', '7', '--kind', 'quickwins', '--wave', '1');
      expect(out.target_path).toBe('documentation/audits/hunt-quickwins-wave-1-7.md');
      expect(carryManifest(loadManifest(path.join(root, '.blackhole/staged/7/manifest.json'))!, root).carriedPaths).toContain(out.target_path);
      expect(text(landed)).toBe('# Old campaign\n');
      expect(stage('hunt-report', '--issue', '7', '--kind', 'quickwins', '--wave', '1').target_path).toBe(out.target_path);
    });
  });

  test('two hunt reports of one kind and wave staged on two issues get two names', () => {
    withRepo({ '.blackhole/plans/hunt-quickwins-wave-1.md': '# Wave\n' }, ({ stage }) => {
      const args = ['--kind', 'quickwins', '--wave', '1'];
      expect(stage('hunt-report', '--issue', '7', ...args).target_path).toBe('documentation/audits/hunt-quickwins-wave-1.md');
      expect(stage('hunt-report', '--issue', '9', ...args).target_path).toBe('documentation/audits/hunt-quickwins-wave-1-9.md');
    });
  });

  test('a hunt report joins what the issue already staged and keeps its own keys', () => {
    const report = '---\nkind: quickwins\nwave: 3\nterritory:\n  bands_scanned: ["src"]\n  exhausted: false\n---\n\n## Findings\n- one\n';
    withRepo({ '.blackhole/plans/issue-7.md': PLAN, '.blackhole/plans/hunt-quickwins-wave-3.md': report }, ({ root, stage, text, fm }) => {
      stage('plan', '--issue', '7');
      const out = stage('hunt-report', '--issue', '7', '--kind', 'quickwins', '--wave', '3');
      expect(out.target_path).toBe('documentation/audits/hunt-quickwins-wave-3.md');
      expect(fm(out.staged_path)).toMatchObject({ type: 'analysis', status: 'current', kind: 'quickwins', wave: '3' });
      expect(text(out.staged_path)).toContain('territory:\n  bands_scanned: ["src"]\n  exhausted: false\n---');
      expect(loadManifest(path.join(root, '.blackhole/staged/7/manifest.json'))!.entries.map((e) => e.route)).toEqual(['plan', 'hunt']);
    });
  });

  test.each([
    [['plan', '--issue', 'x'], /positive number/],
    [['plan', '--issue', '7', '--wave', '1'], /takes no --wave/],
    [['note', '--issue', '7', '--kind', 'toString'], /one of research, investigate, analyze/],
    [['hunt-report', '--issue', '7', '--kind', '../x', '--wave', '1'], /not kebab-case/],
    [['report'], /name what to stage/],
  ])('%j is refused', (argv, message) => {
    withRepo({ '.blackhole/plans/issue-7.md': PLAN }, ({ stage }) => expect(() => stage(...argv)).toThrow(message));
  });
});
