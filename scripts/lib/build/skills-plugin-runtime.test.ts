import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { root, SKILLS_PLUGIN_ROOT_TOKEN } from './paths.ts';
import {
  SKILLS_PLUGIN_ROOT_NOTE,
  SKILLS_PLUGIN_ROOT_SHELL_EXPR,
  SKILLS_ROOT_TREES,
  finalizeSkillsRootTrees,
  skillsRootInvocationErrors,
} from './skills-plugin-runtime.ts';

describe('skills-plugin-runtime constants', () => {
  test('exposes skills.sh root trees, quoted shell expr, and root override note', () => {
    expect(SKILLS_ROOT_TREES).toEqual(['SKILL.md', 'references', 'agents', 'rules', 'skills/blackhole']);
    expect(SKILLS_PLUGIN_ROOT_SHELL_EXPR).toBe(`"${SKILLS_PLUGIN_ROOT_TOKEN}"`);
    expect(SKILLS_PLUGIN_ROOT_NOTE).toContain('BLACKHOLE_PLUGIN_ROOT');
  });
});

describe('finalizeSkillsRootTrees & skillsRootInvocationErrors', () => {
  test('rewrites script invocations and template paths across root trees and injects SKILL.md note idempotently', () => {
    withTempDir('skills-plugin-runtime', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        'Binding runbook: `references/blackhole-protocol.md`.\n\nRun `bun run scripts/usage.ts`.\n',
      );
      fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'references', 'guide.md'),
        'Run `bash scripts/detect-frontend.sh` and open `templates/companion-files/README.md`.\n',
      );
      fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'agents', 'router.md'), 'bun scripts/doctor.ts\n');

      const before = skillsRootInvocationErrors(dir);
      expect(before.some((e) => e.includes('SKILL.md:3 runs repo-relative scripts/usage.ts'))).toBe(true);
      expect(before.some((e) => e.includes('references/guide.md:1 runs repo-relative scripts/detect-frontend.sh'))).toBe(true);
      expect(before.some((e) => e.includes('references/guide.md:1 cites bare templates/companion-files/README.md'))).toBe(true);
      expect(before.some((e) => e.includes('agents/router.md:1 runs repo-relative scripts/doctor.ts'))).toBe(true);

      finalizeSkillsRootTrees(dir);
      expect(skillsRootInvocationErrors(dir)).toEqual([]);

      const skill = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8');
      expect(skill).toContain(`bun run ${SKILLS_PLUGIN_ROOT_SHELL_EXPR}/scripts/usage.ts`);
      expect(skill).toContain(SKILLS_PLUGIN_ROOT_NOTE.trim());

      const guide = fs.readFileSync(path.join(dir, 'references', 'guide.md'), 'utf-8');
      expect(guide).toContain(`bash ${SKILLS_PLUGIN_ROOT_SHELL_EXPR}/scripts/detect-frontend.sh`);
      expect(guide).toContain(`${SKILLS_PLUGIN_ROOT_TOKEN}/templates/companion-files/README.md`);

      // Idempotent on second run
      finalizeSkillsRootTrees(dir);
      const skillAgain = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8');
      expect(skillAgain.split(SKILLS_PLUGIN_ROOT_NOTE.trim()).length - 1).toBe(1);
    });
  });

  test('flags filesystem-root /hooks/ paths in any skills root tree', () => {
    withTempDir('skills-plugin-runtime-hooks', (dir) => {
      fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'agents', 'implementer.md'),
        'Read `/hooks/patterns/file-patterns.json` before staging.\n',
      );
      const errors = skillsRootInvocationErrors(dir);
      expect(errors).toEqual([
        'skills.sh root: agents/implementer.md:1 cites /hooks/ at the filesystem root',
      ]);
    });
  });

  test('passes on the live repository root trees', () => {
    expect(skillsRootInvocationErrors(root)).toEqual([]);
  });
});
