import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { EXEMPTIONS, evaluateClaudeLeak, hookFallbackErrors } from './checks/claude-leak.check.ts';
import { root } from './lib/build/paths.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const put = (rootDir: string, rel: string, body: string): void => {
  fs.mkdirSync(path.dirname(path.join(rootDir, rel)), { recursive: true });
  fs.writeFileSync(path.join(rootDir, rel), body, 'utf-8');
};

describe('evaluateClaudeLeak', () => {
  test.each([
    ['~/.claude', 'see `~/.claude/cache`'],
    ['CLAUDE_CONFIG_DIR', 'uses $CLAUDE_CONFIG_DIR here'],
    ['AskUserQuestion', 'call AskUserQuestion now'],
    ['CLAUDE_CODE_SESSION_ID', 'id is $CLAUDE_CODE_SESSION_ID'],
  ])('flags %s in a non-claude compiled tree with file, line and token', (token, line) => {
    withTempDir('claude-leak-', (dir) => {
      put(dir, 'codex-skills/blackhole/references/x.md', `# x\n${line}\n`);
      const errors = evaluateClaudeLeak(dir, []);
      expect(errors.length).toBeGreaterThanOrEqual(1);
      expect(errors[0]).toContain('codex-skills/blackhole/references/x.md:2');
      expect(errors.some((e) => e.includes(token))).toBe(true);
    });
  });

  test('allows the same text inside a claude root', () => {
    withTempDir('claude-leak-', (dir) => {
      put(dir, '.claude/skills/blackhole/references/x.md', 'AskUserQuestion ~/.claude CLAUDE_CONFIG_DIR\n');
      put(dir, 'plugins/blackhole-claude/skills/blackhole/references/x.md', 'AskUserQuestion\n');
      expect(evaluateClaudeLeak(dir, [])).toEqual([]);
    });
  });

  test('a declared exemption suppresses its token, and a stale exemption fails', () => {
    withTempDir('claude-leak-', (dir) => {
      put(dir, '.cursor/skills/blackhole/references/clarify-gates.md', '| Claude `AskUserQuestion` | x |\n');
      const ex = [{ relFile: 'clarify-gates.md', token: 'AskUserQuestion', reason: 'capability table' }];
      expect(evaluateClaudeLeak(dir, ex)).toEqual([]);
      fs.writeFileSync(path.join(dir, '.cursor/skills/blackhole/references/clarify-gates.md'), 'clean\n');
      const stale = evaluateClaudeLeak(dir, ex);
      expect(stale).toHaveLength(1);
      expect(stale[0]).toContain('stale exemption');
    });
  });

  test('every declared exemption names a reason', () => {
    for (const e of EXEMPTIONS) expect(e.reason.length).toBeGreaterThan(10);
  });

  test('the real committed trees are clean', () => {
    expect(evaluateClaudeLeak(root)).toEqual([]);
  });
});

describe('hookFallbackErrors', () => {
  test('every shipped hook template names an existing script with a non-hook invocation', () => {
    expect(hookFallbackErrors(root)).toEqual([]);
  });

  test('reports a hook command whose script is absent', () => {
    withTempDir('claude-leak-hook-', (dir) => {
      put(dir, 'templates/hooks/x.json', JSON.stringify({ hooks: { e: [{ command: 'bun run "${R:-.}"/scripts/nope.ts --hook' }] } }));
      const errors = hookFallbackErrors(dir);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('scripts/nope.ts');
    });
  });
});
