import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { COMMITTED_TARGET_TREES, type CommittedTargetTree } from './lib/build/paths.ts';
import {
  allTargetConformanceErrors, targetConformanceErrors, TARGET_SMOKE_SPECS, type TargetSmokeSpec,
} from './lib/eval/target-conformance.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { runChecks } from './checks/target-conformance.check.ts';

const tree: CommittedTargetTree = { id: 'demo', paths: ['plugins/blackhole-demo/'] };
const spec: TargetSmokeSpec = {
  skillDir: 'plugins/blackhole-demo', skillEntry: 'skills/blackhole/SKILL.md',
  vcodes: 'skills/blackhole/references/blackhole-vcodes.md', agentsDir: 'plugins/blackhole-demo/agents',
};
const SKILL = '---\nname: blackhole\ndescription: Runs the campaign.\n---\nBody\n';

const write = (repo: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const fixture = (fn: (repo: string) => void) =>
  withTempDir('target-conformance-', (repo) => {
    write(repo, 'plugins/blackhole-demo/skills/blackhole/SKILL.md', SKILL);
    write(repo, 'plugins/blackhole-demo/skills/blackhole/references/blackhole-vcodes.md', '| V-X-01 | rule |\n');
    write(repo, 'plugins/blackhole-demo/agents/implementer.md', 'agent\n');
    fn(repo);
  });

describe('targetConformanceErrors', () => {
  test('passes a conforming tree', () => fixture((repo) => expect(targetConformanceErrors(repo, tree, spec)).toEqual([])));

  test('fails a target with no smoke spec, naming it', () =>
    fixture((repo) => expect(targetConformanceErrors(repo, tree, undefined)).toEqual([expect.stringContaining('demo: no smoke spec')])));

  test('fails when a registry path is missing', () =>
    fixture((repo) => {
      const errs = targetConformanceErrors(repo, { id: 'demo', paths: ['plugins/blackhole-gone/'] }, spec);
      expect(errs).toContain('demo: missing plugins/blackhole-gone/');
    }));

  test('fails when the skill entry is missing', () =>
    fixture((repo) => {
      fs.rmSync(path.join(repo, 'plugins/blackhole-demo/skills/blackhole/SKILL.md'));
      expect(targetConformanceErrors(repo, tree, spec)).toContain('demo: missing skill entry plugins/blackhole-demo/skills/blackhole/SKILL.md');
    }));

  test('fails on a wrong skill name and a missing description', () =>
    fixture((repo) => {
      write(repo, 'plugins/blackhole-demo/skills/blackhole/SKILL.md', '---\nname: other\n---\n');
      const errs = targetConformanceErrors(repo, tree, spec);
      expect(errs).toContain('demo: skills/blackhole/SKILL.md frontmatter name must be blackhole');
      expect(errs).toContain('demo: skills/blackhole/SKILL.md frontmatter has no description');
    }));

  test('fails on an empty vcodes file and an empty agents directory', () =>
    fixture((repo) => {
      write(repo, 'plugins/blackhole-demo/skills/blackhole/references/blackhole-vcodes.md', '');
      fs.rmSync(path.join(repo, 'plugins/blackhole-demo/agents/implementer.md'));
      const errs = targetConformanceErrors(repo, tree, spec);
      expect(errs.some((e) => e.includes('missing or empty plugins/blackhole-demo/skills/blackhole/references/blackhole-vcodes.md'))).toBe(true);
      expect(errs).toContain('demo: missing or empty plugins/blackhole-demo/agents/');
    }));

  test('fails on an unexpanded include marker', () =>
    fixture((repo) => {
      write(repo, 'plugins/blackhole-demo/agents/implementer.md', '{{INCLUDE:agents/gates/*}}\n');
      expect(targetConformanceErrors(repo, tree, spec).some((e) => e.includes('unexpanded {{INCLUDE:<dir>/*}} marker'))).toBe(true);
    }));

  test('accepts the illustrative include placeholder', () =>
    fixture((repo) => {
      write(repo, 'plugins/blackhole-demo/agents/implementer.md', 'see {{INCLUDE:<dir>/*}}\n');
      expect(targetConformanceErrors(repo, tree, spec)).toEqual([]);
    }));

  test('fails on a citation of a sibling harness tree but allows the own root', () =>
    fixture((repo) => {
      write(repo, 'plugins/blackhole-demo/agents/implementer.md', 'see plugins/blackhole-demo/x and plugins/blackhole-pi/y\n');
      const errs = targetConformanceErrors(repo, tree, spec);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain('cites another harness tree (plugins/blackhole-pi/)');
    }));
});

describe('allTargetConformanceErrors', () => {
  test('reports a spec whose registry entry is gone', () =>
    fixture((repo) => {
      const errs = allTargetConformanceErrors(repo, [tree], { demo: spec, stale: spec });
      expect(errs).toEqual(['stale: smoke spec has no COMMITTED_TARGET_TREES entry']);
    }));

  test('every registry target has a smoke spec and vice versa', () => {
    expect(Object.keys(TARGET_SMOKE_SPECS).sort()).toEqual(COMMITTED_TARGET_TREES.map((t) => t.id).sort());
  });

  test('the committed trees conform', () => {
    expect(allTargetConformanceErrors(path.resolve(import.meta.dirname, '..'), COMMITTED_TARGET_TREES)).toEqual([]);
  });
});

describe('runChecks', () => {
  test('is registered as V-TARGET-01 and passes on the live repo', () => {
    const prior = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      expect(runChecks()).toEqual([{ id: 'V-TARGET-01', ok: true }]);
    } finally {
      if (prior === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = prior;
    }
  });
});
