import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { root } from './paths.ts';
import {
  PLUGIN_ROOT_NOTE,
  PLUGIN_ROOT_SHELL_EXPR,
  PLUGIN_ROOT_UNSET_MESSAGE,
  SESSION_START_EXPORT_COMMAND,
  claudePluginRuntimeErrors,
  listRuntimeScriptEntrypoints,
  rewriteRootPinnedInvocations,
  rewriteScriptInvocations,
  unrewrittenInvocationErrors,
  runtimeScriptClosure,
  withSessionStartExport,
} from './claude-plugin-runtime.ts';
import { rewritableFiles } from './bundled-templates.ts';
import { listRootedScripts } from '../script-invocations.ts';
import { IS_WINDOWS, populateClaudeFixtureTree, withTempDir } from '../test-fixtures.ts';

describe('listRuntimeScriptEntrypoints', () => {
  test('finds plain and --cwd-pinned bun invocations', () => {
    withTempDir('runtime-entry', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'a.md'),
        'run `bun scripts/forge-scope.ts`, then `bun run scripts/lib/state-write-guard.ts --tmp x`, ' +
          'then `bun run --cwd <repo_root> scripts/plan-quality-gate.ts`.',
      );
      expect(listRuntimeScriptEntrypoints(dir)).toEqual([
        'scripts/forge-scope.ts',
        'scripts/lib/state-write-guard.ts',
        'scripts/plan-quality-gate.ts',
      ]);
    });
  });
});

describe('listRuntimeScriptEntrypoints (bash .sh form)', () => {
  test('finds bash scripts/x.sh calls and ignores bare citations and consumer-owned scripts', () => {
    withTempDir('runtime-entry-sh', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'a.md'),
        'Run `bash scripts/detect-doc-schema.sh index documentation/INDEX.md`, then `bash scripts/detect-frontend.sh`. ' +
          'Cited only: `scripts/detect-monorepo.sh`. Consumer-owned: `./scripts/setup.sh`.',
      );
      expect(listRuntimeScriptEntrypoints(dir)).toEqual(['scripts/detect-doc-schema.sh', 'scripts/detect-frontend.sh']);
    });
  });
});

describe('runtimeScriptClosure', () => {
  test('ships a .sh entry as-is without an import scan, and still throws on a missing one', () => {
    expect(runtimeScriptClosure(['scripts/detect-doc-schema.sh'])).toEqual(['scripts/detect-doc-schema.sh']);
    expect(() => runtimeScriptClosure(['scripts/no-such-script.sh'])).toThrow(/does not exist/);
  });

  test('follows relative imports, including extensionless ones', () => {
    const closure = runtimeScriptClosure(['scripts/campaign-resume-signal.ts']);
    expect(closure).toContain('scripts/campaign-resume-signal.ts');
    // imported as './validate-worker-json' with no extension
    expect(closure).toContain('scripts/validate-worker-json.ts');
    expect(closure.every((rel) => fs.existsSync(path.join(root, rel)))).toBe(true);
  });

  test('throws on an invoked script that does not exist', () => {
    expect(() => runtimeScriptClosure(['scripts/no-such-script.ts'])).toThrow(/does not exist/);
  });
});

describe('rewriteScriptInvocations', () => {
  test('prefixes the plugin root on plain invocations', () => {
    const before = 'bun scripts/a.ts; bun run scripts/lib/b.ts';
    expect(rewriteScriptInvocations(before)).toBe(
      'bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/a.ts; bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/b.ts',
    );
  });

  test('keeps the --cwd pin on the operated tree and points the script at the plugin root', () => {
    for (const cwd of ['"$X"', '<abs repo-root>', '`<this worktree>`', '/abs/path', '"${BLACKHOLE_PLUGIN_ROOT:-vendor/blackhole}"']) {
      expect(rewriteScriptInvocations(`bun run --cwd ${cwd} scripts/c.ts --repo-root r`)).toBe(
        `bun run --cwd ${cwd} "\${BLACKHOLE_PLUGIN_ROOT:-\${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/c.ts --repo-root r`,
      );
    }
  });

  test('rewrites two invocations on one line independently', () => {
    expect(rewriteScriptInvocations('bun run --cwd <a> scripts/x.ts && bun run scripts/y.ts')).toBe(
      'bun run --cwd <a> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/x.ts && bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/y.ts',
    );
  });

  test('rewrites a bash scripts/x.sh call to the plugin root, idempotently', () => {
    const rewritten = 'bash "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/detect-doc-schema.sh index x';
    expect(rewriteScriptInvocations('bash scripts/detect-doc-schema.sh index x')).toBe(rewritten);
    expect(rewriteScriptInvocations(rewritten)).toBe(rewritten);
  });

  test('leaves a bare citation and a consumer-owned ./scripts/ call untouched', () => {
    const prose = 'see `scripts/detect-monorepo.sh`; run ./scripts/setup.sh';
    expect(rewriteScriptInvocations(prose)).toBe(prose);
  });

  test('is idempotent on an already rewritten invocation', () => {
    const once = rewriteScriptInvocations('bun run --cwd <r> scripts/c.ts; bun scripts/a.ts');
    expect(rewriteScriptInvocations(once)).toBe(once);
  });
});

describe('claudePluginRuntimeErrors (unrewritten invocations)', () => {
  test('flags a compiled markdown file that still invokes a repo-relative script', () => {
    withTempDir('runtime-errors', (dir) => {
      fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), '{"BLACKHOLE_PLUGIN_ROOT":1}');
      fs.writeFileSync(path.join(dir, 'x.md'), 'bun run --cwd <r> scripts/plan-quality-gate.ts');
      expect(unrewrittenInvocationErrors(dir)).toEqual(['Claude bundle: x.md:1 runs repo-relative scripts/plan-quality-gate.ts']);
      fs.writeFileSync(path.join(dir, 'x.md'), rewriteScriptInvocations('bun run --cwd <r> scripts/plan-quality-gate.ts'));
      expect(unrewrittenInvocationErrors(dir)).toEqual([]);
    });
  });
});

describe('unrewrittenInvocationErrors (bash .sh form)', () => {
  test('flags a repo-relative bash scripts/x.sh call, and is empty after the rewrite', () => {
    withTempDir('runtime-errors-sh', (dir) => {
      fs.writeFileSync(path.join(dir, 'x.md'), 'bash scripts/x.sh');
      expect(unrewrittenInvocationErrors(dir)).toEqual(['Claude bundle: x.md:1 runs repo-relative scripts/x.sh']);
      fs.writeFileSync(path.join(dir, 'x.md'), rewriteScriptInvocations('bash scripts/x.sh'));
      expect(unrewrittenInvocationErrors(dir)).toEqual([]);
    });
  });
});

describe('withSessionStartExport', () => {
  test('adds one SessionStart entry and keeps existing events', () => {
    const once = withSessionStartExport({ hooks: { PreToolUse: [{ matcher: 'Bash' }] } });
    const twice = withSessionStartExport(once);
    expect(twice.hooks.PreToolUse).toEqual([{ matcher: 'Bash' }]);
    expect(twice.hooks.SessionStart).toHaveLength(1);
  });
});

describe('finalized Claude bundle', () => {
  test('ships every runtime entry point, cites no repo-relative path, and exports the root', () => {
    withTempDir('runtime-bundle', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      expect(claudePluginRuntimeErrors(destRoot)).toEqual([]);
      const skill = fs.readFileSync(path.join(destRoot, 'skills', 'blackhole', 'SKILL.md'), 'utf-8');
      expect(skill).toContain(PLUGIN_ROOT_NOTE);
      const agent = fs.readFileSync(path.join(destRoot, 'agents', 'router.md'), 'utf-8');
      expect(agent).toContain('${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/blackhole-vcodes.md');
    });
  });

  test('registers only the SessionStart export and ships no guard validator (ADR-065)', () => {
    withTempDir('runtime-bundle-noguard', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      const parsed = JSON.parse(fs.readFileSync(path.join(destRoot, 'hooks', 'hooks.json'), 'utf-8')) as {
        hooks: Record<string, unknown[]>;
      };
      expect(Object.keys(parsed.hooks)).toEqual(['SessionStart']);
      expect(fs.readdirSync(path.join(destRoot, 'hooks')).sort()).toEqual(['hooks.json', 'patterns']);
      expect(fs.readdirSync(path.join(destRoot, 'hooks', 'patterns'))).toEqual(['file-patterns.json']);
    });
  });

  test('ships the detector shell scripts byte-identical and anchors the planner call, runnable from a consumer cwd', () => {
    withTempDir('runtime-bundle-sh', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      for (const name of ['detect-doc-schema.sh', 'detect-frontend.sh']) {
        const shipped = path.join(destRoot, 'scripts', name);
        expect(fs.readFileSync(shipped).equals(fs.readFileSync(path.join(root, 'scripts', name)))).toBe(true);
        expect(fs.statSync(shipped).mode & 0o111).not.toBe(0);
      }
      const planner = fs.readFileSync(path.join(destRoot, 'agents', 'planner.md'), 'utf-8');
      expect(planner).toContain('bash "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/detect-doc-schema.sh index documentation/INDEX.md');
      expect(claudePluginRuntimeErrors(destRoot)).toEqual([]);

      withTempDir('runtime-consumer', (consumer) => {
        fs.mkdirSync(path.join(consumer, 'documentation'));
        fs.writeFileSync(
          path.join(consumer, 'documentation', 'INDEX.md'),
          '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n',
        );
        const cmd = rewriteScriptInvocations('bash scripts/detect-doc-schema.sh index documentation/INDEX.md');
        const r = Bun.spawnSync(['bash', '-c', cmd], {
          cwd: consumer,
          env: { ...process.env, BLACKHOLE_PLUGIN_ROOT: destRoot },
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(r.exitCode).toBe(0);
        expect(r.stdout.toString().trim()).toBe('schema=blackhole');
      });

      fs.rmSync(path.join(destRoot, 'scripts', 'detect-doc-schema.sh'));
      expect(claudePluginRuntimeErrors(destRoot).some((e) => e.includes('missing runtime script scripts/detect-doc-schema.sh'))).toBe(true);
    });
  });

  test('reports a missing script, a repo-relative citation, and a missing SessionStart export', () => {
    withTempDir('runtime-bundle', (destRoot) => {
      populateClaudeFixtureTree(destRoot);
      fs.rmSync(path.join(destRoot, 'scripts', 'forge-scope.ts'));
      fs.appendFileSync(path.join(destRoot, 'agents', 'router.md'), '\nsee plugins/blackhole-claude/rules/x.md and `templates/companion-files/README.md`\n');
      fs.writeFileSync(path.join(destRoot, 'hooks', 'hooks.json'), '{"hooks":{}}');
      const errors = claudePluginRuntimeErrors(destRoot);
      expect(errors.some((e) => e.includes('missing runtime script scripts/forge-scope.ts'))).toBe(true);
      expect(errors.some((e) => e.includes('agents/router.md cites repo-relative'))).toBe(true);
      expect(errors.some((e) => e.includes('cites bare templates/companion-files/README.md'))).toBe(true);
      expect(errors.some((e) => e.includes('SessionStart'))).toBe(true);
    });
  });
});

describe('rewriteRootPinnedInvocations', () => {
  const pinned = 'bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/lib/x.ts --issue <N>';

  test('writes the quoted root into the script path once and leaves every other call', () => {
    const rooted = `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" ${PLUGIN_ROOT_SHELL_EXPR}/scripts/lib/x.ts --issue <N>`;
    expect(rewriteRootPinnedInvocations(`a \`${pinned}\` b`)).toBe(`a \`${rooted}\` b`);
    expect(rewriteRootPinnedInvocations(rooted)).toBe(rooted);
    for (const other of ['bun run scripts/x.ts', 'bun scripts/x.ts', 'bun run --cwd <abs repo-root> scripts/x.ts', 'bash scripts/x.sh', '`--cwd "$BLACKHOLE_PLUGIN_ROOT"` pins it']) {
      expect(rewriteRootPinnedInvocations(other)).toBe(other);
    }
  });

  test('the committed .claude playbooks hold no pinned call without its root', () => {
    const claude = path.join(root, '.claude');
    expect(listRootedScripts(claude)).toContain('scripts/issue-text.ts');
    for (const sub of ['agents', 'rules', 'skills/blackhole']) {
      for (const file of rewritableFiles(path.join(claude, sub))) {
        const text = fs.readFileSync(file, 'utf-8');
        expect(rewriteRootPinnedInvocations(text)).toBe(text);
      }
    }
  });

  test.skipIf(IS_WINDOWS)('a script that the root lacks fails with the root in the message, and no copy of the working directory runs', () => {
    withTempDir('rooted-call', (dir) => {
      const pluginRoot = path.join(dir, 'old root');
      const cwd = path.join(dir, 'cwd');
      fs.mkdirSync(pluginRoot);
      fs.mkdirSync(path.join(cwd, 'scripts', 'lib'), { recursive: true });
      fs.writeFileSync(path.join(cwd, 'scripts', 'lib', 'x.ts'), 'console.log("wrong copy");');
      const call = (env: Record<string, string>) => {
        const { BLACKHOLE_PLUGIN_ROOT: _b, CLAUDE_PLUGIN_ROOT: _c, ...rest } = process.env;
        return spawnSync('sh', ['-c', rewriteRootPinnedInvocations(pinned.replace('<N>', '1'))], { cwd, env: { ...rest, ...env }, encoding: 'utf-8' });
      };
      const missing = call({ BLACKHOLE_PLUGIN_ROOT: pluginRoot });
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain(path.join(pluginRoot, 'scripts', 'lib', 'x.ts'));
      const unset = call({});
      expect(unset.status).not.toBe(0);
      expect(unset.stderr).toContain(PLUGIN_ROOT_UNSET_MESSAGE);
      expect(missing.stdout + unset.stdout).toBe('');
      fs.mkdirSync(path.join(pluginRoot, 'scripts', 'lib'), { recursive: true });
      fs.writeFileSync(path.join(pluginRoot, 'scripts', 'lib', 'x.ts'), 'console.log("pinned copy");');
      expect(call({ BLACKHOLE_PLUGIN_ROOT: pluginRoot }).stdout.trim()).toBe('pinned copy');
    });
  });
});

const hasDash = !IS_WINDOWS && spawnSync('dash', ['-c', ':']).status === 0;
const HOOK_PATHS = [
  '/plain/path', '/with space/p', "/it's/p", '/d$ollar/p', '/back`tick`/p',
  '/new\nline/p', "/q'\\''q/p", '/cmd$(touch __SENTINEL__)/p', '/fmt%s%n%d/p',
];

const runHook = (shell: string, dir: string, env: Record<string, string>, seed?: string) => {
  const envFile = path.join(dir, 'env.sh');
  if (seed !== undefined) fs.writeFileSync(envFile, seed);
  const useFile = env.CLAUDE_ENV_FILE !== '';
  const res = spawnSync(shell, ['-c', SESSION_START_EXPORT_COMMAND], {
    env: { PATH: process.env.PATH ?? '', ...(useFile ? { CLAUDE_ENV_FILE: envFile } : {}), ...env, CLAUDE_ENV_FILE: useFile ? envFile : '' },
    encoding: 'utf-8',
  });
  return { status: res.status, stderr: res.stderr, envFile: fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf-8') : null, file: envFile };
};

const sourced = (file: string): string =>
  spawnSync('bash', ['-c', 'set -e; . "$1"; printf %s "$BLACKHOLE_PLUGIN_ROOT"', 'x', file], { encoding: 'utf-8' }).stdout;

// POSIX-only: spawns sh/dash/bash to exercise POSIX shell quoting in SESSION_START_EXPORT_COMMAND.
for (const [shell, available] of [['sh', true], ['dash', hasDash]] as const) {
  describe.skipIf(IS_WINDOWS || !available)(`SESSION_START_EXPORT_COMMAND under ${shell}`, () => {
  for (const rawPath of HOOK_PATHS) {
    test(`round-trips ${JSON.stringify(rawPath)} byte-exactly`, () => {
      withTempDir('hook-rt', (dir) => {
        const sentinel = path.join(dir, 'hook-sentinel-never-created');
        const p = rawPath.replace('__SENTINEL__', sentinel);
        const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: p });
        expect(r.status).toBe(0);
        expect(r.stderr).toBe('');
        expect(sourced(r.file)).toBe(p);
        expect(fs.existsSync(sentinel)).toBe(false);
      });
    });
  }
  test('recovers from a poisoned newline-less prefix left by an older version', () => {
    withTempDir('hook-poison', (dir) => {
      const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' }, '# stale note');
      expect(sourced(r.file)).toBe('/real/path');
    });
  });
  test('a double run leaves two valid export lines', () => {
    withTempDir('hook-twice', (dir) => {
      runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' });
      const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' });
      expect(sourced(r.file)).toBe('/real/path');
      expect((r.envFile ?? '').split('\n').filter((l) => l.startsWith('export BLACKHOLE_PLUGIN_ROOT=')).length).toBe(2);
    });
  });
  test('warns and writes nothing when CLAUDE_ENV_FILE is unset', () => {
    withTempDir('hook-noenv', (dir) => {
      const r = runHook(shell, dir, { CLAUDE_ENV_FILE: '', CLAUDE_PLUGIN_ROOT: '/real/path' });
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('BLACKHOLE_PLUGIN_ROOT');
      expect(r.envFile).toBeNull();
    });
  });
  test('warns and writes nothing when CLAUDE_PLUGIN_ROOT is unset', () => {
    withTempDir('hook-noroot', (dir) => {
      const r = runHook(shell, dir, {});
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('BLACKHOLE_PLUGIN_ROOT');
      expect(r.envFile).toBeNull();
    });
  });
  test('a pinned root is exported in silence and wins over the export of an earlier start', () => {
    withTempDir('hook-pinned', (dir) => {
      const pin = "/pin of $x, `y` and it's";
      runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' });
      const r = runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path', BLACKHOLE_PLUGIN_ROOT: pin });
      expect(r.status).toBe(0);
      expect(r.stderr).toBe('');
      expect(sourced(r.file)).toBe(pin);
      expect(sourced(runHook(shell, dir, { CLAUDE_PLUGIN_ROOT: '/real/path' }).file)).toBe('/real/path');
    });
  });
  test('a pinned root needs no export when CLAUDE_ENV_FILE is unset', () => {
    withTempDir('hook-pinned-noenv', (dir) => {
      expect(runHook(shell, dir, { CLAUDE_ENV_FILE: '', BLACKHOLE_PLUGIN_ROOT: '/pinned' })).toMatchObject({ status: 0, stderr: '', envFile: null });
    });
  });
  });
}
