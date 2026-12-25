import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { MANIFEST_PATHS } from '../../release.ts';
import { withTempDir } from '../test-fixtures.ts';
import {
  createDefaultReleaseCadenceDeps,
  parseCadenceArgs,
  parseLatestVTagList,
  releaseCommitPaths,
  releaseStateVia,
} from './deps.ts';

class ProcessExitError extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

function expectExitOne(run: () => void): void {
  const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ProcessExitError(code);
  }) as never);
  try {
    expect(run).toThrow(ProcessExitError);
    expect(exitSpy).toHaveBeenCalledWith(1);
  } finally {
    exitSpy.mockRestore();
  }
}

describe('parseCadenceArgs', () => {
  test('parses valid CLI flags', () => {
    expect(parseCadenceArgs([])).toEqual({ prepare: false, cut: false, force: false, json: false });
    expect(parseCadenceArgs(['--prepare', '--json'])).toEqual({ prepare: true, cut: false, force: false, json: true });
    expect(parseCadenceArgs(['--cut', '--force'])).toEqual({ prepare: false, cut: true, force: true, json: false });
  });

  test('prints Usage and exits 1 on --help or unknown flag', () => {
    const log = spyOn(console, 'log').mockImplementation(() => {});
    const err = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expectExitOne(() => parseCadenceArgs(['--help']));
      expect(String(log.mock.calls[0]![0])).toContain('Usage:');
      expect(String(log.mock.calls[0]![0])).toContain('bun run release-cadence --cut --force');

      expectExitOne(() => parseCadenceArgs(['--bogus']));
      expect(String(err.mock.calls[0]![0])).toBe('Unknown argument: --bogus');
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });
});

describe('releaseCommitPaths & parseLatestVTagList', () => {
  test('releaseCommitPaths lists notes, package.json, and all manifest paths', () => {
    const paths = releaseCommitPaths('v2.3.4');
    expect(paths[0]).toBe('.github/releases/v2.3.4.md');
    expect(paths).toContain('package.json');
    for (const m of MANIFEST_PATHS) expect(paths).toContain(m.path);
  });

  test('parseLatestVTagList filters to strict semver v-tags', () => {
    expect(parseLatestVTagList('release-1\nv1.2.3-rc1\n  v1.2.3  \nv1.2.2\n')).toBe('v1.2.3');
    expect(parseLatestVTagList('not-a-tag\n\n')).toBeNull();
  });
});

describe('releaseStateVia', () => {
  test('maps published, draft, not-found, and rethrows other errors', () => {
    expect(releaseStateVia(() => 'false\n', 'v1.0.0')).toBe('published');
    expect(releaseStateVia(() => 'true\n', 'v1.0.0')).toBe('draft');
    expect(
      releaseStateVia(() => {
        throw Object.assign(new Error('gh failed'), { stderr: 'release not found' });
      }, 'v1.0.0'),
    ).toBe('none');
    expect(() =>
      releaseStateVia(() => {
        throw Object.assign(new Error('HTTP 500'), { stderr: 'internal error' });
      }, 'v1.0.0'),
    ).toThrow('HTTP 500');
  });
});

describe('createDefaultReleaseCadenceDeps', () => {
  test('reads package version, writes notes, reports unpublished output, and wires git/gh', () => {
    withTempDir('cadence-deps-', (dir) => {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '3.4.5' }));
      const outputFile = path.join(dir, 'github-output');
      const prevOutput = process.env.GITHUB_OUTPUT;
      process.env.GITHUB_OUTPUT = outputFile;
      try {
        const deps = createDefaultReleaseCadenceDeps(
          dir,
          () => 'false\n',
          (cmd) => (cmd.includes('tag -l') ? 'v3.4.5\nv3.4.4' : 'deadbeef'),
        );
        expect(deps.readPkgVersion()).toBe('3.4.5');
        expect(deps.latestVTag()).toBe('v3.4.5');
        expect(deps.headSha()).toBe('deadbeef');
        expect(deps.releaseState('v3.4.5')).toBe('published');
        expect(deps.notesExist('v3.5.0')).toBe(false);
        deps.writeNotes('v3.5.0', 'hello');
        expect(deps.notesExist('v3.5.0')).toBe(true);
        expect(fs.readFileSync(path.join(dir, '.github', 'releases', 'v3.5.0.md'), 'utf-8')).toBe('hello\n');
        deps.reportUnpublished('v3.4.5');
        expect(fs.readFileSync(outputFile, 'utf-8')).toBe('unpublished=v3.4.5\n');
      } finally {
        if (prevOutput === undefined) delete process.env.GITHUB_OUTPUT;
        else process.env.GITHUB_OUTPUT = prevOutput;
      }
    });
  });
});
