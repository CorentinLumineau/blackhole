import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { IS_WINDOWS } from './lib/test-fixtures.ts';

const SCRIPT_PATH = path.join(import.meta.dir, 'detect-monorepo.sh');

const makeFixtureDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'detect-monorepo-test-'));

const run = (fixtureDir: string) =>
  spawnSync('bash', [SCRIPT_PATH], { cwd: fixtureDir, encoding: 'utf-8' });

// POSIX-only: spawns bash to execute scripts/detect-monorepo.sh.
describe.skipIf(IS_WINDOWS)('detect-monorepo.sh', () => {
  test('pnpm-workspace.yaml + two packages -> monorepo=yes with packages line', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.writeFileSync(path.join(fixtureDir, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n", 'utf-8');
      fs.mkdirSync(path.join(fixtureDir, 'packages', 'a'), { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'packages', 'b'), { recursive: true });
      fs.writeFileSync(path.join(fixtureDir, 'packages', 'a', 'package.json'), '{}', 'utf-8');
      fs.writeFileSync(path.join(fixtureDir, 'packages', 'b', 'package.json'), '{}', 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      const lines = result.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines[0]).toBe('monorepo=yes');
      expect(lines[1]).toMatch(/^packages=/);
      expect(lines[1]).toContain('packages/a');
      expect(lines[1]).toContain('packages/b');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('go.work with use ( ... ) block -> monorepo=yes and packages=mod-a,mod-b', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.writeFileSync(
        path.join(fixtureDir, 'go.work'),
        'go 1.22\n\nuse (\n\t./mod-a\n\t./mod-b\n)\n',
        'utf-8'
      );

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      const lines = result.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines[0]).toBe('monorepo=yes');
      expect(lines[1]).toBe('packages=mod-a,mod-b');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test.each([
    {
      name: 'a block with comments and a quoted path',
      goWork: 'go 1.22\n\nuse (\n\t// backend\n\t./mod-a\n\t./mod-b // web\n\t"./mod-c"\n)\n',
      expected: ['monorepo=yes', 'packages=mod-a,mod-b,mod-c'],
    },
    {
      name: 'quoted single lines with a comment, trailing white space or a carriage return',
      goWork: 'go 1.22\n\nuse "./mod-a" // web\r\nuse `./mod-b`\t\r\nuse ./mod-c \r\n',
      expected: ['monorepo=yes', 'packages=mod-a,mod-b,mod-c'],
    },
    {
      name: 'two slashes inside quotes, which start no comment',
      goWork: 'go 1.22\n\nuse "./mod//a" // web\n',
      expected: ['monorepo=yes', 'packages=mod//a'],
    },
    {
      name: 'a block that holds only comments',
      goWork: 'go 1.22\n\nuse (\n\t// backend\n\t// web\n)\n',
      expected: ['monorepo=yes'],
    },
  ])('go.work with $name -> clean package paths', ({ goWork, expected }) => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.writeFileSync(path.join(fixtureDir, 'go.work'), goWork, 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      expect(result.stdout.split('\n').filter((l) => l.length > 0)).toEqual(expected);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('no workspace config, but >=2 package dirs -> monorepo=yes (fallback heuristic)', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.mkdirSync(path.join(fixtureDir, 'packages', 'a'), { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'packages', 'b'), { recursive: true });
      fs.writeFileSync(path.join(fixtureDir, 'packages', 'a', 'package.json'), '{}', 'utf-8');
      fs.writeFileSync(path.join(fixtureDir, 'packages', 'b', 'package.json'), '{}', 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      const lines = result.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines[0]).toBe('monorepo=yes');
      expect(lines[1]).toMatch(/^packages=/);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('single root package.json only -> monorepo=no, no packages line', () => {
    const fixtureDir = makeFixtureDir();
    try {
      fs.writeFileSync(path.join(fixtureDir, 'package.json'), '{}', 'utf-8');

      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      const lines = result.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines.length).toBe(1);
      expect(lines[0]).toBe('monorepo=no');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  test('exit code is always 0, first line matches monorepo=(yes|no)', () => {
    const fixtureDir = makeFixtureDir();
    try {
      const result = run(fixtureDir);
      expect(result.status).toBe(0);
      const lines = result.stdout.split('\n').filter((l) => l.length > 0);
      expect(lines[0]).toMatch(/^monorepo=(yes|no)$/);
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
