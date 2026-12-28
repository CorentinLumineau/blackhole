import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import { spawnSync } from 'node:child_process';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { root } from './lib/build/paths.ts';
import {
  SHADCN_COMMIT_RE,
  SHADCN_UPSTREAM_REPO,
  buildUpstreamPin,
  extractSkillFromArchiveRoot,
  fetchAndExtract,
  listSkillFiles,
  parseCliArgs,
  parseCommitSha,
  readUpstreamPin,
  shouldIncludeSkillRelPath,
  tarballUrl,
  vendorPaths,
} from './sync-shadcn-skill.ts';

const PINNED = '2d3f1cd436b18ea12f24130de4df781355925b08';

describe('parseCommitSha', () => {
  test('accepts a 40-char hex SHA', () => {
    expect(parseCommitSha(PINNED)).toBe(PINNED);
  });

  test('rejects a short or non-hex value (the pin must be a commit, not a branch)', () => {
    expect(() => parseCommitSha('main')).toThrow(/40 hex/);
    expect(() => parseCommitSha('2d3f1cd')).toThrow(/40 hex/);
  });
});

describe('shouldIncludeSkillRelPath', () => {
  test('keeps SKILL.md and reference files', () => {
    expect(shouldIncludeSkillRelPath('SKILL.md')).toBe(true);
    expect(shouldIncludeSkillRelPath('cli.md')).toBe(true);
    expect(shouldIncludeSkillRelPath('rules/forms.md')).toBe(true);
  });

  test('drops the evals/ tree (upstream fixtures, not runtime)', () => {
    expect(shouldIncludeSkillRelPath('evals/evals.json')).toBe(false);
    expect(shouldIncludeSkillRelPath('evals')).toBe(false);
  });
});

describe('tarballUrl', () => {
  test('points at the GitHub archive for the pinned repo + SHA', () => {
    expect(tarballUrl(PINNED)).toBe(
      `https://github.com/${SHADCN_UPSTREAM_REPO}/archive/${PINNED}.tar.gz`
    );
  });
});

describe('buildUpstreamPin / readUpstreamPin', () => {
  test('round-trips a pin and sorts files', () => {
    const pin = buildUpstreamPin({
      commit: PINNED,
      files: ['cli.md', 'SKILL.md'],
      fetchedAt: new Date('2026-10-10T00:00:00.000Z'),
    });
    expect(pin.repo).toBe(SHADCN_UPSTREAM_REPO);
    expect(pin.files).toEqual(['SKILL.md', 'cli.md']);
    expect(SHADCN_COMMIT_RE.test(pin.commit)).toBe(true);

    const dir = makeTempDir('shadcn-pin');
    try {
      const pinPath = path.join(dir, 'upstream.json');
      fs.writeFileSync(pinPath, `${JSON.stringify(pin, null, 2)}\n`);
      expect(readUpstreamPin(pinPath).commit).toBe(PINNED);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('extractSkillFromArchiveRoot', () => {
  test('copies SKILL.md + LICENSE and drops evals/', () => {
    const archive = makeTempDir('shadcn-archive');
    const dest = makeTempDir('shadcn-dest');
    try {
      fs.mkdirSync(path.join(archive, 'skills', 'shadcn', 'evals'), { recursive: true });
      fs.mkdirSync(path.join(archive, 'skills', 'shadcn', 'rules'), { recursive: true });
      fs.writeFileSync(path.join(archive, 'LICENSE.md'), 'MIT License\n');
      fs.writeFileSync(path.join(archive, 'skills', 'shadcn', 'SKILL.md'), '# shadcn\n');
      fs.writeFileSync(path.join(archive, 'skills', 'shadcn', 'cli.md'), '# cli\n');
      fs.writeFileSync(path.join(archive, 'skills', 'shadcn', 'evals', 'evals.json'), '[]\n');
      fs.writeFileSync(path.join(archive, 'skills', 'shadcn', 'rules', 'forms.md'), '# forms\n');

      const files = extractSkillFromArchiveRoot(
        archive,
        path.join(dest, 'skill'),
        path.join(dest, 'LICENSE.md')
      );
      expect(files).toEqual(['SKILL.md', 'cli.md', 'rules/forms.md']);
      expect(fs.readFileSync(path.join(dest, 'LICENSE.md'), 'utf-8')).toBe('MIT License\n');
      expect(fs.existsSync(path.join(dest, 'skill', 'evals'))).toBe(false);
    } finally {
      fs.rmSync(archive, { recursive: true, force: true });
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });

  test('refuses an archive that has no SKILL.md', () => {
    const archive = makeTempDir('shadcn-bad-archive');
    const dest = makeTempDir('shadcn-bad-dest');
    try {
      fs.mkdirSync(path.join(archive, 'skills', 'shadcn'), { recursive: true });
      fs.writeFileSync(path.join(archive, 'LICENSE.md'), 'MIT\n');
      expect(() =>
        extractSkillFromArchiveRoot(archive, path.join(dest, 'skill'), path.join(dest, 'LICENSE.md'))
      ).toThrow(/SKILL\.md/);
    } finally {
      fs.rmSync(archive, { recursive: true, force: true });
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });
});

describe('fetchAndExtract', () => {
  const withStubbedCurl = (curlScript: string, body: (work: string) => void): void => {
    withTempDir('shadcn-fetch', (work) => {
      const bin = path.join(work, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\n${curlScript}\n`, { mode: 0o755 });
      const original = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${original}`;
      try {
        body(work);
      } finally {
        process.env.PATH = original;
      }
    });
  };

  const makeTarball = (work: string, rootName: string): string => {
    const skill = path.join(work, 'src', rootName, 'skills', 'shadcn');
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '# shadcn\n');
    fs.writeFileSync(path.join(work, 'src', rootName, 'LICENSE.md'), 'MIT\n');
    const tarball = path.join(work, 'fixture.tar.gz');
    spawnSync('tar', ['-czf', tarball, '-C', path.join(work, 'src'), rootName]);
    return tarball;
  };

  const destIn = (work: string) => vendorPaths(path.join(work, 'checkout'));

  test('downloads the pinned tarball and vendors the skill from its ui-* root', () => {
    withStubbedCurl('cp "$(dirname "$0")/../fixture.tar.gz" "$4"; echo "$2" > "$(dirname "$0")/../url"', (work) => {
      makeTarball(work, 'ui-abc');
      const dest = destIn(work);
      expect(fetchAndExtract(PINNED, dest)).toEqual(['SKILL.md']);
      expect(fs.readFileSync(dest.licensePath, 'utf-8')).toBe('MIT\n');
      expect(fs.readFileSync(path.join(work, 'url'), 'utf-8').trim()).toContain(PINNED);
    });
  });

  test('reports the failing command when the download fails', () => {
    withStubbedCurl('echo "HTTP 404" >&2; exit 22', (work) => {
      expect(() => fetchAndExtract(PINNED, destIn(work))).toThrow(/curl .* failed: HTTP 404/);
    });
  });

  test('refuses a tarball without an ui-* root directory', () => {
    withStubbedCurl('cp "$(dirname "$0")/../fixture.tar.gz" "$4"', (work) => {
      makeTarball(work, 'other-root');
      expect(() => fetchAndExtract(PINNED, destIn(work))).toThrow(/ui-\* root directory/);
    });
  });
});

describe('parseCliArgs', () => {
  test('accepts empty argv and valid --commit <40-hex-sha>', () => {
    expect(parseCliArgs([])).toEqual({});
    expect(parseCliArgs(['--commit', PINNED])).toEqual({ commit: PINNED });
    expect(parseCliArgs(['--commit', PINNED.toUpperCase()])).toEqual({ commit: PINNED });
  });

  test('rejects unknown flags including --help, typos, and --commit=value', () => {
    expect(() => parseCliArgs(['--help'])).toThrow(/unknown flag.*--help/i);
    expect(() => parseCliArgs(['--comit', PINNED])).toThrow(/unknown flag.*--comit/i);
    expect(() => parseCliArgs(['--commit=foo'])).toThrow(/unknown flag.*--commit=foo/i);
    expect(() => parseCliArgs([`--commit=${PINNED}`])).toThrow(/unknown flag/i);
  });

  test('rejects valueless --commit including repeated valueless --commit', () => {
    expect(() => parseCliArgs(['--commit'])).toThrow(/--commit/);
    expect(() => parseCliArgs(['--commit', '--commit', PINNED])).toThrow(/--commit/);
  });

  test('rejects blank, whitespace, or invalid --commit values', () => {
    expect(() => parseCliArgs(['--commit', ''])).toThrow(/--commit|40 hex/i);
    expect(() => parseCliArgs(['--commit', '   '])).toThrow(/--commit|40 hex/i);
    expect(() => parseCliArgs(['--commit', 'not-a-sha'])).toThrow(/40 hex/i);
  });

  test('rejects standalone -- and stray positional arguments', () => {
    expect(() => parseCliArgs(['--'])).toThrow(/unexpected/i);
    expect(() => parseCliArgs(['--commit', PINNED, '--'])).toThrow(/unexpected/i);
    expect(() => parseCliArgs(['--', '--commit', PINNED])).toThrow(/unexpected/i);
    expect(() => parseCliArgs(['foo'])).toThrow(/unexpected/i);
    expect(() => parseCliArgs(['-h'])).toThrow(/unexpected/i);
    expect(() => parseCliArgs(['--commit', PINNED, 'extra'])).toThrow(/unexpected/i);
  });
});

describe('CLI entrypoint', () => {
  test('exits 2 with usage and never invokes curl on invalid arguments', () => {
    withTempDir('shadcn-cli', (work) => {
      const bin = path.join(work, 'bin');
      const marker = path.join(work, 'curl-invoked');
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, 'curl'),
        `#!/bin/sh\necho invoked > "${marker}"\nexit 99\n`,
        { mode: 0o755 }
      );
      const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
      const scriptPath = path.join(root, 'scripts', 'sync-shadcn-skill.ts');

      for (const argv of [
        ['--help'],
        ['--comit', PINNED],
        ['--commit'],
        ['--commit', '--commit', PINNED],
        ['--commit', ''],
        // Bun strips the first `--` as its own option terminator; a second `--` reaches process.argv.
        ['--', '--'],
        ['--commit', PINNED, '--'],
        ['foo'],
        ['-h'],
        ['--commit', PINNED, 'extra'],
      ]) {
        const res = spawnSync(process.execPath, [scriptPath, ...argv], {
          cwd: root,
          env,
          encoding: 'utf-8',
        });
        expect(res.status).toBe(2);
        expect(res.stderr).toContain('Usage: bun run scripts/sync-shadcn-skill.ts [--commit <sha>]');
        expect(fs.existsSync(marker)).toBe(false);
      }
    });
  });
});

describe('committed vendor pin', () => {
  test('vendor/shadcn matches upstream.json (SHA, LICENSE, listed files, no evals)', () => {
    const dest = vendorPaths(root);
    const pin = readUpstreamPin(dest.pinPath);
    expect(pin.commit).toBe(PINNED);
    expect(fs.existsSync(dest.licensePath)).toBe(true);
    expect(fs.readFileSync(dest.licensePath, 'utf-8')).toContain('MIT License');
    expect(fs.existsSync(path.join(dest.skillDir, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dest.skillDir, 'evals'))).toBe(false);
    expect(listSkillFiles(dest.skillDir)).toEqual(pin.files);
  });
});
