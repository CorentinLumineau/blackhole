import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  EFFORT_LEVELS,
  RECORD_ALLOWED_TOOLS,
  RECORD_DISALLOWED_TOOLS,
  buildClaudeArgs,
  defaultClaudeRunner,
  effortEnv,
  sandboxRunEnv,
  type ClaudeRunRequest,
} from './claude-runner.ts';

function sampleRequest(overrides: Partial<ClaudeRunRequest> = {}): ClaudeRunRequest {
  const base = path.join(os.tmpdir(), 'claude-runner-sample');
  return {
    cwd: path.join(base, 'sb'),
    stateDir: path.join(base, 'state'),
    toolsDir: path.join(base, 'tools'),
    prompt: 'implement feature',
    model: 'sonnet',
    maxTurns: 8,
    pluginDir: path.join(base, 'plugin'),
    env: {},
    agent: 'implementer',
    ...overrides,
  };
}

describe('claude-runner', () => {
  it('exposes the supported effort levels and builds effortEnv', () => {
    expect(EFFORT_LEVELS).toEqual(['low', 'medium', 'high']);
    expect(effortEnv('high')).toEqual({ CLAUDE_CODE_EFFORT_LEVEL: 'high' });
    expect(effortEnv(undefined)).toEqual({ CLAUDE_CODE_EFFORT_LEVEL: undefined });
  });

  it('builds hermetic Claude CLI args with allowlist, denylist, and plugin Read permission', () => {
    const req = sampleRequest({ agent: 'router', maxTurns: 5 });
    const args = buildClaudeArgs(req);
    const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];

    expect(after('-p')).toBe('implement feature');
    expect(after('--model')).toBe('sonnet');
    expect(after('--max-turns')).toBe('5');
    expect(after('--agent')).toBe('blackhole:router');
    expect(after('--permission-mode')).toBe('acceptEdits');
    expect(after('--setting-sources')).toBe('project');
    expect(args).toContain('--strict-mcp-config');
    expect(after('--allowedTools')?.split(',')).toEqual([
      ...RECORD_ALLOWED_TOOLS,
      `Read(/${path.resolve(req.pluginDir)}/**)`,
    ]);
    expect(after('--disallowedTools')?.split(',')).toEqual([...RECORD_DISALLOWED_TOOLS]);
  });

  it('removes the bun run deny rule and adds gate hook settings when bunRun is non-empty', () => {
    const args = buildClaudeArgs(sampleRequest({ bunRun: ['compute-body-hash.ts'] }));
    const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];

    expect(after('--disallowedTools')?.split(',')).not.toContain('Bash(bun run *)');
    const settings = JSON.parse(after('--settings') as string);
    expect(settings.hooks?.PreToolUse).toHaveLength(1);
    expect(settings.attribution).toEqual({ commit: '', pr: '', sessionUrl: false });
  });

  it('isolates sandboxRunEnv from host forge tokens and git overrides while preserving HOME', () => {
    const base = path.join(os.tmpdir(), 'sandbox-env-test');
    const sb = {
      stateDir: path.join(base, 'state'),
      env: {
        PATH: `${path.join(base, 'bin')}${path.delimiter}/usr/bin`,
        E2E_FORGE_STATE: path.join(base, 'state', 'forge.json'),
        E2E_FORGE_LOG: path.join(base, 'state', 'forge.jsonl'),
        E2E_FORGE_SANDBOX: path.join(base, 'repo'),
        TMPDIR: path.join(base, 'run-tmp'),
        CLAUDE_CODE_TMPDIR: path.join(base, 'run-tmp'),
      },
    };
    const env = sandboxRunEnv(sb, {
      HOME: path.join(base, 'home'),
      GH_TOKEN: 'secret-token',
      GIT_DIR: path.join(base, 'host.git'),
      PATH: '/usr/bin',
    });

    expect(env.PATH).toBe(sb.env.PATH);
    expect(env.HOME).toBe(path.join(base, 'home'));
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.E2E_FORGE_SANDBOX).toBe(sb.env.E2E_FORGE_SANDBOX);
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
  });

  it('invokes claude CLI via defaultClaudeRunner and surfaces version, status, and streams', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-claude-runner-'));
    const origPath = process.env.PATH;
    try {
      fs.writeFileSync(
        path.join(dir, 'claude'),
        '#!/bin/sh\nif [ "$1" = --version ]; then echo "9.9.9 (test)"; exit 0; fi\necho ok-out; echo ok-err >&2; exit 0\n',
        { mode: 0o755 },
      );
      process.env.PATH = `${dir}${path.delimiter}${origPath}`;
      const res = defaultClaudeRunner(
        sampleRequest({ cwd: dir, stateDir: dir, toolsDir: dir, pluginDir: dir, env: { ...process.env } }),
      );
      expect(res).toEqual({
        status: 0,
        stdout: 'ok-out\n',
        stderr: 'ok-err\n',
        claudeVersion: '9.9.9 (test)',
      });
    } finally {
      process.env.PATH = origPath;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
