import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { COMMITTED_TARGET_TREES, type CommittedTargetTree } from './lib/build/paths.ts';
import {
  allTargetConformanceErrors, declaredTargetAssets, targetConformanceErrors, TARGET_SMOKE_SPECS, type TargetSmokeSpec,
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
      write(repo, 'plugins/blackhole-demo/agents/implementer.md', 'see plugins/blackhole-demo/x and plugins/blackhole-claude/y\n');
      const errs = targetConformanceErrors(repo, tree, spec);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain('cites another harness tree (plugins/blackhole-claude/)');
    }));
});

const agentDoc = (name: string) => `---\nname: ${name}\ndescription: d\n---\nbody\n`;
const loadSpec: TargetSmokeSpec = { ...spec, skillsRoot: 'plugins/blackhole-demo/skills', hooksDir: 'plugins/blackhole-demo/hooks' };
const declared = { agents: ['implementer', 'router'], skills: ['blackhole', 'pareto'] };
const loadFixture = (fn: (repo: string) => void) =>
  fixture((repo) => {
    write(repo, 'plugins/blackhole-demo/agents/implementer.md', agentDoc('implementer'));
    write(repo, 'plugins/blackhole-demo/agents/router.md', agentDoc('router'));
    write(repo, 'plugins/blackhole-demo/skills/pareto/SKILL.md', '---\nname: pareto\ndescription: d\n---\n');
    write(repo, 'plugins/blackhole-demo/hooks/patterns/file-patterns.json', '{"sensitiveFiles":[{"id":"env","pattern":"\\\\.env$","flags":"i"}]}');
    fn(repo);
  });

describe('declared agents, skills and hooks load from a built tree', () => {
  test('passes a tree carrying every declared asset', () =>
    loadFixture((repo) => expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual([])));

  test('deleting one agent file fails, naming the tree and the file', () =>
    loadFixture((repo) => {
      fs.rmSync(path.join(repo, 'plugins/blackhole-demo/agents/router.md'));
      expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual(['demo: missing declared agent plugins/blackhole-demo/agents/router.md']);
    }));

  test('fails an agent that is empty or declares another name', () =>
    loadFixture((repo) => {
      write(repo, 'plugins/blackhole-demo/agents/implementer.md', '  \n');
      write(repo, 'plugins/blackhole-demo/agents/router.md', agentDoc('other'));
      expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual([
        'demo: empty declared agent plugins/blackhole-demo/agents/implementer.md',
        'demo: declared agent plugins/blackhole-demo/agents/router.md frontmatter name must be router',
      ]);
    }));

  test('reads a yaml agent by its extension', () =>
    loadFixture((repo) => {
      write(repo, 'plugins/blackhole-demo/agents/router.yaml', 'name: router\n');
      write(repo, 'plugins/blackhole-demo/agents/implementer.yaml', 'name: wrong\n');
      expect(targetConformanceErrors(repo, tree, { ...loadSpec, agentExt: '.yaml' }, declared)).toEqual([
        'demo: declared agent plugins/blackhole-demo/agents/implementer.yaml frontmatter name must be implementer',
      ]);
    }));

  test('fails a missing skill and a skill that declares another name', () =>
    loadFixture((repo) => {
      write(repo, 'plugins/blackhole-demo/skills/pareto/SKILL.md', '---\nname: other\n---\n');
      const two = { ...declared, skills: ['blackhole', 'pareto', 'shadcn'] };
      expect(targetConformanceErrors(repo, tree, loadSpec, two).sort()).toEqual([
        'demo: declared skill plugins/blackhole-demo/skills/pareto/SKILL.md frontmatter name must be pareto',
        'demo: missing declared skill plugins/blackhole-demo/skills/shadcn/SKILL.md',
      ]);
    }));

  test('a missing blackhole skill entry yields exactly one SKILL.md error', () =>
    loadFixture((repo) => {
      fs.rmSync(path.join(repo, 'plugins/blackhole-demo/skills/blackhole/SKILL.md'));
      const errs = targetConformanceErrors(repo, tree, loadSpec, declared).filter((e) => e.includes('blackhole/SKILL.md'));
      expect(errs).toEqual(['demo: missing skill entry plugins/blackhole-demo/skills/blackhole/SKILL.md']);
    }));

  test('fails a missing hook patterns file', () =>
    loadFixture((repo) => {
      const file = 'plugins/blackhole-demo/hooks/patterns/file-patterns.json';
      fs.rmSync(path.join(repo, file));
      expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual([`demo: missing hook file ${file}`]);
    }));

  test('fails an unparsable hooks.json', () =>
    loadFixture((repo) => {
      write(repo, 'plugins/blackhole-demo/hooks/hooks.json', '{not json');
      expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual([expect.stringContaining('demo: hook file plugins/blackhole-demo/hooks/hooks.json does not load')]);
    }));

  test.each([
    ['braced', 'bash ${CLAUDE_PLUGIN_ROOT}/scripts/gone.sh'],
    ['quoted braced', 'bash "${CLAUDE_PLUGIN_ROOT}/scripts/gone.sh"'],
    ['bare', 'bash $CLAUDE_PLUGIN_ROOT/scripts/gone.sh'],
  ])('fails a %s plugin-root reference that does not resolve, and passes once it does', (_form, command) =>
    loadFixture((repo) => {
      write(repo, 'plugins/blackhole-demo/hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } }));
      expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual([
        'demo: hook file plugins/blackhole-demo/hooks/hooks.json references missing plugins/blackhole-demo/scripts/gone.sh',
      ]);
      write(repo, 'plugins/blackhole-demo/scripts/gone.sh', 'exit 0\n');
      expect(targetConformanceErrors(repo, tree, loadSpec, declared)).toEqual([]);
    }));

  test('a tree shipping skills/ or hooks/ declares skillsRoot or hooksDir in its spec', () => {
    const repo = path.resolve(import.meta.dirname, '..');
    const shipsFiles = (rel: string) => fs.existsSync(path.join(repo, rel)) && fs.readdirSync(path.join(repo, rel)).length > 0;
    for (const [id, s] of Object.entries(TARGET_SMOKE_SPECS)) {
      if (!s.skillsRoot) expect([id, shipsFiles(`${s.skillDir}/skills`)]).toEqual([id, false]);
      if (!s.hooksDir) expect([id, shipsFiles(`${s.skillDir}/hooks`)]).toEqual([id, false]);
    }
  });

  test('the source declares the campaign agents and the standalone skills', () => {
    const real = declaredTargetAssets(path.resolve(import.meta.dirname, '..'));
    expect(real.agents).toContain('implementer');
    expect(real.skills).toEqual(expect.arrayContaining(['blackhole', 'shadcn', 'pareto']));
  });
});

describe('allTargetConformanceErrors', () => {
  test('reports a spec whose registry entry is gone', () =>
    fixture((repo) => {
      const errs = allTargetConformanceErrors(repo, [tree], { demo: spec, stale: spec }, { agents: [], skills: [] });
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
