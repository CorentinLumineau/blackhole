import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { IS_WINDOWS, withTempDir } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/consumer-promote-review.sh');
const FIXTURE_LEDGER = path.join(REPO_ROOT, 'fixtures/promote-review-artifact/multi-iteration-ledger.json');

const runWrapper = (
  cwd: string,
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
) => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLACKHOLE_PLUGIN_ROOT;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return spawnSync('bash', [SCRIPT_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf-8',
  });
};

/** Named after the temporary directory: a leak into the real checkout is removed without touching a staged issue there. */
const uniqueOutDir = (consumerDir: string): string => `.blackhole/staged/${path.basename(consumerDir)}`;

const writeStubPlugin = (pluginRoot: string): void => {
  const scriptsDir = path.join(pluginRoot, 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scriptsDir, 'promote-review-artifact.ts'),
    'console.log(JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }));\n',
    'utf-8',
  );
};

// POSIX-only: spawns bash to execute scripts/consumer-promote-review.sh.
describe.skipIf(IS_WINDOWS)('consumer-promote-review.sh', () => {
  test('rebases relative --ledger and --out-dir (--flag value) against caller PWD, not plugin root', () => {
    withTempDir('consumer-promote-rel-', (consumerDir) => {
      const relLedger = '.blackhole/findings-ledger.json';
      const relOutDir = uniqueOutDir(consumerDir);
      fs.mkdirSync(path.join(consumerDir, '.blackhole'), { recursive: true });
      fs.copyFileSync(FIXTURE_LEDGER, path.join(consumerDir, relLedger));

      const pluginLeakDir = path.join(REPO_ROOT, relOutDir);
      try {
        const result = runWrapper(
          consumerDir,
          [
            '--ledger',
            relLedger,
            '--issue',
            '445',
            '--title',
            'Durable plan and review artifact promotion',
            '--pr',
            '901',
            '--branch',
            'antigravity/issue-445',
            '--head',
            'deadbeefcafebabe',
            '--out-dir',
            relOutDir,
          ],
          { BLACKHOLE_PLUGIN_ROOT: REPO_ROOT },
        );

        expect(result.status).toBe(0);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'review-artifact.json'))).toBe(true);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'review.md'))).toBe(true);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'index-row.md'))).toBe(true);
        expect(fs.existsSync(pluginLeakDir)).toBe(false);
      } finally {
        if (fs.existsSync(pluginLeakDir)) fs.rmSync(pluginLeakDir, { recursive: true, force: true });
      }
    });
  });

  test('rebases relative --ledger=... and --out-dir=... (--flag=value) against caller PWD', () => {
    withTempDir('consumer-promote-eq-', (consumerDir) => {
      const relLedger = '.blackhole/findings-ledger.json';
      const relOutDir = uniqueOutDir(consumerDir);
      fs.mkdirSync(path.join(consumerDir, '.blackhole'), { recursive: true });
      fs.copyFileSync(FIXTURE_LEDGER, path.join(consumerDir, relLedger));

      const pluginLeakDir = path.join(REPO_ROOT, relOutDir);
      try {
        const result = runWrapper(
          consumerDir,
          [
            `--ledger=${relLedger}`,
            '--issue',
            '445',
            '--title',
            'Durable plan and review artifact promotion',
            '--pr',
            '901',
            '--branch',
            'antigravity/issue-445',
            '--head',
            'deadbeefcafebabe',
            `--out-dir=${relOutDir}`,
          ],
          { BLACKHOLE_PLUGIN_ROOT: REPO_ROOT },
        );

        expect(result.status).toBe(0);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'review-artifact.json'))).toBe(true);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'review.md'))).toBe(true);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'index-row.md'))).toBe(true);
        expect(fs.existsSync(pluginLeakDir)).toBe(false);
      } finally {
        if (fs.existsSync(pluginLeakDir)) fs.rmSync(pluginLeakDir, { recursive: true, force: true });
      }
    });
  });

  test('absolute --ledger with relative --out-dir writes into consumer dir and not vendor/blackhole', () => {
    withTempDir('consumer-promote-mixed-', (consumerDir) => {
      const absLedger = path.join(consumerDir, '.blackhole/findings-ledger.json');
      const relOutDir = uniqueOutDir(consumerDir);
      fs.mkdirSync(path.dirname(absLedger), { recursive: true });
      fs.copyFileSync(FIXTURE_LEDGER, absLedger);

      const pluginLeakDir = path.join(REPO_ROOT, relOutDir);
      try {
        const result = runWrapper(
          consumerDir,
          [
            '--ledger',
            absLedger,
            '--issue',
            '445',
            '--title',
            'Durable plan and review artifact promotion',
            '--pr',
            '901',
            '--branch',
            'antigravity/issue-445',
            '--head',
            'deadbeefcafebabe',
            '--out-dir',
            relOutDir,
          ],
          { BLACKHOLE_PLUGIN_ROOT: REPO_ROOT },
        );

        expect(result.status).toBe(0);
        expect(fs.existsSync(path.join(consumerDir, relOutDir, 'review.md'))).toBe(true);
        expect(fs.existsSync(pluginLeakDir)).toBe(false);
      } finally {
        if (fs.existsSync(pluginLeakDir)) fs.rmSync(pluginLeakDir, { recursive: true, force: true });
      }
    });
  });

  test('leaves absolute --ledger and --out-dir paths untouched in both forms', () => {
    withTempDir('consumer-promote-abs-', (rootDir) => {
      const consumerDir = path.join(rootDir, 'consumer');
      const externalDir = path.join(rootDir, 'external');
      const absLedger = path.join(externalDir, 'findings-ledger.json');
      const absOut1 = path.join(externalDir, 'out-space');
      const absOut2 = path.join(externalDir, 'out-eq');
      fs.mkdirSync(consumerDir, { recursive: true });
      fs.mkdirSync(externalDir, { recursive: true });
      fs.copyFileSync(FIXTURE_LEDGER, absLedger);

      const res1 = runWrapper(
        consumerDir,
        [
          '--ledger',
          absLedger,
          '--issue',
          '445',
          '--title',
          'Durable plan and review artifact promotion',
          '--pr',
          '901',
          '--branch',
          'antigravity/issue-445',
          '--head',
          'deadbeefcafebabe',
          '--out-dir',
          absOut1,
        ],
        { BLACKHOLE_PLUGIN_ROOT: REPO_ROOT },
      );
      expect(res1.status).toBe(0);
      expect(fs.existsSync(path.join(absOut1, 'review.md'))).toBe(true);

      const res2 = runWrapper(
        consumerDir,
        [
          `--ledger=${absLedger}`,
          '--issue',
          '445',
          '--title',
          'Durable plan and review artifact promotion',
          '--pr',
          '901',
          '--branch',
          'antigravity/issue-445',
          '--head',
          'deadbeefcafebabe',
          `--out-dir=${absOut2}`,
        ],
        { BLACKHOLE_PLUGIN_ROOT: REPO_ROOT },
      );
      expect(res2.status).toBe(0);
      expect(fs.existsSync(path.join(absOut2, 'review.md'))).toBe(true);
    });
  });

  test('preserves spaces in caller PWD and relative paths', () => {
    withTempDir('consumer-promote-spaces-', (rootDir) => {
      const consumerDir = path.join(rootDir, 'my consumer repo');
      const relLedger = 'my state/findings ledger.json';
      const relOutDir = 'my output/staged 445';
      fs.mkdirSync(path.join(consumerDir, 'my state'), { recursive: true });
      fs.copyFileSync(FIXTURE_LEDGER, path.join(consumerDir, relLedger));

      const result = runWrapper(
        consumerDir,
        [
          '--ledger',
          relLedger,
          '--issue',
          '445',
          '--title',
          'Durable plan and review artifact promotion',
          '--pr',
          '901',
          '--branch',
          'antigravity/issue-445',
          '--head',
          'deadbeefcafebabe',
          '--out-dir',
          relOutDir,
        ],
        { BLACKHOLE_PLUGIN_ROOT: REPO_ROOT },
      );

      expect(result.status).toBe(0);
      expect(fs.existsSync(path.join(consumerDir, relOutDir, 'review.md'))).toBe(true);
    });
  });

  test('resolves vendor/blackhole, stops rewriting after --, and handles empty/missing flag values safely', () => {
    withTempDir('consumer-promote-edge-', (consumerDir) => {
      const realConsumer = fs.realpathSync(consumerDir);
      const pluginRoot = path.join(realConsumer, 'vendor/blackhole');
      writeStubPlugin(pluginRoot);

      // 1. vendor/blackhole auto-discovery + stops rewriting after --
      const afterDashDash = runWrapper(realConsumer, [
        '--ledger',
        '.blackhole/findings-ledger.json',
        '--',
        '--out-dir',
        'untouched/relative',
        '--ledger=also/untouched',
      ]);
      expect(afterDashDash.status).toBe(0);
      const parsed1 = JSON.parse(afterDashDash.stdout) as { cwd: string; argv: string[] };
      expect(fs.realpathSync(parsed1.cwd)).toBe(pluginRoot);
      expect(parsed1.argv).toEqual([
        '--ledger',
        `${realConsumer}/.blackhole/findings-ledger.json`,
        '--',
        '--out-dir',
        'untouched/relative',
        '--ledger=also/untouched',
      ]);

      // 2. Missing value at end of argv and before another flag do not crash under set -u
      const missingValues = runWrapper(realConsumer, ['--ledger', '--issue', '42', '--out-dir']);
      expect(missingValues.status).toBe(0);
      const parsed2 = JSON.parse(missingValues.stdout) as { argv: string[] };
      expect(parsed2.argv).toEqual(['--ledger', '--issue', '42', '--out-dir']);

      // 3. Empty --ledger= and --out-dir= stay empty rather than becoming "$CALLER_PWD/"
      const emptyValues = runWrapper(realConsumer, ['--ledger=', '--out-dir=']);
      expect(emptyValues.status).toBe(0);
      const parsed3 = JSON.parse(emptyValues.stdout) as { argv: string[] };
      expect(parsed3.argv).toEqual(['--ledger', '', '--out-dir', '']);

      // 4. Drive-letter and UNC paths (Git Bash) are absolute; a lone letter before a colon is not
      const drive = runWrapper(realConsumer, ['--ledger', 'C:/x/l.json', '--out-dir=D:\\out', '--out-dir', '\\\\srv\\share', '--ledger', 'a:b']);
      expect(drive.status).toBe(0);
      const parsedDrive = JSON.parse(drive.stdout) as { argv: string[] };
      expect(parsedDrive.argv).toEqual(['--ledger', 'C:/x/l.json', '--out-dir', 'D:\\out', '--out-dir', '\\\\srv\\share', '--ledger', `${realConsumer}/a:b`]);

      // 5. Zero arguments do not crash with bash 3.2 ARGS[@]: unbound variable
      const zeroArgs = runWrapper(realConsumer, []);
      expect(zeroArgs.status).toBe(0);
      const parsed4 = JSON.parse(zeroArgs.stdout) as { argv: string[] };
      expect(parsed4.argv).toEqual([]);
    });
  });

  test('exits 2 cleanly when BLACKHOLE_PLUGIN_ROOT, vendor/blackhole, and node_modules/blackhole are absent', () => {
    withTempDir('consumer-promote-no-plugin-', (consumerDir) => {
      const result = runWrapper(consumerDir, ['--ledger', '.blackhole/findings-ledger.json']);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('set BLACKHOLE_PLUGIN_ROOT or vendor/blackhole');
    });
  });
});
