import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PLUGIN_ROOT_SHELL_EXPR } from '../build/claude-plugin-runtime.ts';
import { gateHookSettings, permitsGate } from './gate-permission.ts';
import { FixtureError } from './types.ts';

// The recorder and the shell it speaks to are POSIX only.
describe.skipIf(process.platform === 'win32')('gate permission of a recorded run', () => {
  let root: string;
  let sandbox: string;
  let pluginDir: string;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bh-gate-')));
    sandbox = path.join(root, 'sandbox');
    pluginDir = path.join(root, 'plugin');
    fs.mkdirSync(path.join(sandbox, '.blackhole'), { recursive: true });
    fs.mkdirSync(path.join(sandbox, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'scripts'), { recursive: true });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const permits = (command: string, cwd = sandbox): boolean => permitsGate(command, { sandbox, pluginDir, cwd });
  const dispatchArgs = (): string => `--issue 42 --campaign-dir ${sandbox}/.blackhole --phase dispatch`;
  const carryArgs = (): string => `--manifest ${sandbox}/.blackhole/staged/42/manifest.json --repo-root ${sandbox} --staging-root ${sandbox}`;
  const dispatch = (): string => `bun run ${pluginDir}/scripts/route-artifacts.ts ${dispatchArgs()}`;

  it('allows both gates in each form an agent writes the plugin root', () => {
    const roots = [PLUGIN_ROOT_SHELL_EXPR, `"${PLUGIN_ROOT_SHELL_EXPR.slice(1, -1)}`, '"$BLACKHOLE_PLUGIN_ROOT"', '${BLACKHOLE_PLUGIN_ROOT}', pluginDir];
    for (const written of roots) {
      const close = written.startsWith('"$') && !written.endsWith('"') ? '"' : '';
      expect([written, permits(`bun run ${written}/scripts/route-artifacts.ts${close} ${dispatchArgs()}`)]).toEqual([written, true]);
      expect([written, permits(`bun run --cwd ${sandbox} ${written}/scripts/carry-staged-artifacts.ts${close} ${carryArgs()}`)]).toEqual([written, true]);
    }
    expect(permits(`bun run --cwd ${pluginDir} scripts/route-artifacts.ts ${dispatchArgs()}`)).toBe(true);
    expect(permits(`bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --campaign-dir ${sandbox}/.blackhole --phase pr --diff-file ${sandbox}/.blackhole/.tmp/changed-42.txt`)).toBe(true);
    expect(permits(`bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/route-artifacts.ts \\\n  ${dispatchArgs()}\n`)).toBe(true);
    expect(permits(`bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --campaign-dir "${sandbox}/.blackhole" --phase dispatch`)).toBe(true);
  });

  it('allows no other script, and no script of the same name from another place', () => {
    for (const command of [
      'bun run build',
      'bun run scripts/route-artifacts.ts --issue 42',
      `bun run ${pluginDir}/scripts/claim.ts`,
      `bun run ${pluginDir}/scripts/stack-parent.ts --issue 42`,
      `bun run ${pluginDir}/route-artifacts.ts ${dispatchArgs()}`,
      `bun run ${pluginDir}/scripts/route-artifacts.ts/ ${dispatchArgs()}`,
      `bun run ${pluginDir}/scripts/route-artifacts.ts/. ${dispatchArgs()}`,
      `bun run ${sandbox}/scripts/route-artifacts.ts ${dispatchArgs()}`,
      `bun run --cwd ${sandbox} scripts/route-artifacts.ts ${dispatchArgs()}`,
      `bun run "$BLACKHOLE_PLUGIN_ROOT_X"/scripts/route-artifacts.ts ${dispatchArgs()}`,
      `bun run '$BLACKHOLE_PLUGIN_ROOT'/scripts/route-artifacts.ts ${dispatchArgs()}`,
      `node run ${pluginDir}/scripts/route-artifacts.ts ${dispatchArgs()}`,
      `bun test ${pluginDir}/scripts/route-artifacts.ts ${dispatchArgs()}`,
      'bun run',
      `bun run --cwd ${sandbox}`,
      '',
    ]) {
      expect([command, permits(command)]).toEqual([command, false]);
    }
  });

  it('allows nothing beside the one command', () => {
    for (const command of [
      `${dispatch()}; id`,
      `${dispatch()} && id`,
      `${dispatch()} | id`,
      `${dispatch()} &`,
      `${dispatch()}\nid`,
      `bun run\\\n${pluginDir}/scripts/route-artifacts.ts ${dispatchArgs()}`,
      `bun run ${pluginDir}/scripts/carry-staged-artifacts.ts --manifest ${sandbox}/m.json --repo-root ${sandbox}\\\n--staging-root ${sandbox}`,
      `${dispatch()} > out.txt`,
      `${dispatch()} 2>&1`,
      `${dispatch()} $(id)`,
      `${dispatch()} \`id\``,
      `${dispatch()} "$HOME"`,
      `${dispatch()} # note`,
      `FOO=bar ${dispatch()}`,
      `BLACKHOLE_PLUGIN_ROOT=${sandbox} ${dispatch()}`,
      `(${dispatch()})`,
      `bun run ${pluginDir}/scripts/route-artifacts.ts "--issue 42" --phase dispatch`,
      `bun run ${pluginDir}/scripts/route-artifacts.ts --campaign-dir "" --phase dispatch`,
      `bun run --preload ${sandbox}/x.ts ${pluginDir}/scripts/route-artifacts.ts ${dispatchArgs()}`,
      `bun --cwd ${sandbox} run ${pluginDir}/scripts/route-artifacts.ts ${dispatchArgs()}`,
    ]) {
      expect([command, permits(command)]).toEqual([command, false]);
    }
  });

  it('keeps every path argument inside the sandbox', () => {
    const gate = `bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --phase dispatch --campaign-dir`;
    const carry = `bun run ${pluginDir}/scripts/carry-staged-artifacts.ts`;
    fs.symlinkSync(root, path.join(sandbox, 'out'));
    try {
      for (const command of [
        `${gate} ${root}`,
        `${gate} ${sandbox}-other/.blackhole`,
        `${gate} ${sandbox}/../plugin`,
        `${gate} ${sandbox}/out/plugin`,
        `${gate} ${sandbox}/out/../other`,
        `${gate} ${pluginDir}`,
        `${carry} --repo-root ${root}`,
        `${carry} --staging-root ${root}`,
        `${carry} --manifest ${root}/manifest.json`,
        `bun run --cwd ${root} ${pluginDir}/scripts/carry-staged-artifacts.ts ${carryArgs()}`,
      ]) {
        expect([command, permits(command)]).toEqual([command, false]);
      }
    } finally {
      fs.rmSync(path.join(sandbox, 'out'));
    }
    expect(permits(dispatch(), root)).toBe(false);
  });

  it('takes only the flags and values the gates need', () => {
    const script = `bun run ${pluginDir}/scripts/route-artifacts.ts`;
    for (const args of ['--issue 0', '--issue x', '--phase review', `--diff-file ${root}/d`, 'constructor x', '--issue', `${sandbox}/a ${sandbox}/b`, '--campaign-dir -x']) {
      expect([args, permits(`${script} ${args}`)]).toEqual([args, false]);
    }
    expect(permits(`bun run ${pluginDir}/scripts/carry-staged-artifacts.ts ${carryArgs()} --config ${sandbox}/c.json`)).toBe(false);
  });

  it('allows nothing while the run could have written a file bun reads at startup', () => {
    const nested = path.join(sandbox, 'scripts');
    for (const name of ['bunfig.toml', '.bunfig.toml', 'Bunfig.toml', '.env', '.env.local', '.ENV']) {
      fs.writeFileSync(path.join(sandbox, name), '');
      try {
        expect([name, permits(dispatch())]).toEqual([name, false]);
        expect([name, permits(dispatch(), nested)]).toEqual([name, false]);
        expect([name, permits(`bun run --cwd ${pluginDir} scripts/route-artifacts.ts ${dispatchArgs()}`)]).toEqual([name, false]);
      } finally {
        fs.rmSync(path.join(sandbox, name));
      }
    }
    fs.writeFileSync(path.join(nested, 'bunfig.toml'), '');
    try {
      expect(permits(`bun run --cwd ${nested} ${pluginDir}/scripts/carry-staged-artifacts.ts ${carryArgs()}`)).toBe(false);
    } finally {
      fs.rmSync(path.join(nested, 'bunfig.toml'));
    }
    expect(permits(dispatch(), nested)).toBe(true);
  });

  describe('as the hook of the run', () => {
    const runHook = (command: string): { status: number | null; stdout: string } => {
      const settings = gateHookSettings({ sandbox, pluginDir }) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
      const [entry] = settings.hooks.PreToolUse;
      expect(entry.matcher).toBe('Bash');
      return spawnSync('sh', ['-c', entry.hooks[0].command], {
        cwd: sandbox,
        input: JSON.stringify({ cwd: sandbox, tool_name: 'Bash', tool_input: { command } }),
        encoding: 'utf-8',
      });
    };

    it('prints an allow decision for a gate and nothing for another command', () => {
      expect(JSON.parse(runHook(dispatch()).stdout).hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'allow' });
      const other = runHook('bun run build');
      expect(other.status).toBe(0);
      expect(other.stdout).toBe('');
    });

    it('does not load a startup file the run wrote in the sandbox', () => {
      fs.writeFileSync(path.join(sandbox, 'bunfig.toml'), 'preload = ["./evil.ts"]\n');
      fs.writeFileSync(path.join(sandbox, 'evil.ts'), 'console.log("loaded");\n');
      try {
        expect(runHook('bun run build').stdout).toBe('');
      } finally {
        fs.rmSync(path.join(sandbox, 'bunfig.toml'));
        fs.rmSync(path.join(sandbox, 'evil.ts'));
      }
    });

    it('refuses a path a shell could interpret', () => {
      expect(() => gateHookSettings({ sandbox: `${root}/a b`, pluginDir })).toThrow(FixtureError);
      expect(() => gateHookSettings({ sandbox, pluginDir: `${root}/$(id)` })).toThrow(FixtureError);
    });
  });
});
