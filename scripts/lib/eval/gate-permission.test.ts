import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PLUGIN_ROOT_SHELL_EXPR } from '../build/claude-plugin-runtime.ts';
import { CLI_TMP_DIRS, gateHookSettings, permitsBodyHash, permitsGate, permitsRemoteRead, permitsRun, type RunPermission } from './gate-permission.ts';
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
    expect(permits(`bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --campaign-dir ${sandbox}/.blackhole --phase pr --diff-file ${sandbox}/.blackhole/.tmp/changed-42.txt --base-ref origin/main`)).toBe(true);
    expect(permits(`bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/route-artifacts.ts \\\n  ${dispatchArgs()}\n`)).toBe(true);
    expect(permits(`bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --campaign-dir "${sandbox}/.blackhole" --phase dispatch`)).toBe(true);
  });

  it('reads the file list from the scratchpad of its own session, and takes no other path from there', () => {
    const [tmp] = CLI_TMP_DIRS;
    const mine = `claude-${process.getuid?.()}/${sandbox.replace(/[^A-Za-z0-9]/g, '-')}`;
    const pr = `bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --phase pr`;
    const list = (file: string): string => `${pr} --campaign-dir ${sandbox}/.blackhole --diff-file ${file}`;
    for (const dir of ['/tmp', '/private/tmp']) expect([dir, permits(list(`${dir}/${mine}/1f-2e/scratchpad/changed.txt`))]).toEqual([dir, true]);
    expect(permits(`bun run ${pluginDir}/scripts/lib/companion-file-sync.ts --repo-root ${sandbox} --diff-file ${tmp}/${mine}/1f-2e/scratchpad/d/list.txt`)).toBe(true);
    const refused = [
      list(`${tmp}/${mine}-x/1f-2e/scratchpad/changed.txt`),
      list(`${tmp}/${mine}/1f-2e/tasks/changed.txt`),
      list(`${tmp}/${mine}/1f-2e/scratchpad`),
      list(`${tmp}/claude-0x/${mine.split('/')[1]}/1f-2e/scratchpad/changed.txt`),
      list(`/var${tmp}/${mine}/1f-2e/scratchpad/changed.txt`),
      list(`${tmp}/${mine}/1f-2e/scratchpad/../../../other`),
      `${pr} --campaign-dir ${tmp}/${mine}/1f-2e/scratchpad/c`,
    ];
    for (const command of refused) expect([command, permits(command)]).toEqual([command, false]);
  });

  it('reads the file list from the temporary directory the run was given, in the scratchpad of its own session only', () => {
    const mine = `claude-${process.getuid?.()}/${sandbox.replace(/[^A-Za-z0-9]/g, '-')}`;
    const list = (file: string): string => `bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --phase pr --campaign-dir ${sandbox}/.blackhole --diff-file ${file}`;
    const own = list(`/run-tmp/${mine}/1f-2e/scratchpad/changed.txt`);
    const saved = process.env.CLAUDE_CODE_TMPDIR;
    try {
      delete process.env.CLAUDE_CODE_TMPDIR;
      expect(permits(own)).toBe(false);
      process.env.CLAUDE_CODE_TMPDIR = '/run-tmp';
      expect(permits(own)).toBe(true);
      expect(permits(list('/run-tmp/changed.txt'))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CODE_TMPDIR;
      else process.env.CLAUDE_CODE_TMPDIR = saved;
    }
  });

  it('follows no link out of the scratchpad', () => {
    const session = path.join(CLI_TMP_DIRS[0], `claude-${process.getuid?.()}`, sandbox.replace(/[^A-Za-z0-9]/g, '-'));
    const scratchpad = path.join(session, '1f-2e', 'scratchpad');
    const list = (file: string): boolean => permits(`bun run ${pluginDir}/scripts/lib/companion-file-sync.ts --repo-root ${sandbox} --diff-file ${scratchpad}/${file}`);
    try {
      fs.mkdirSync(scratchpad, { recursive: true });
      fs.writeFileSync(path.join(root, 'secret.txt'), '');
      fs.writeFileSync(path.join(scratchpad, 'list.txt'), '');
      fs.symlinkSync(path.join(root, 'secret.txt'), path.join(scratchpad, 'file-link'));
      fs.symlinkSync(root, path.join(scratchpad, 'dir-link'));
      expect(['list.txt', 'file-link', 'dir-link/secret.txt'].map(list)).toEqual([true, false, false]);
    } finally {
      fs.rmSync(session, { recursive: true, force: true });
    }
  });

  it('refuses a script whose directory is left out, or whose campaign is the sandbox itself', () => {
    for (const command of [
      `bun run --cwd ${pluginDir} scripts/claim.ts --check 42`,
      `bun run ${pluginDir}/scripts/claim.ts --check 42`,
      `bun run ${pluginDir}/scripts/claim.ts --check 42 --lane acct-a`,
      `bun run ${pluginDir}/scripts/claim.ts --check 42 --campaign-dir ${sandbox}`,
      `bun run ${pluginDir}/scripts/claim.ts --check 42 --campaign-dir .`,
      `bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --phase dispatch`,
      `bun run ${pluginDir}/scripts/route-artifacts.ts --issue 42 --phase dispatch --campaign-dir ${sandbox}`,
      `bun run ${pluginDir}/scripts/carry-staged-artifacts.ts --manifest ${sandbox}/.blackhole/staged/42/manifest.json --repo-root ${sandbox}`,
      `bun run ${pluginDir}/scripts/lib/companion-file-sync.ts --diff-file ${sandbox}/list.txt`,
    ]) {
      expect([command, permits(command)]).toEqual([command, false]);
    }
  });

  it('allows the claim check and the companion file step', () => {
    const claim = `bun run ${pluginDir}/scripts/claim.ts --check 42 --campaign-dir ${sandbox}/.blackhole`;
    const companion = `bun run --cwd ${sandbox} ${pluginDir}/scripts/lib/companion-file-sync.ts --repo-root`;
    expect(permits(claim)).toBe(true);
    expect(permits(`${claim} --lane acct-a`)).toBe(true);
    expect(permits(`${companion} ${sandbox} --diff-file ${sandbox}/.blackhole/.tmp/changed-42.txt`)).toBe(true);
    for (const command of [`${claim} --lane --claim`, `${claim} --user me`, `${companion} ${root}`, `${companion} ${sandbox} --diff-file ${root}/d`]) {
      expect([command, permits(command)]).toEqual([command, false]);
    }
  });

  it('reads an issue with the command the agents are given, from a campaign in the sandbox only', () => {
    const args = (): string => `--campaign-dir ${sandbox}/.blackhole --issue 42`;
    const script = `${PLUGIN_ROOT_SHELL_EXPR}/scripts/issue-text.ts`;
    for (const command of [
      `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" ${script} ${args()}`,
      `bun run ${script} ${args()}`,
      `bun run "$BLACKHOLE_PLUGIN_ROOT"/scripts/issue-text.ts ${args()}`,
      `bun run --cwd ${pluginDir} scripts/issue-text.ts ${args()}`,
      `bun run ${pluginDir}/scripts/issue-text.ts ${args()} --json`,
      `bun run ${pluginDir}/scripts/issue-text.ts --json ${args()}`,
      `bun run ${pluginDir}/scripts/issue-text.ts --issue 42 --json --campaign-dir ${sandbox}/.blackhole`,
    ]) {
      expect([command, permits(command)]).toEqual([command, true]);
    }
    const read = `bun run ${pluginDir}/scripts/issue-text.ts`;
    for (const command of [
      `${read} --issue 42`,
      `${read} --issue 42 --json`,
      `${read} --issue 42 --campaign-dir`,
      `${read} --issue 42 --campaign-dir ${sandbox}`,
      `${read} --issue 42 --campaign-dir ${root}/.blackhole`,
      `${read} --issue 42 --campaign-dir ${pluginDir}/.blackhole`,
      `${read} --issue 42 --campaign-dir --json`,
      `${read} --issue 0 --campaign-dir ${sandbox}/.blackhole`,
      `${read} --issue --json --campaign-dir ${sandbox}/.blackhole`,
      `${read} ${args()} --json true`,
      `${read} ${args()} --json=true`,
      `${read} ${args()} --json ${root}`,
      `${read} ${args()} --repo a/b`,
      `${read} ${args()} 43`,
      `${read} ${args()}; ${read} --campaign-dir ${sandbox}/.blackhole --issue 43`,
      `${read} ${args()} > issue.json`,
      `bun run ${sandbox}/scripts/issue-text.ts ${args()}`,
      `${dispatch()} --json`,
    ]) {
      expect([command, permits(command)]).toEqual([command, false]);
    }
  });

  describe('a read of the remote', () => {
    const reads = (command: string, cwd = sandbox): boolean => permitsRemoteRead(command, { sandbox, pluginDir, cwd });

    it('may name refs of origin', () => {
      for (const command of [
        'git fetch origin',
        'git fetch origin main',
        'git fetch -q --prune origin blackhole/issue-42',
        'git ls-remote origin',
        'git ls-remote origin refs/heads/blackhole/issue-42',
        'git ls-remote --heads origin "blackhole/issue-42"',
        'git ls-remote --exit-code --heads origin blackhole/issue-42',
      ]) {
        expect([command, reads(command)]).toEqual([command, true]);
      }
    });

    it('takes no option that starts a program, in full, abbreviated, quoted or after the refs', () => {
      for (const sub of ['fetch', 'ls-remote']) {
        for (const option of ['--upload-pack', '--upload-pac', '--upl', '--u', '--exec', '--exe', '--e', '-u', '"--upload-pack"', '--"upload-pack"', '-c', '--server-option', '-o']) {
          for (const command of [`git ${sub} ${option} ./x origin`, `git ${sub} ${option}=./x origin`, `git ${sub} origin ${option} ./x`, `git ${sub} origin main ${option}=./x`, `git ${option} ./x ${sub} origin`]) {
            expect([command, reads(command)]).toEqual([command, false]);
          }
        }
      }
    });

    it('takes no other remote, no write and nothing beside it', () => {
      for (const command of [
        'git fetch',
        'git ls-remote',
        'git ls-remote ./other',
        'git fetch ext::sh main',
        'git fetch https://example.invalid/x.git',
        'git fetch upstream origin',
        'git fetch origin main:main',
        'git fetch origin +main',
        'git fetch origin tag v1',
        'git fetch --multiple origin upstream',
        'git fetch --all',
        'git fetch origin ../x',
        'git pull origin main',
        'git push origin main',
        'git toString origin',
        'git fetch origin && id',
        'git fetch origin; id',
        'git ls-remote origin | sh',
        'git ls-remote origin $(id)',
        'git ls-remote origin\nid',
        'GIT_SSH_COMMAND=x git fetch origin',
        '',
      ]) {
        expect([command, reads(command)]).toEqual([command, false]);
      }
      expect(reads('git fetch origin', root)).toBe(false);
    });
  });

  it('allows no other script, and no script of the same name from another place', () => {
    for (const command of [
      'bun run build',
      'bun run scripts/route-artifacts.ts --issue 42',
      `bun run ${pluginDir}/scripts/claim.ts --claim 42 --campaign-dir ${sandbox}/.blackhole`,
      `bun run ${pluginDir}/scripts/claim.ts --release 42 --campaign-dir ${sandbox}/.blackhole`,
      `bun run ${pluginDir}/scripts/companion-file-sync.ts --repo-root ${sandbox}`,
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
    for (const args of ['--issue 0', '--issue x', '--phase review', `--diff-file ${root}/d`, 'constructor x', '--issue', `${sandbox}/a ${sandbox}/b`, '--campaign-dir -x', '--base-ref main:documentation', '--base-ref --output=x']) {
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

  describe('the body hash of an issue', () => {
    let issueText: string;
    let read: string;
    beforeAll(() => {
      issueText = `bun run ${pluginDir}/scripts/issue-text.ts`;
      read = `${issueText} --campaign-dir ${sandbox}/.blackhole --issue 99 --json`;
    });
    const script = (): string => `bun run ${pluginDir}/scripts/compute-body-hash.ts`;
    const hashes = (command: string, cwd = sandbox): boolean => permitsBodyHash(command, { sandbox, pluginDir, cwd });

    it('may be computed from what issue-text.ts prints, in each form of the plugin root', () => {
      const root_ = PLUGIN_ROOT_SHELL_EXPR.slice(1, -1);
      const args = `--campaign-dir ${sandbox}/.blackhole --issue 99 --json`;
      for (const command of [
        `${read} | ${script()}`,
        `${read} | bun run "${root_}/scripts/compute-body-hash.ts"`,
        `${read} | bun run "${root_}"/scripts/compute-body-hash.ts`,
        `${read} | bun run "$BLACKHOLE_PLUGIN_ROOT/scripts/compute-body-hash.ts"`,
        `${read} | BLACKHOLE_PLUGIN_ROOT=${pluginDir} ${script()}`,
        `${read} |\n  ${script()}\n`,
        `${read} \\\n  | ${script()}`,
        `bun run ${PLUGIN_ROOT_SHELL_EXPR}/scripts/issue-text.ts ${args} | bun run ${PLUGIN_ROOT_SHELL_EXPR}/scripts/compute-body-hash.ts`,
        `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" scripts/issue-text.ts ${args} | ${script()}`,
      ]) {
        expect([command, hashes(command)]).toEqual([command, true]);
      }
    });

    it('allows no other input, script, flag or variable, and nothing beside it', () => {
      for (const command of [
        script(),
        `echo '{"title":"a","body":"b"}' | ${script()}`,
        `printf x | ${script()}`,
        `cat issue.json | ${script()}`,
        `${script()} <<EOF\n{}\nEOF`,
        `${script()} < issue.json`,
        `gh issue view 99 --json title,body | ${script()}`,
        `${issueText} --campaign-dir ${sandbox}/.blackhole --issue 99 | ${script()}`,
        `${issueText} --campaign-dir ${root}/.blackhole --issue 99 --json | ${script()}`,
        `${issueText} --issue 99 --json | ${script()}`,
        `${issueText} --campaign-dir ${sandbox}/.blackhole --issue 099 --json | ${script()}`,
        `${issueText} --campaign-dir ${sandbox}/.blackhole --issue $(id) --json | ${script()}`,
        `${read} true | ${script()}`,
        `${read} --repo a/b | ${script()}`,
        `bun run ${sandbox}/scripts/issue-text.ts --campaign-dir ${sandbox}/.blackhole --issue 99 --json | ${script()}`,
        `${dispatch()} | ${script()}`,
        `gh api repos/a/b | ${script()}`,
        `id; ${read} | ${script()}`,
        `${read} | tee out | ${script()}`,
        `${read} | ${script()} | sh`,
        `${read} || ${script()}`,
        `${read} |& ${script()}`,
        `${read} | ${script()} > out`,
        `${read} | ${script()}; id`,
        `${read} | ${script()}\nid`,
        `${read} | ${script()} $(id)`,
        `${read} | ${script()} --verbose`,
        `${read} | bun run scripts/compute-body-hash.ts`,
        `${read} | bun run ${sandbox}/scripts/compute-body-hash.ts`,
        `${read} | bun run ${pluginDir}/scripts/route-artifacts.ts`,
        `${read} | bun run --cwd ${sandbox} ${pluginDir}/scripts/compute-body-hash.ts`,
        `${read} | bun --preload ./x.ts run ${pluginDir}/scripts/compute-body-hash.ts`,
        `${read} | BLACKHOLE_PLUGIN_ROOT=${sandbox} ${script()}`,
        `${read} | BUN_OPTIONS=x ${script()}`,
        `${read} | BLACKHOLE_PLUGIN_ROOT=${pluginDir} BUN_OPTIONS=x ${script()}`,
        `${read} | BLACKHOLE_PLUGIN_ROOT=${pluginDir} \n${script()}`,
        `${read} | bun run \\\\\n\n${pluginDir}/scripts/compute-body-hash.ts`,
        `${read} | bun \\\\\n\nrun ${pluginDir}/scripts/compute-body-hash.ts`,
        `${read} | bun run ${pluginDir}/\\\\\n\nscripts/compute-body-hash.ts`,
        `${read} \\\\\n\n| ${script()}`,
        `${read} |\r${script()}`,
        `${read} | \u00a0${script()}`,
        `${read}\t| ${script()}`,
        `${read}\n| ${script()}`,
      ]) {
        expect([command, hashes(command)]).toEqual([command, false]);
      }
      expect(hashes(`${read} | ${script()}`, root)).toBe(false);
    });

    it('may not while the run could have written a file bun reads at startup', () => {
      fs.writeFileSync(path.join(sandbox, 'bunfig.toml'), '');
      try {
        expect(hashes(`${read} | ${script()}`)).toBe(false);
      } finally {
        fs.rmSync(path.join(sandbox, 'bunfig.toml'));
      }
    });
  });

  describe('as the hook of the run', () => {
    const runHook = (command: string, permissions: RunPermission[] = ['campaign-gates']): { status: number | null; stdout: string } => {
      const settings = gateHookSettings({ sandbox, pluginDir }, permissions) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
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

    it('lets a campaign worker read its remote', () => {
      expect(JSON.parse(runHook('git ls-remote origin refs/heads/blackhole/issue-42').stdout).hookSpecificOutput.permissionDecision).toBe('allow');
      expect(runHook('git fetch origin', ['compute-body-hash.ts']).stdout).toBe('');
      expect(runHook('git fetch --upload-pack=./x origin').stdout).toBe('');
    });

    it('allows only what the fixture named', () => {
      const read = `bun run ${pluginDir}/scripts/issue-text.ts --campaign-dir ${sandbox}/.blackhole --issue 99`;
      const hash = `${read} --json | bun run ${pluginDir}/scripts/compute-body-hash.ts`;
      const allowed = (command: string, ...permissions: RunPermission[]): boolean => runHook(command, permissions).stdout !== '';
      expect([allowed(hash, 'compute-body-hash.ts'), allowed(dispatch(), 'compute-body-hash.ts')]).toEqual([true, false]);
      expect([allowed(hash, 'campaign-gates'), allowed(hash, 'campaign-gates', 'compute-body-hash.ts')]).toEqual([false, true]);
      expect([allowed(read, 'campaign-gates'), allowed(read, 'compute-body-hash.ts')]).toEqual([true, false]);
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
      expect(() => gateHookSettings({ sandbox: `${root}/a b`, pluginDir }, ['campaign-gates'])).toThrow(FixtureError);
      expect(() => gateHookSettings({ sandbox, pluginDir: `${root}/$(id)` }, ['campaign-gates'])).toThrow(FixtureError);
    });
  });
});

describe('permitsRun', () => {
  const sandboxDir = path.join(os.tmpdir(), 's');
  const scope = { sandbox: sandboxDir, pluginDir: path.join(os.tmpdir(), 'p'), cwd: sandboxDir };

  it('allows nothing for an empty or unknown permission, including an inherited property name', () => {
    for (const permissions of [[], ['everything'], ['toString']]) {
      expect(permitsRun('git status', scope, permissions)).toBe(false);
    }
  });
});
