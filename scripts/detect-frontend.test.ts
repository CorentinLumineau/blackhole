import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

const SCRIPT_PATH = path.join(import.meta.dir, 'detect-frontend.sh');

const makeFixtureDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'detect-frontend-test-'));

const run = (fixtureDir: string) =>
  spawnSync('bash', [SCRIPT_PATH], { cwd: fixtureDir, encoding: 'utf-8' });

// POSIX-only: spawns bash to execute scripts/detect-frontend.sh.
describe.skipIf(IS_WINDOWS)('detect-frontend.sh', () => {
  test('root package.json with a react dep -> frontend=yes', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        JSON.stringify({ name: 'x', dependencies: { react: '^18.0.0' } }),
        'utf-8'
      );
      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=yes\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('src/App.tsx present, no package.json signal -> frontend=yes', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.mkdirSync(path.join(fixtureDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(fixtureDir, 'src', 'App.tsx'), 'export default function App() {}\n', 'utf-8');
      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=yes\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('src/components/ dir only -> frontend=yes', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.mkdirSync(path.join(fixtureDir, 'src', 'components'), { recursive: true });
      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=yes\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('tailwind.config.js only -> frontend=yes', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.writeFileSync(path.join(fixtureDir, 'tailwind.config.js'), 'module.exports = {}\n', 'utf-8');
      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=yes\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('empty fixture dir with no signals -> frontend=no', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=no\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('stdout is exactly one line matching frontend=(yes|no) in every case', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const result = run(fixtureDir);
      const lines = result.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines.length).toBe(1);
      expect(lines[0]).toMatch(/^frontend=(yes|no)$/);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('UI files only inside ignored/vendored dirs are pruned -> frontend=no', () => {
    const ignored = [
      'node_modules',
      '.git',
      'vendor',
      '.venv',
      'dist',
      'build',
      '.next',
      '.nuxt',
      'target',
      '.turbo',
    ];
    const fixtureDir = makeFixtureDir();
    try {
      for (const dir of ignored) {
        const sub = path.join(fixtureDir, dir, 'pkg');
        fs.mkdirSync(sub, { recursive: true });
        fs.writeFileSync(path.join(sub, 'App.tsx'), 'export default function App() {}\n', 'utf-8');
      }
      // Also verify pruning inside monorepo roots (apps/packages/services)
      const nested = path.join(fixtureDir, 'apps', 'api', 'node_modules', 'dep');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, 'Widget.jsx'), 'export const W = () => null;\n', 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=no\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('depth-4 UI file inside apps/packages/services -> frontend=yes', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const deep = path.join(fixtureDir, 'packages', 'ui', 'src', 'buttons');
      fs.mkdirSync(deep, { recursive: true });
      fs.writeFileSync(path.join(deep, 'Button.tsx'), 'export const Button = () => null;\n', 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=yes\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('nested dir named apps/packages/services under src/ is still scanned -> frontend=yes', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const nested = path.join(fixtureDir, 'src', 'packages');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, 'View.vue'), '<template><div/></template>\n', 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=yes\n');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('root pass prunes ./apps, ./packages, ./services and does not re-traverse them', () => {
    const fixtureDir = makeFixtureDir();
    const binDir = makeFixtureDir();
    const logFile = path.join(binDir, 'find.log');
    try {
      fs.mkdirSync(path.join(fixtureDir, 'apps', 'api'), { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'packages', 'core'), { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'services', 'auth'), { recursive: true });
      const realFind = spawnSync('which', ['find'], { encoding: 'utf-8' }).stdout.trim() || '/usr/bin/find';
      const stubFind = path.join(binDir, 'find');
      fs.writeFileSync(
        stubFind,
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${logFile}"\nexec "${realFind}" "$@"\n`,
        { mode: 0o755 }
      );
      const result = spawnSync('bash', [SCRIPT_PATH], {
        cwd: fixtureDir,
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('frontend=no\n');
      const calls = fs.readFileSync(logFile, 'utf-8').trim().split('\n');
      expect(calls.length).toBe(4);
      expect(calls[0].startsWith('. -maxdepth 4')).toBe(true);
      expect(calls[0]).toContain('-path ./apps');
      expect(calls[0]).toContain('-path ./packages');
      expect(calls[0]).toContain('-path ./services');
      expect(calls[0]).toContain('-prune');
      expect(calls[1].startsWith('apps -maxdepth 4')).toBe(true);
      expect(calls[2].startsWith('packages -maxdepth 4')).toBe(true);
      expect(calls[3].startsWith('services -maxdepth 4')).toBe(true);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });
});
