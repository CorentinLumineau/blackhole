import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EXPECTED_BC_AGENTS } from './doctor';
import { IS_WINDOWS, supportsSymlinks } from './lib/test-fixtures.ts';
import {
  checkAgentsSkillsDirRow,
  checkBrokenSymlinksRow,
  checkClaudeRow,
  checkCodexRow,
  checkCursorRow,
  checkGeminiRow,
  checkSkillsShGlobalRow,
  checkUnharnessedRow,
  CLAUDE_PLUGIN_KEY,
  exitCodeFromInstallChecks,
  parseInstallVerifyArgs,
  runInstallChecks,
  type InstallCheck,
} from './install-verify';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const INSTALL_VERIFY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-verify.ts');

function runCli(args: string[], homeDir: string) {
  return Bun.spawnSync(['bun', 'run', INSTALL_VERIFY_SCRIPT, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

function writeClaudeRegistry(homeDir: string, payload: unknown): void {
  const pluginsDir = path.join(homeDir, '.claude', 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, 'installed_plugins.json'), JSON.stringify(payload));
}

describe('checkCursorRow', () => {
  test('NOT_INSTALLED when no local plugin or workspace install exists', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-'));
    const check = checkCursorRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
    expect(check.platform).toBe('Cursor');
  });

  test('PASS when ~/.cursor/plugins/local/blackhole has all expected agents', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-'));
    const agentsDir = path.join(home, '.cursor', 'plugins', 'local', 'blackhole', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const name of EXPECTED_BC_AGENTS) {
      fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
    }

    const check = checkCursorRow(home);
    expect(check.status).toBe('PASS');
    expect(check.platform).toBe('Cursor');
  });

  test(`PARTIAL when ~/.cursor/plugins/local/blackhole has 1-${EXPECTED_BC_AGENTS.length - 1} of ${EXPECTED_BC_AGENTS.length} agents`, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-'));
    const agentsDir = path.join(home, '.cursor', 'plugins', 'local', 'blackhole', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const name of EXPECTED_BC_AGENTS.slice(0, 3)) {
      fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
    }

    const check = checkCursorRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test('PARTIAL when ~/.cursor/plugins/local/blackhole exists without agents/', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-'));
    fs.mkdirSync(path.join(home, '.cursor', 'plugins', 'local', 'blackhole'), { recursive: true });

    const check = checkCursorRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test.skipIf(!supportsSymlinks())('FAIL when ~/.cursor/plugins/local/blackhole is a broken symlink', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-'));
    const localDir = path.join(home, '.cursor', 'plugins', 'local');
    fs.mkdirSync(localDir, { recursive: true });
    fs.symlinkSync(path.join(home, 'missing-target'), path.join(localDir, 'blackhole'));

    const check = checkCursorRow(home);
    expect(check.status).toBe('FAIL');
  });

  test('PASS when explicit workspace has all expected .cursor/agents files', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-home-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-ws-'));
    const agentsDir = path.join(workspace, '.cursor', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const name of EXPECTED_BC_AGENTS) {
      fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
    }

    const check = checkCursorRow(home, workspace);
    expect(check.status).toBe('PASS');
  });

  test('PARTIAL when explicit workspace .cursor/agents has incomplete agents', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-home-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cursor-ws-'));
    const agentsDir = path.join(workspace, '.cursor', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(agentsDir, EXPECTED_BC_AGENTS[0]), '# agent\n');

    const check = checkCursorRow(home, workspace);
    expect(check.status).toBe('PARTIAL');
  });
});

describe('checkClaudeRow', () => {
  test('NOT_INSTALLED when installed_plugins.json does not exist', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    const check = checkClaudeRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
  });

  test('NOT_INSTALLED when blackhole@blackhole-marketplace is absent from installed_plugins.json', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    writeClaudeRegistry(home, { plugins: { 'other@marketplace': [{ scope: 'user', installPath: home }] } });

    const check = checkClaudeRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
  });

  test('PASS when blackhole@blackhole-marketplace entry points to an existing install directory', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    const installDir = path.join(home, '.claude', 'plugins', 'cache', 'blackhole-marketplace', 'blackhole', '1.0.0');
    fs.mkdirSync(installDir, { recursive: true });
    writeClaudeRegistry(home, {
      plugins: { [CLAUDE_PLUGIN_KEY]: [{ scope: 'user', version: '1.0.0', installPath: installDir }] },
    });

    const check = checkClaudeRow(home);
    expect(check.status).toBe('PASS');
  });

  test('FAIL when registered installPath does not exist on disk', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    const missingDir = path.join(home, '.claude', 'plugins', 'cache', 'blackhole-marketplace', 'blackhole', '1.0.0');
    writeClaudeRegistry(home, {
      plugins: { [CLAUDE_PLUGIN_KEY]: [{ scope: 'user', version: '1.0.0', installPath: missingDir }] },
    });

    const check = checkClaudeRow(home);
    expect(check.status).toBe('FAIL');
    expect(check.detail).toContain('missing');
  });

  test('PARTIAL when registered entry lacks installPath', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    writeClaudeRegistry(home, {
      plugins: { [CLAUDE_PLUGIN_KEY]: [{ scope: 'user', version: '1.0.0' }] },
    });

    const check = checkClaudeRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test('PARTIAL when one installPath exists and another is missing', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    const existingDir = path.join(home, 'valid-install');
    fs.mkdirSync(existingDir, { recursive: true });
    writeClaudeRegistry(home, {
      plugins: {
        [CLAUDE_PLUGIN_KEY]: [
          { scope: 'user', installPath: existingDir },
          { scope: 'project', installPath: path.join(home, 'missing-install') },
        ],
      },
    });

    const check = checkClaudeRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test('FAIL when installed_plugins.json is malformed JSON', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-claude-'));
    const pluginsDir = path.join(home, '.claude', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'installed_plugins.json'), '{not json');

    const check = checkClaudeRow(home);
    expect(check.status).toBe('FAIL');
  });
});

describe('checkGeminiRow', () => {
  test.skipIf(!supportsSymlinks())('PASS when current-name symlink is valid', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-gemini-'));
    const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    const target = path.join(home, 'target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(pluginsDir, 'blackhole'));

    const check = checkGeminiRow(home);
    expect(check.status).toBe('PASS');
  });

  test.skipIf(!supportsSymlinks())('PARTIAL when only bc-campaign-generation legacy-name symlink is valid', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-gemini-'));
    const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    const target = path.join(home, 'target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(pluginsDir, 'bc-campaign'));

    const check = checkGeminiRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test.skipIf(!supportsSymlinks())('PARTIAL when only backlog-campaign-generation legacy-name symlink is valid', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-gemini-'));
    const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    const target = path.join(home, 'target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(pluginsDir, 'backlog-campaign'));

    const check = checkGeminiRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test.skipIf(!supportsSymlinks())('FAIL when a broken symlink is present', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-gemini-'));
    const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.symlinkSync(path.join(home, 'missing-target'), path.join(pluginsDir, 'blackhole'));

    const check = checkGeminiRow(home);
    expect(check.status).toBe('FAIL');
  });

  test('NOT_INSTALLED when neither present', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-gemini-'));
    const check = checkGeminiRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
  });
});

describe('checkCodexRow', () => {
  test('NOT_INSTALLED when no ~/.codex blackhole plugin or skill exists', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-codex-'));
    const check = checkCodexRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
  });

  test('PASS when ~/.codex/plugins/blackhole has manifest and skill', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-codex-'));
    const pluginDir = path.join(home, '.codex', 'plugins', 'blackhole');
    fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, '.codex-plugin', 'plugin.json'), '{}');
    fs.mkdirSync(path.join(pluginDir, 'codex-skills', 'blackhole'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'codex-skills', 'blackhole', 'SKILL.md'), '# skill\n');

    const check = checkCodexRow(home);
    expect(check.status).toBe('PASS');
  });

  test('PASS when ~/.codex/plugins/cache/blackhole-codex/blackhole has manifest and skill', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-codex-'));
    const cacheDir = path.join(home, '.codex', 'plugins', 'cache', 'blackhole-codex', 'blackhole');
    fs.mkdirSync(path.join(cacheDir, '.codex-plugin'), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, '.codex-plugin', 'plugin.json'), '{}');
    fs.mkdirSync(path.join(cacheDir, 'codex-skills', 'blackhole'), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'codex-skills', 'blackhole', 'SKILL.md'), '# skill\n');

    const check = checkCodexRow(home);
    expect(check.status).toBe('PASS');
  });

  test('PASS when ~/.codex/skills/blackhole/SKILL.md exists', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-codex-'));
    const skillDir = path.join(home, '.codex', 'skills', 'blackhole');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# skill\n');

    const check = checkCodexRow(home);
    expect(check.status).toBe('PASS');
  });

  test('PARTIAL when ~/.codex/plugins/blackhole is missing skill file', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-codex-'));
    const pluginDir = path.join(home, '.codex', 'plugins', 'blackhole');
    fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, '.codex-plugin', 'plugin.json'), '{}');

    const check = checkCodexRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test.skipIf(!supportsSymlinks())('FAIL when ~/.codex/plugins/blackhole is a broken symlink', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-codex-'));
    const pluginsDir = path.join(home, '.codex', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.symlinkSync(path.join(home, 'missing-target'), path.join(pluginsDir, 'blackhole'));

    const check = checkCodexRow(home);
    expect(check.status).toBe('FAIL');
  });
});

describe('checkSkillsShGlobalRow', () => {
  test('PASS when current-name dir present', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-skillssh-'));
    fs.mkdirSync(path.join(home, '.agents', 'skills', 'blackhole'), { recursive: true });

    const check = checkSkillsShGlobalRow(home);
    expect(check.status).toBe('PASS');
  });

  test('PARTIAL when only bc-campaign-generation legacy-name dir present', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-skillssh-'));
    fs.mkdirSync(path.join(home, '.agents', 'skills', 'bc-campaign'), { recursive: true });

    const check = checkSkillsShGlobalRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test('PARTIAL when only backlog-campaign-generation legacy-name dir present', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-skillssh-'));
    fs.mkdirSync(path.join(home, '.agents', 'skills', 'backlog-campaign'), { recursive: true });

    const check = checkSkillsShGlobalRow(home);
    expect(check.status).toBe('PARTIAL');
  });

  test('NOT_INSTALLED when neither present', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-skillssh-'));
    const check = checkSkillsShGlobalRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
  });
});

describe('checkAgentsSkillsDirRow', () => {
  test('NOT_INSTALLED when dir does not exist', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-dir-'));
    const check = checkAgentsSkillsDirRow(home);
    expect(check.status).toBe('NOT_INSTALLED');
  });

  test('PASS when dir exists and is empty', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-dir-'));
    fs.mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });

    const check = checkAgentsSkillsDirRow(home);
    expect(check.status).toBe('PASS');
  });

  test('PASS when dir exists and is populated', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-dir-'));
    const dir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'some-skill'));

    const check = checkAgentsSkillsDirRow(home);
    expect(check.status).toBe('PASS');
  });

  test.skipIf(IS_WINDOWS || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'FAIL when dir exists but a permission error occurs on read',
    () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-dir-'));
      const dir = path.join(home, '.agents', 'skills');
      fs.mkdirSync(dir, { recursive: true });
      fs.chmodSync(dir, 0o000);

      try {
        const check = checkAgentsSkillsDirRow(home);
        expect(check.status).toBe('FAIL');
      } finally {
        fs.chmodSync(dir, 0o755);
      }
    },
  );
});

describe('checkUnharnessedRow', () => {
  const mkHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-uh-'));

  test('NOT_INSTALLED when no skill folder holds blackhole', () => {
    expect(checkUnharnessedRow(mkHome())).toEqual({ platform: 'Unharnessed', status: 'NOT_INSTALLED', detail: 'not installed' });
  });

  test.skipIf(!supportsSymlinks())('PASS when ~/.agents/skills/blackhole links a full plugin root', () => {
    const home = mkHome();
    fs.mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
    fs.symlinkSync(REPO_ROOT, path.join(home, '.agents', 'skills', 'blackhole'));
    expect(checkUnharnessedRow(home).status).toBe('PASS');
  });

  test('PARTIAL when ~/.unharnessed/skills/blackhole is a skill-only copy', () => {
    const home = mkHome();
    const dir = path.join(home, '.unharnessed', 'skills', 'blackhole');
    fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: blackhole\n---\n');
    const check = checkUnharnessedRow(home);
    expect(check.status).toBe('PARTIAL');
    expect(check.detail).toContain('scripts/unharnessed-worker.ts');
    expect(check.detail).toContain(`agents/ (0/${EXPECTED_BC_AGENTS.length})`);
  });
});

describe('checkBrokenSymlinksRow', () => {
  test.skipIf(!supportsSymlinks())('PASS when zero broken symlinks across all tracked paths', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-broken-'));
    const scanDir = path.join(base, 'plugins');
    fs.mkdirSync(scanDir, { recursive: true });
    const target = path.join(base, 'target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(scanDir, 'bc-campaign'));

    const check = checkBrokenSymlinksRow([scanDir]);
    expect(check.status).toBe('PASS');
  });

  test.skipIf(!supportsSymlinks())('PARTIAL when a broken symlink is an unrelated adjacent entry', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-broken-'));
    const scanDir = path.join(base, 'plugins');
    fs.mkdirSync(scanDir, { recursive: true });
    fs.symlinkSync(path.join(base, 'missing'), path.join(scanDir, 'some-other-plugin'));

    const check = checkBrokenSymlinksRow([scanDir]);
    expect(check.status).toBe('PARTIAL');
  });

  test.skipIf(!supportsSymlinks())('FAIL when a broken symlink is among bc-campaign own tracked paths', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-broken-'));
    const scanDir = path.join(base, 'plugins');
    fs.mkdirSync(scanDir, { recursive: true });
    fs.symlinkSync(path.join(base, 'missing'), path.join(scanDir, 'bc-campaign'));

    const check = checkBrokenSymlinksRow([scanDir]);
    expect(check.status).toBe('FAIL');
  });

  test('NOT_INSTALLED when scan directories do not exist', () => {
    const check = checkBrokenSymlinksRow(['/nonexistent/plugins', '/nonexistent/skills']);
    expect(check.status).toBe('NOT_INSTALLED');
  });
});

describe('parseInstallVerifyArgs', () => {
  test('parses repeatable --require, --allow-partial, and --allow-uninstalled', () => {
    const parsed = parseInstallVerifyArgs([
      '--require',
      'claude',
      '--require',
      'unharnessed',
      '--allow-partial',
      '--allow-uninstalled',
    ]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options).toEqual({
      require: ['claude', 'unharnessed'],
      allowPartial: true,
      allowUninstalled: true,
      workspaceDir: undefined,
    });
  });

  test('treats --ci as alias for --allow-uninstalled', () => {
    const parsed = parseInstallVerifyArgs(['--ci']);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options.allowUninstalled).toBe(true);
  });

  test('rejects unknown flags and unknown --require platforms', () => {
    expect(parseInstallVerifyArgs(['--bogus']).error).toContain('--bogus');
    expect(parseInstallVerifyArgs(['--require', 'unknown-harness']).error).toContain('unknown-harness');
    expect(parseInstallVerifyArgs(['--require']).error).toContain('--require');
  });
});

describe('exitCodeFromInstallChecks', () => {
  test('exit 1 when any row is FAIL', () => {
    const checks: InstallCheck[] = [
      { platform: 'Cursor', status: 'PASS' },
      { platform: 'Gemini', status: 'FAIL' },
    ];
    expect(exitCodeFromInstallChecks(checks)).toBe(1);
    expect(exitCodeFromInstallChecks(checks, { allowUninstalled: true, allowPartial: true })).toBe(1);
  });

  test('exit 1 when any row is PARTIAL by default, 0 when --allow-partial is set', () => {
    const checks: InstallCheck[] = [
      { platform: 'Cursor', status: 'PASS' },
      { platform: 'Gemini', status: 'PARTIAL' },
    ];
    expect(exitCodeFromInstallChecks(checks)).toBe(1);
    expect(exitCodeFromInstallChecks(checks, { allowPartial: true })).toBe(0);
  });

  test('exit 1 when zero harnesses are installed, 0 when --allow-uninstalled is set', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-empty-'));
    const checks = runInstallChecks(home);
    expect(checks.every((c) => c.status === 'NOT_INSTALLED')).toBe(true);
    expect(exitCodeFromInstallChecks(checks)).toBe(1);
    expect(exitCodeFromInstallChecks(checks, { allowUninstalled: true })).toBe(0);
  });

  test('exit 1 when only non-harness health rows PASS and zero harnesses are installed', () => {
    const checks: InstallCheck[] = [
      { platform: 'Cursor', status: 'NOT_INSTALLED' },
      { platform: 'Claude', status: 'NOT_INSTALLED' },
      { platform: '~/.agents/skills/', status: 'PASS' },
      { platform: 'Broken symlinks', status: 'PASS' },
    ];
    expect(exitCodeFromInstallChecks(checks)).toBe(1);
    expect(exitCodeFromInstallChecks(checks, { allowUninstalled: true })).toBe(0);
  });

  test('enforces --require <platform> strictly', () => {
    const checks: InstallCheck[] = [
      { platform: 'Claude', status: 'PASS' },
      { platform: 'Unharnessed', status: 'NOT_INSTALLED' },
      { platform: 'Gemini', status: 'PARTIAL' },
    ];
    expect(exitCodeFromInstallChecks(checks, { require: ['claude'], allowPartial: true })).toBe(0);
    expect(exitCodeFromInstallChecks(checks, { require: ['claude', 'unharnessed'], allowPartial: true })).toBe(1);
    expect(exitCodeFromInstallChecks(checks, { require: ['gemini'], allowPartial: true })).toBe(1);
  });
});

describe('install:verify CLI', () => {
  test('clean host prints 0 PASS, NOT_INSTALLED rows, and exits 1', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cli-clean-'));
    const res = runCli([], home);
    const stdout = res.stdout.toString();
    expect(res.exitCode).toBe(1);
    expect(stdout).toContain('0 PASS');
    expect(stdout).toContain('NOT_INSTALLED');
  });

  test('clean host with --allow-uninstalled exits 0', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cli-ci-'));
    const res = runCli(['--allow-uninstalled'], home);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.toString()).toContain('0 PASS');
  });

  test('skill-only Unharnessed copy prints PARTIAL and exits 1', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cli-uh-'));
    const dir = path.join(home, '.unharnessed', 'skills', 'blackhole');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: blackhole\n---\n');

    const res = runCli([], home);
    expect(res.exitCode).toBe(1);
    expect(res.stdout.toString()).toContain('PARTIAL');
  });

  test('--require claude exits 0 only when installed_plugins.json has a valid entry whose directory exists', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-verify-cli-claude-'));
    expect(runCli(['--require', 'claude'], home).exitCode).toBe(1);

    const missingInstallDir = path.join(home, 'missing-plugin-dir');
    writeClaudeRegistry(home, {
      plugins: { [CLAUDE_PLUGIN_KEY]: [{ scope: 'user', version: '1.8.1', installPath: missingInstallDir }] },
    });
    expect(runCli(['--require', 'claude'], home).exitCode).toBe(1);

    fs.mkdirSync(missingInstallDir, { recursive: true });
    const res = runCli(['--require', 'claude'], home);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.toString()).toContain('Claude');
    expect(res.stdout.toString()).toContain('PASS');
  });
});
