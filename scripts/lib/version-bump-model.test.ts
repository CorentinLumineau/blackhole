import { describe, expect, test } from 'bun:test';
import * as path from 'path';
import { classifyMergeRisk } from './merge-gate/merge-risk.ts';
import { DEFAULT_VERSION_BUMP, discoverTrailers, proposeVersionBump, readReleaseContract, readReleaseHoldPaths, readVersionBump } from './version-bump-model.ts';

const REPOS = JSON.parse(await Bun.file(path.resolve(import.meta.dir, '../../fixtures/release-contract/repos.json')).text());

describe('readVersionBump', () => {
  test('a config with no release block resolves to the at-cut default, undeclared', () => {
    expect(readVersionBump({})).toEqual({ model: 'at-cut', declared: false });
    expect(DEFAULT_VERSION_BUMP).toBe('at-cut');
  });

  test('release: null and a release block without version_bump are undeclared', () => {
    expect(readVersionBump({ release: null })).toEqual({ model: 'at-cut', declared: false });
    expect(readVersionBump({ release: {} })).toEqual({ model: 'at-cut', declared: false });
  });

  test('per-pr and at-cut are read as declared', () => {
    expect(readVersionBump({ release: { version_bump: 'per-pr' } })).toEqual({ model: 'per-pr', declared: true });
    expect(readVersionBump({ release: { version_bump: 'at-cut' } })).toEqual({ model: 'at-cut', declared: true });
  });

  test('a non-object config or release block is refused with the key path', () => {
    expect(() => readVersionBump(null)).toThrow('config: expected an object');
    expect(() => readVersionBump({ release: 'per-pr' })).toThrow('release: expected an object');
    expect(() => readVersionBump({ release: ['per-pr'] })).toThrow('release: expected an object');
  });

  test('an unknown or wrongly typed value is refused with release.version_bump', () => {
    expect(() => readVersionBump({ release: { version_bump: 'weekly' } })).toThrow('release.version_bump');
    expect(() => readVersionBump({ release: { version_bump: true } })).toThrow('release.version_bump');
    expect(() => readVersionBump({ release: { version_bump: null } })).toThrow('release.version_bump');
  });
});

describe('readReleaseHoldPaths', () => {
  test('returns [] when release or release.hold_paths is absent', () => {
    expect(readReleaseHoldPaths({})).toEqual([]);
    expect(readReleaseHoldPaths({ release: null })).toEqual([]);
    expect(readReleaseHoldPaths({ release: { version_bump: 'per-pr' } })).toEqual([]);
  });

  test('normalizes backslashes and leading ./ on valid string entries', () => {
    expect(
      readReleaseHoldPaths({
        release: {
          hold_paths: ['./ops/*.sh', '.\\deploy\\releases\\', 'scripts/release.ts', 'src/[a-z]*.ts', 'deploy/{prod,staging}/**'],
        },
      }),
    ).toEqual(['ops/*.sh', 'deploy/releases/', 'scripts/release.ts', 'src/[a-z]*.ts', 'deploy/{prod,staging}/**']);
  });

  test('refuses non-object config or release block', () => {
    expect(() => readReleaseHoldPaths(null)).toThrow('config: expected an object');
    expect(() => readReleaseHoldPaths({ release: 'ops/*.sh' })).toThrow('release: expected an object');
  });

  test('refuses non-array, null, non-string, empty-string, or invalid glob entries with release.hold_paths:', () => {
    for (const bad of ['ops/*.sh', 42, null, {}, [''], ['   '], ['./'], [123], [null], ['[unclosed'], ['{unclosed'], ['bad}'], ['[]'], ['a]b'], ['{}'], ['foo\0bar']]) {
      expect(() => readReleaseHoldPaths({ release: { hold_paths: bad } })).toThrow(/^release\.hold_paths:/);
    }
  });
});

describe('readReleaseContract', () => {
  const trailerError = (pr_trailers: unknown) => () => readReleaseContract({ release: { pr_trailers } });
  const docError = (doc: unknown) => () => readReleaseContract({ release: { doc } });

  test('a repo with no release block resolves to the undeclared defaults', () => {
    expect(readReleaseContract(REPOS.none.config)).toEqual({
      declared: false,
      versionBump: { model: 'at-cut', declared: false },
      holdPaths: [],
      prTrailers: [],
      doc: null,
    });
  });

  test('a declared block returns the four values', () => {
    expect(readReleaseContract(REPOS.declared.config)).toEqual({
      declared: true,
      versionBump: { model: 'per-pr', declared: true },
      holdPaths: ['ops/*.sh', '.github/releases/'],
      prTrailers: ['Changelog', 'Story'],
      doc: 'AGENTS.md',
    });
  });

  test('a block with only doc is declared; an empty block is not', () => {
    expect(readReleaseContract({ release: { doc: 'RELEASING.md' } }).declared).toBe(true);
    expect(readReleaseContract({ release: {} }).declared).toBe(false);
  });

  test('pr_trailers is refused with its key path for every bad shape', () => {
    for (const bad of ['Changelog', [1], [''], ['Change log'], ['changelog'], ['A'.repeat(41)], ['Story', 'Story'], ['A\nB']]) {
      expect(trailerError(bad)).toThrow(/^release\.pr_trailers:/);
    }
    expect(readReleaseContract({ release: { pr_trailers: ['A'.repeat(40)] } }).prTrailers).toHaveLength(1);
  });

  test('doc is refused with its key path for every bad shape and normalized like hold_paths', () => {
    for (const bad of [1, '', '/etc/passwd', '../x', 'a/../b', 'a\0b', 'my file.md', './', '.', 'docs/', 'a//']) {
      expect(docError(bad)).toThrow(/^release\.doc:/);
    }
    expect(readReleaseContract({ release: { doc: './AGENTS.md' } }).doc).toBe('AGENTS.md');
  });

  test('the two existing readers keep their errors', () => {
    expect(() => readReleaseContract({ release: { version_bump: 'x' } })).toThrow(/^release\.version_bump:/);
    expect(() => readReleaseContract({ release: { hold_paths: 'x' } })).toThrow(/^release\.hold_paths:/);
  });

  test('declared hold paths classify through the real merge-risk classifier; none hold nothing', () => {
    const reasons = (repo: { config: unknown }) => {
      const c = readReleaseContract(repo.config);
      return classifyMergeRisk({ files: [{ path: 'ops/tag.sh', status: 'M' }], holdPaths: c.holdPaths, versionBump: c.versionBump.model, headRef: 'blackhole/issue-1' }).reasons;
    };
    const held = reasons(REPOS.declared).filter((r: { category: string }) => r.category === 'release-tag');
    expect(held).toHaveLength(1);
    expect(reasons(REPOS.none).filter((r: { category: string }) => r.category === 'release-tag')).toHaveLength(0);
  });
});

describe('discoverTrailers', () => {
  test('no messages and subject-only messages find no trailers', () => {
    expect(discoverTrailers([])).toEqual([]);
    expect(discoverTrailers(['feat: add x', 'fix: Closes: #1'])).toEqual([]);
  });

  test('counts each key once per message, sorted by count then key', () => {
    const messages = [
      'feat: a\n\nbody\n\nRelease: immediate\nCloses: #1',
      'fix: b\n\nRelease: immediate\nRelease: immediate',
      'chore: c\n\nStory: S-1',
    ];
    expect(discoverTrailers(messages)).toEqual([
      { key: 'Release', count: 2 },
      { key: 'Closes', count: 1 },
      { key: 'Story', count: 1 },
    ]);
  });

  test('ignores malformed keys and trailer-looking lines outside the final paragraph', () => {
    const messages = [
      'feat: a\n\nlowercase: x\nBad Key: x\nGood-Key: y',
      'feat: b\n\nChangelog: mid paragraph\n\nplain closing prose',
    ];
    expect(discoverTrailers(messages)).toEqual([{ key: 'Good-Key', count: 1 }]);
  });
});

describe('proposeVersionBump', () => {
  const per = (messages: string[]) => proposeVersionBump({ messages, model: 'per-pr' });

  test('at-cut proposes none whatever the messages', () => {
    const result = proposeVersionBump({ messages: ['feat!: x'], model: 'at-cut' });
    expect(result.bump).toBe('none');
    expect(result.reason).toContain('at-cut');
  });

  test('an empty list proposes none', () => {
    expect(per([]).bump).toBe('none');
  });

  test('a fix subject proposes patch', () => {
    expect(per(['fix: a bug']).bump).toBe('patch');
  });

  test('a feat subject proposes minor and names it', () => {
    expect(per(['fix: a', 'feat(x): add y'])).toEqual({ bump: 'minor', reason: 'minor from: feat(x): add y' });
  });

  test('a BREAKING-CHANGE trailer proposes major', () => {
    const result = per(['feat: a', 'fix: b\n\nBREAKING-CHANGE: drops the flag']);
    expect(result).toEqual({ bump: 'major', reason: 'major from: fix: b' });
  });

  test('a bang subject proposes major', () => {
    expect(per(['feat!: remove x']).bump).toBe('major');
  });
});
