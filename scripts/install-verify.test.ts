import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { EXPECTED_BC_AGENTS } from './doctor';
import { IS_WINDOWS, supportsSymlinks, withTempDir } from './lib/test-fixtures.ts';
import {
  checkAgentsSkillsDirRow,
  checkBrokenSymlinksRow,
  checkClaudeRow,
  checkCursorRow,
  checkGeminiRow,
  checkSkillsShGlobalRow,
  checkUnharnessedRow,
  exitCodeFromInstallChecks,
  runInstallChecks,
  type InstallCheck,
} from './install-verify';

describe('checkCursorRow', () => {
  test('PASS when all expected bc agents present', () => {
    withTempDir('install-verify-cursor-', (root) => {
      const agentsDir = path.join(root, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      for (const name of EXPECTED_BC_AGENTS) {
        fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
      }

      const check = checkCursorRow(root);
      expect(check.status).toBe('PASS');
      expect(check.platform).toBe('Cursor');
    });
  });

  test(`PARTIAL when 1-${EXPECTED_BC_AGENTS.length - 1} of ${EXPECTED_BC_AGENTS.length} agents present`, () => {
    withTempDir('install-verify-cursor-', (root) => {
      const agentsDir = path.join(root, '.cursor', 'agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      for (const name of EXPECTED_BC_AGENTS.slice(0, 3)) {
        fs.writeFileSync(path.join(agentsDir, name), '# agent\n');
      }

      const check = checkCursorRow(root);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test(`FAIL when agents directory missing (0/${EXPECTED_BC_AGENTS.length})`, () => {
    withTempDir('install-verify-cursor-', (root) => {
      const check = checkCursorRow(root);
      expect(check.status).toBe('FAIL');
    });
  });
});

describe('checkClaudeRow', () => {
  test('PASS when both marketplace.json and an agent .md file present', () => {
    withTempDir('install-verify-claude-', (root) => {
      fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), '{}');
      fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
      fs.writeFileSync(path.join(root, '.claude', 'agents', 'coordinator.md'), '# agent\n');

      const check = checkClaudeRow(root);
      expect(check.status).toBe('PASS');
      expect(check.detail).toMatch(/repo-local/);
    });
  });

  test('PARTIAL when only marketplace.json present', () => {
    withTempDir('install-verify-claude-', (root) => {
      fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), '{}');

      const check = checkClaudeRow(root);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test('PARTIAL when only an agent .md file present', () => {
    withTempDir('install-verify-claude-', (root) => {
      fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
      fs.writeFileSync(path.join(root, '.claude', 'agents', 'reviewer.md'), '# agent\n');

      const check = checkClaudeRow(root);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test('FAIL when neither artifact present', () => {
    withTempDir('install-verify-claude-', (root) => {
      const check = checkClaudeRow(root);
      expect(check.status).toBe('FAIL');
    });
  });
});

describe('checkGeminiRow', () => {
  test.skipIf(!supportsSymlinks())('PASS when current-name symlink is valid', () => {
    withTempDir('install-verify-gemini-', (home) => {
      const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      const target = path.join(home, 'target');
      fs.mkdirSync(target);
      fs.symlinkSync(target, path.join(pluginsDir, 'blackhole'));

      const check = checkGeminiRow(home);
      expect(check.status).toBe('PASS');
    });
  });

  test.skipIf(!supportsSymlinks())('PARTIAL when only bc-campaign-generation legacy-name symlink is valid', () => {
    withTempDir('install-verify-gemini-', (home) => {
      const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      const target = path.join(home, 'target');
      fs.mkdirSync(target);
      fs.symlinkSync(target, path.join(pluginsDir, 'bc-campaign'));

      const check = checkGeminiRow(home);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test.skipIf(!supportsSymlinks())('PARTIAL when only backlog-campaign-generation legacy-name symlink is valid', () => {
    withTempDir('install-verify-gemini-', (home) => {
      const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      const target = path.join(home, 'target');
      fs.mkdirSync(target);
      fs.symlinkSync(target, path.join(pluginsDir, 'backlog-campaign'));

      const check = checkGeminiRow(home);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test.skipIf(!supportsSymlinks())('FAIL when a broken symlink is present', () => {
    withTempDir('install-verify-gemini-', (home) => {
      const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.symlinkSync(path.join(home, 'missing-target'), path.join(pluginsDir, 'blackhole'));

      const check = checkGeminiRow(home);
      expect(check.status).toBe('FAIL');
    });
  });

  test('PASS (not installed) when neither present', () => {
    withTempDir('install-verify-gemini-', (home) => {
      const check = checkGeminiRow(home);
      expect(check.status).toBe('PASS');
    });
  });
});

describe('checkSkillsShGlobalRow', () => {
  test('PASS when current-name dir present', () => {
    withTempDir('install-verify-skillssh-', (home) => {
      fs.mkdirSync(path.join(home, '.agents', 'skills', 'blackhole'), { recursive: true });

      const check = checkSkillsShGlobalRow(home);
      expect(check.status).toBe('PASS');
    });
  });

  test('PARTIAL when only bc-campaign-generation legacy-name dir present', () => {
    withTempDir('install-verify-skillssh-', (home) => {
      fs.mkdirSync(path.join(home, '.agents', 'skills', 'bc-campaign'), { recursive: true });

      const check = checkSkillsShGlobalRow(home);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test('PARTIAL when only backlog-campaign-generation legacy-name dir present', () => {
    withTempDir('install-verify-skillssh-', (home) => {
      fs.mkdirSync(path.join(home, '.agents', 'skills', 'backlog-campaign'), { recursive: true });

      const check = checkSkillsShGlobalRow(home);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test('PASS when neither present', () => {
    withTempDir('install-verify-skillssh-', (home) => {
      const check = checkSkillsShGlobalRow(home);
      expect(check.status).toBe('PASS');
    });
  });
});

describe('checkAgentsSkillsDirRow', () => {
  test('PASS when dir does not exist', () => {
    withTempDir('install-verify-dir-', (home) => {
      const check = checkAgentsSkillsDirRow(home);
      expect(check.status).toBe('PASS');
    });
  });

  test('PASS when dir exists and is empty', () => {
    withTempDir('install-verify-dir-', (home) => {
      fs.mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });

      const check = checkAgentsSkillsDirRow(home);
      expect(check.status).toBe('PASS');
    });
  });

  test('PASS when dir exists and is populated', () => {
    withTempDir('install-verify-dir-', (home) => {
      const dir = path.join(home, '.agents', 'skills');
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(path.join(dir, 'some-skill'));

      const check = checkAgentsSkillsDirRow(home);
      expect(check.status).toBe('PASS');
    });
  });

  // POSIX-only: chmod 0o000 does not enforce unreadable directory permissions on Windows.
  test.skipIf(IS_WINDOWS || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'FAIL when dir exists but a permission error occurs on read',
    () => {
      withTempDir('install-verify-dir-', (home) => {
        const dir = path.join(home, '.agents', 'skills');
        fs.mkdirSync(dir, { recursive: true });
        fs.chmodSync(dir, 0o000);

        try {
          const check = checkAgentsSkillsDirRow(home);
          expect(check.status).toBe('FAIL');
        } finally {
          fs.chmodSync(dir, 0o755);
        }
      });
    },
  );
});

describe('checkUnharnessedRow', () => {
  const repoRoot = path.resolve(import.meta.dir, '..');

  test('PASS (not installed) when no skill folder holds blackhole', () => {
    withTempDir('install-verify-uh-', (home) => {
      expect(checkUnharnessedRow(home)).toEqual({ platform: 'Unharnessed', status: 'PASS', detail: 'not installed' });
    });
  });

  test.skipIf(!supportsSymlinks())('PASS when ~/.agents/skills/blackhole links a full plugin root', () => {
    withTempDir('install-verify-uh-', (home) => {
      fs.mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
      fs.symlinkSync(repoRoot, path.join(home, '.agents', 'skills', 'blackhole'));
      expect(checkUnharnessedRow(home).status).toBe('PASS');
    });
  });

  test('PARTIAL when ~/.unharnessed/skills/blackhole is a skill-only copy', () => {
    withTempDir('install-verify-uh-', (home) => {
      const dir = path.join(home, '.unharnessed', 'skills', 'blackhole');
      fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: blackhole\n---\n');
      const check = checkUnharnessedRow(home);
      expect(check.status).toBe('PARTIAL');
      expect(check.detail).toContain('scripts/unharnessed-worker.ts');
      expect(check.detail).toContain(`agents/ (0/${EXPECTED_BC_AGENTS.length})`);
    });
  });
});

describe('checkBrokenSymlinksRow', () => {
  test.skipIf(!supportsSymlinks())('PASS when zero broken symlinks across all tracked paths', () => {
    withTempDir('install-verify-broken-', (base) => {
      const scanDir = path.join(base, 'plugins');
      fs.mkdirSync(scanDir, { recursive: true });
      const target = path.join(base, 'target');
      fs.mkdirSync(target);
      fs.symlinkSync(target, path.join(scanDir, 'bc-campaign'));

      const check = checkBrokenSymlinksRow([scanDir]);
      expect(check.status).toBe('PASS');
    });
  });

  test.skipIf(!supportsSymlinks())('PARTIAL when a broken symlink is an unrelated adjacent entry', () => {
    withTempDir('install-verify-broken-', (base) => {
      const scanDir = path.join(base, 'plugins');
      fs.mkdirSync(scanDir, { recursive: true });
      fs.symlinkSync(path.join(base, 'missing'), path.join(scanDir, 'some-other-plugin'));

      const check = checkBrokenSymlinksRow([scanDir]);
      expect(check.status).toBe('PARTIAL');
    });
  });

  test.skipIf(!supportsSymlinks())('FAIL when a broken symlink is among bc-campaign own tracked paths', () => {
    withTempDir('install-verify-broken-', (base) => {
      const scanDir = path.join(base, 'plugins');
      fs.mkdirSync(scanDir, { recursive: true });
      fs.symlinkSync(path.join(base, 'missing'), path.join(scanDir, 'bc-campaign'));

      const check = checkBrokenSymlinksRow([scanDir]);
      expect(check.status).toBe('FAIL');
    });
  });

  test('PASS when scan directories do not exist', () => {
    const check = checkBrokenSymlinksRow(['/nonexistent/plugins', '/nonexistent/skills']);
    expect(check.status).toBe('PASS');
  });

  test('PARTIAL without throwing when a scan target is a regular file (ENOTDIR)', () => {
    withTempDir('install-verify-broken-', (base) => {
      const regularFile = path.join(base, 'not-a-dir');
      fs.writeFileSync(regularFile, 'plain file\n');

      const check = checkBrokenSymlinksRow([regularFile]);
      expect(check.platform).toBe('Broken symlinks');
      expect(check.status).toBe('PARTIAL');
      expect(check.detail).toContain(regularFile);
    });
  });

  test.skipIf(!supportsSymlinks())(
    'continues scanning subsequent directories after an ENOTDIR scan target',
    () => {
      withTempDir('install-verify-broken-', (base) => {
        const regularFile = path.join(base, 'not-a-dir');
        fs.writeFileSync(regularFile, 'plain file\n');
        const pluginsDir = path.join(base, 'plugins');
        fs.mkdirSync(pluginsDir, { recursive: true });
        fs.symlinkSync(path.join(base, 'missing'), path.join(pluginsDir, 'blackhole'));

        const check = checkBrokenSymlinksRow([regularFile, pluginsDir]);
        expect(check.status).toBe('FAIL');
        expect(check.detail).toContain(path.join(pluginsDir, 'blackhole'));
        expect(check.detail).toContain(regularFile);
      });
    },
  );

  // POSIX-only: chmod 0o000 does not enforce unreadable directory permissions on Windows.
  test.skipIf(IS_WINDOWS || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'PARTIAL without throwing when a scan directory is unreadable (EACCES)',
    () => {
      withTempDir('install-verify-broken-', (base) => {
        const unreadableDir = path.join(base, 'unreadable-skills');
        fs.mkdirSync(unreadableDir, { recursive: true });
        fs.chmodSync(unreadableDir, 0o000);

        try {
          const check = checkBrokenSymlinksRow([unreadableDir]);
          expect(check.platform).toBe('Broken symlinks');
          expect(check.status).toBe('PARTIAL');
          expect(check.detail).toContain(unreadableDir);
        } finally {
          fs.chmodSync(unreadableDir, 0o755);
        }
      });
    },
  );
});

describe('exitCodeFromInstallChecks', () => {
  test('exit 1 when any row is FAIL', () => {
    const checks: InstallCheck[] = [
      { platform: 'Cursor', status: 'PASS' },
      { platform: 'Gemini', status: 'FAIL' },
    ];
    expect(exitCodeFromInstallChecks(checks)).toBe(1);
  });

  test('exit 0 when all rows are PASS or PARTIAL', () => {
    const checks: InstallCheck[] = [
      { platform: 'Cursor', status: 'PASS' },
      { platform: 'Gemini', status: 'PARTIAL' },
    ];
    expect(exitCodeFromInstallChecks(checks)).toBe(0);
  });
});

describe('runInstallChecks', () => {
  test('reports one row per platform for an empty repo and home', () => {
    withTempDir('install-verify-all-', (dir) => {
      const checks = runInstallChecks(dir, dir);
      expect(checks).toHaveLength(7);
      expect(checks.map((c) => c.platform)).toContain('~/.agents/skills/');
      expect(checks.every((c) => ['PASS', 'PARTIAL', 'FAIL'].includes(c.status))).toBe(true);
      expect(exitCodeFromInstallChecks(checks)).toBe(checks.some((c) => c.status === 'FAIL') ? 1 : 0);
    });
  });

  test('completes and surfaces ~/.agents/skills/ FAIL when ~/.agents/skills is a regular file (ENOTDIR)', () => {
    withTempDir('install-verify-all-', (dir) => {
      const agentsRoot = path.join(dir, '.agents');
      fs.mkdirSync(agentsRoot, { recursive: true });
      const skillsPath = path.join(agentsRoot, 'skills');
      fs.writeFileSync(skillsPath, 'not a directory\n');

      const checks = runInstallChecks(dir, dir);
      expect(checks).toHaveLength(7);
      const skillsRow = checks.find((c) => c.platform === '~/.agents/skills/');
      const symlinksRow = checks.find((c) => c.platform === 'Broken symlinks');
      expect(skillsRow?.status).toBe('FAIL');
      expect(symlinksRow?.status).toBe('PARTIAL');
      expect(symlinksRow?.detail).toContain(skillsPath);
      expect(exitCodeFromInstallChecks(checks)).toBe(1);
    });
  });

  // POSIX-only: chmod 0o000 does not enforce unreadable directory permissions on Windows.
  test.skipIf(IS_WINDOWS || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'completes and surfaces ~/.agents/skills/ FAIL when ~/.agents/skills is unreadable (EACCES)',
    () => {
      withTempDir('install-verify-all-', (dir) => {
        const skillsDir = path.join(dir, '.agents', 'skills');
        fs.mkdirSync(skillsDir, { recursive: true });
        fs.chmodSync(skillsDir, 0o000);

        try {
          const checks = runInstallChecks(dir, dir);
          expect(checks).toHaveLength(7);
          const skillsRow = checks.find((c) => c.platform === '~/.agents/skills/');
          const symlinksRow = checks.find((c) => c.platform === 'Broken symlinks');
          expect(skillsRow?.status).toBe('FAIL');
          expect(symlinksRow?.status).toBe('PARTIAL');
          expect(symlinksRow?.detail).toContain(skillsDir);
          expect(exitCodeFromInstallChecks(checks)).toBe(1);
        } finally {
          fs.chmodSync(skillsDir, 0o755);
        }
      });
    },
  );
});

describe('install-verify CLI', () => {
  test('prints one row per platform plus a tally, and exits 1 only when a row FAILs', () => {
    withTempDir('install-verify-cli-home-', (home) => {
      const res = spawnSync(process.execPath, ['run', path.join(import.meta.dir, 'install-verify.ts')], {
        env: { ...process.env, HOME: home },
        encoding: 'utf-8',
        timeout: 60_000,
      });
      const tally = /\n(\d+) PASS, (\d+) PARTIAL, (\d+) FAIL/.exec(res.stdout);
      expect(tally).not.toBeNull();
      const rows = res.stdout.split('\n').filter((line) => /^  [✓⚠✗] /.test(line));
      expect(rows.length).toBe(Number(tally![1]) + Number(tally![2]) + Number(tally![3]));
      expect(rows.length).toBeGreaterThan(0);
      expect(res.status).toBe(Number(tally![3]) > 0 ? 1 : 0);
    });
  }, 60_000);
});
