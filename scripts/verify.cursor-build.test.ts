import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { evaluateCursorBuild, runChecks } from './checks/cursor-build.check.ts';
import { AGENT_NAMES, RULES_LIST } from './lib/build/facts.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { listStandaloneSkillNames } from './lib/build/paths.ts';

const populateCursorFixtureTree = (rootDir: string): void => {
  fs.mkdirSync(path.join(rootDir, '.cursor', 'agents'), { recursive: true });
  for (const name of AGENT_NAMES) {
    fs.writeFileSync(path.join(rootDir, '.cursor', 'agents', `${name}.md`), `# ${name}\n`, 'utf-8');
  }

  for (const dir of ['.cursor/rules', 'rules']) {
    fs.mkdirSync(path.join(rootDir, dir), { recursive: true });
    for (const rule of RULES_LIST) {
      fs.writeFileSync(path.join(rootDir, dir, rule.replace(/\.md$/, '.mdc')), `# ${rule}\n`, 'utf-8');
    }
  }

  for (const prefix of ['', '.cursor']) {
    const base = prefix ? path.join(rootDir, prefix) : rootDir;
    fs.mkdirSync(path.join(base, 'skills', 'blackhole', 'references'), { recursive: true });
    fs.writeFileSync(path.join(base, 'skills', 'blackhole', 'SKILL.md'), '# blackhole\n', 'utf-8');
    fs.writeFileSync(path.join(base, 'skills', 'blackhole', 'references', 'ref.md'), '# ref\n', 'utf-8');
    fs.mkdirSync(path.join(base, 'skills', 'shadcn'), { recursive: true });
    fs.writeFileSync(path.join(base, 'skills', 'shadcn', 'SKILL.md'), '# shadcn\n', 'utf-8');
    for (const name of listStandaloneSkillNames()) {
      fs.mkdirSync(path.join(base, 'skills', name), { recursive: true });
      fs.writeFileSync(path.join(base, 'skills', name, 'SKILL.md'), `# ${name}\n`, 'utf-8');
    }
  }

  fs.writeFileSync(path.join(rootDir, '.cursor', 'environment.json'), JSON.stringify({ name: 'Blackhole' }), 'utf-8');
  fs.writeFileSync(path.join(rootDir, '.cursor', 'settings.json'), JSON.stringify({ plugins: {} }), 'utf-8');
};

describe('evaluateCursorBuild', () => {
  test('returns [] on a complete, platform-clean Cursor fixture tree', () => {
    withTempDir('cursor-build-test-', (rootDir) => {
      populateCursorFixtureTree(rootDir);
      expect(evaluateCursorBuild(rootDir)).toEqual([]);
    });
  });

  test('reports missing Cursor agent, rule, skill, and config artifacts', () => {
    withTempDir('cursor-build-test-', (rootDir) => {
      populateCursorFixtureTree(rootDir);
      fs.unlinkSync(path.join(rootDir, '.cursor', 'agents', 'coordinator.md'));
      fs.unlinkSync(path.join(rootDir, '.cursor', 'rules', 'blackhole-state.mdc'));
      fs.unlinkSync(path.join(rootDir, 'rules', 'blackhole-protocol.mdc'));
      fs.unlinkSync(path.join(rootDir, '.cursor', 'environment.json'));

      const errors = evaluateCursorBuild(rootDir);
      expect(errors.some((e) => e.includes('.cursor/agents/'))).toBe(true);
      expect(errors.some((e) => e.includes('.cursor/rules/blackhole-state.mdc'))).toBe(true);
      expect(errors.some((e) => e.includes('rules/blackhole-protocol.mdc'))).toBe(true);
      expect(errors.some((e) => e.includes('.cursor/environment.json'))).toBe(true);
    });
  });

  test('reports leaked non-cursor platform conditional markers', () => {
    withTempDir('cursor-build-test-', (rootDir) => {
      populateCursorFixtureTree(rootDir);
      fs.writeFileSync(
        path.join(rootDir, '.cursor', 'rules', 'blackhole-protocol.mdc'),
        '{{#claude}}claude-only{{/claude}}\n',
        'utf-8',
      );
      const errors = evaluateCursorBuild(rootDir);
      expect(errors.some((e) => e.includes('raw platform conditional') && e.includes('claude'))).toBe(true);
    });
  });
});

describe('runChecks live tree', () => {
  test('V-CURSOR-01 passes against the live compiled repository', () => {
    const prev = process.env.VERIFY_SKIP_BUILD;
    process.env.VERIFY_SKIP_BUILD = '1';
    try {
      const results = runChecks();
      expect(results).toEqual([{ id: 'V-CURSOR-01', ok: true }]);
    } finally {
      if (prev === undefined) delete process.env.VERIFY_SKIP_BUILD;
      else process.env.VERIFY_SKIP_BUILD = prev;
    }
  });
});
