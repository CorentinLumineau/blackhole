import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { AGENT_NAMES } from './build/facts.ts';
import { IS_WINDOWS, withTempDir } from './test-fixtures.ts';
import {
  buildWorkerCommand,
  isAgentRole,
  resolveAgentFile,
  splitFrontmatter,
  thinkingForEffort,
  workerPreamble,
} from './unharnessed-worker.ts';

const AGENT = '---\nname: reviewer\ndescription: d\neffort: high\ndisallowedTools: [Write, Edit, Delete]\n---\n\nYou review PRs.\n';

describe('unharnessed worker command', () => {
  test('splits frontmatter and keeps only the body for the child session', () => {
    const { frontmatter, body } = splitFrontmatter(AGENT);
    expect(frontmatter).toMatchObject({ name: 'reviewer', effort: 'high', disallowedTools: '[Write, Edit, Delete]' });
    expect(body.trim()).toBe('You review PRs.');
    expect(splitFrontmatter('no frontmatter')).toEqual({ frontmatter: {}, body: 'no frontmatter' });
  });

  test('maps agent effort to --thinking and ignores unknown values', () => {
    expect(thinkingForEffort('low')).toBe('low');
    expect(thinkingForEffort('max')).toBe('max');
    expect(thinkingForEffort('extreme')).toBeNull();
    expect(thinkingForEffort(undefined)).toBeNull();
  });

  test('builds a headless unharnessed -p call in the worktree with the role appended to the system prompt', () => {
    const cmd = buildWorkerCommand({ role: 'reviewer', pluginRoot: '/p', agentFile: AGENT, prompt: 'review #7', cwd: '/wt-7' });
    expect(cmd.bin).toBe('unharnessed');
    expect(cmd.args.slice(0, 6)).toEqual(['-p', '--cwd', '/wt-7', '--no-session', '--thinking', 'high']);
    const append = cmd.args[cmd.args.indexOf('--append-system-prompt') + 1];
    expect(append).toContain('Blackhole `reviewer` worker');
    expect(append).toContain('Plugin root: `/p`');
    expect(append).toContain('read-only');
    expect(append).toContain('You review PRs.');
    expect(append).not.toContain('disallowedTools');
    // The prompt follows `--` so a prompt starting with a dash is never read as a flag.
    expect(cmd.args.slice(-2)).toEqual(['--', 'review #7']);
    expect(cmd.env).toEqual({ BLACKHOLE_PLUGIN_ROOT: '/p', BLACKHOLE_WORKER_ROLE: 'reviewer' });
  });

  test('explicit model, thinking, session and binary override the defaults', () => {
    const cmd = buildWorkerCommand({
      role: 'implementer', pluginRoot: '/p', agentFile: AGENT, prompt: 'x', cwd: '/w',
      model: 'anthropic/claude-sonnet-5', thinking: 'minimal', keepSession: true, bin: '/opt/uh',
    });
    expect(cmd.bin).toBe('/opt/uh');
    expect(cmd.args).not.toContain('--no-session');
    expect(cmd.args.slice(0, 7)).toEqual(['-p', '--cwd', '/w', '--model', 'anthropic/claude-sonnet-5', '--thinking', 'minimal']);
  });

  test('a writing role is not told it is read-only', () => {
    expect(workerPreamble('implementer', '/p', false)).not.toContain('read-only');
    const cmd = buildWorkerCommand({ role: 'implementer', pluginRoot: '/p', agentFile: '---\nname: implementer\neffort: medium\n---\nbody', prompt: 'x', cwd: '/w' });
    expect(cmd.args[cmd.args.indexOf('--append-system-prompt') + 1]).not.toContain('read-only');
  });

  test('every role resolves to a shipped agent file at the repo root layout', () => {
    const root = path.resolve(import.meta.dir, '..', '..');
    for (const role of AGENT_NAMES) {
      expect(isAgentRole(role)).toBe(true);
      expect(resolveAgentFile(root, role)).toBe(path.join(root, 'agents', `${role}.md`));
    }
    expect(isAgentRole('coder')).toBe(false);
  });

  test('falls back to .claude/agents and returns null when no layout has the file', () => {
    withTempDir('uh-agents', (dir) => {
      expect(resolveAgentFile(dir, 'router')).toBeNull();
      fs.mkdirSync(path.join(dir, '.claude', 'agents'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude', 'agents', 'router.md'), AGENT);
      expect(resolveAgentFile(dir, 'router')).toBe(path.join(dir, '.claude', 'agents', 'router.md'));
    });
  });

  // POSIX-only: spawns a #!/bin/sh executable stub created with chmod 0o755 as UNHARNESSED_BIN.
  test.skipIf(IS_WINDOWS)('the CLI runs the child with the plugin root exported and writes its output to --out', () => {
    withTempDir('uh-cli', (dir) => {
      // A stand-in binary that echoes what the real one would receive.
      const fake = path.join(dir, 'fake-unharnessed');
      fs.writeFileSync(fake, '#!/bin/sh\necho "root=$BLACKHOLE_PLUGIN_ROOT role=$BLACKHOLE_WORKER_ROLE cwd=$(pwd -P) last=$(eval echo \\${$#})"\nexit 3\n');
      fs.chmodSync(fake, 0o755);
      const out = path.join(dir, 'out', 'result.md');
      const script = path.resolve(import.meta.dir, '..', 'unharnessed-worker.ts');
      const r = spawnSync('bun', ['run', script, '--role', 'router', '--prompt', 'route #9', '--cwd', dir, '--out', out], {
        env: { ...process.env, UNHARNESSED_BIN: fake, BLACKHOLE_PLUGIN_ROOT: '' },
        encoding: 'utf8',
      });
      expect(r.status).toBe(3);
      const written = fs.readFileSync(out, 'utf8');
      expect(written).toContain(`root=${path.resolve(import.meta.dir, '..', '..')}`);
      expect(written).toContain('role=router');
      expect(written).toContain(`cwd=${fs.realpathSync(dir)}`);
      expect(written).toContain('last=route #9');
    });
  });

  test('the CLI refuses an unknown role, a missing prompt and an unknown thinking level with exit 2', () => {
    const script = path.resolve(import.meta.dir, '..', 'unharnessed-worker.ts');
    const run = (...args: string[]) => spawnSync('bun', ['run', script, ...args], { encoding: 'utf8' }).status;
    expect(run('--role', 'coder', '--prompt', 'x')).toBe(2);
    expect(run('--role', 'router')).toBe(2);
    expect(run('--role', 'router', '--prompt', 'x', '--thinking', 'huge')).toBe(2);
    expect(run('--role', 'router', '--prompt', 'x', '--bogus', '1')).toBe(2);
  });
});
