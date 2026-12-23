import { describe, expect, test, afterEach } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { makeTempDir } from './fs.ts';
import {
  buildMercureVcodeSnapshot,
  parseMercureVcodeTable,
  resolveVerifiedMercureCommit,
  stabilizeSnapshotTimestamp,
} from './mercure-vcode-snapshot.ts';
import { computeSemanticHash, findUpstreamingCandidates, normalizeRuleSummary } from './vcode-parity.ts';

describe('parseMercureVcodeTable', () => {
  test('extracts id/severity/description from a 3-column | ID | Severity | Description | table', () => {
    const content = [
      '# V-codes: Fixture',
      '',
      '| ID | Severity | Description |',
      '|----|----------|-------------|',
      '| V-SOLID-01 | CRITICAL | SRP violation |',
      '| V-DOC-GOV-01 | HIGH | Search-before-write |',
    ].join('\n');
    expect(parseMercureVcodeTable(content)).toEqual([
      { id: 'V-SOLID-01', severity: 'CRITICAL', description: 'SRP violation' },
      { id: 'V-DOC-GOV-01', severity: 'HIGH', description: 'Search-before-write' },
    ]);
  });

  test('handles a hyphenated-category id and a lowercase-letter-suffix id', () => {
    const content = [
      '| ID | Severity | Description |',
      '|----|----------|-------------|',
      '| V-DOC-GOV-02 | MEDIUM | Missing lifecycle frontmatter |',
      '| V-UX-04a | MEDIUM | Colour-only meaning |',
    ].join('\n');
    expect(parseMercureVcodeTable(content)).toEqual([
      { id: 'V-DOC-GOV-02', severity: 'MEDIUM', description: 'Missing lifecycle frontmatter' },
      { id: 'V-UX-04a', severity: 'MEDIUM', description: 'Colour-only meaning' },
    ]);
  });

  test('skips the header row, the separator row, and non-table prose', () => {
    const content = [
      '### Some Category (V-FAKE)',
      '',
      '| ID | Severity | Description |',
      '|----|----------|-------------|',
      '| V-FAKE-01 | LOW | A fixture row |',
      '',
      'Some prose mentioning V-FAKE-02 that is not a table row.',
    ].join('\n');
    expect(parseMercureVcodeTable(content)).toEqual([{ id: 'V-FAKE-01', severity: 'LOW', description: 'A fixture row' }]);
  });
});

describe('buildMercureVcodeSnapshot', () => {
  const writeFixtureRoot = (
    tmp: string,
    opts: { fileNames?: string[]; withGit?: boolean; tag?: string | null; onOriginMain?: boolean } = {},
  ): void => {
    const refsDir = path.join(tmp, 'mercure-plugin', 'rules', 'references');
    fs.mkdirSync(refsDir, { recursive: true });
    const fileNames = opts.fileNames ?? [
      'v-codes-ada.md',
      'v-codes-architecture.md',
      'v-codes-delegation.md',
      'v-codes-doc-gov.md',
      'v-codes-quality.md',
      'v-codes-security.md',
      'v-codes-testing.md',
      'v-codes-ux.md',
    ];
    for (const [i, fileName] of fileNames.entries()) {
      const extraRow = fileName === 'v-codes-security.md' ? '\n| V-SEC-08 | HIGH | Destructive non-idempotent op |' : '';
      fs.writeFileSync(
        path.join(refsDir, fileName),
        ['| ID | Severity | Description |', '|----|----------|-------------|', `| V-FIXTURE-${i} | MEDIUM | Fixture row for ${fileName} |${extraRow}`].join('\n'),
      );
    }
    const pluginDir = path.join(tmp, 'mercure-plugin', '.claude-plugin');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({ version: '9.99.0' }));

    if (opts.withGit) {
      execSync('git init -q -b main', { cwd: tmp });
      execSync('git config user.email test@example.com', { cwd: tmp });
      execSync('git config user.name test', { cwd: tmp });
      execSync('git add -A', { cwd: tmp });
      execSync('git commit -q -m fixture', { cwd: tmp });
      if (opts.onOriginMain !== false) {
        execSync('git update-ref refs/remotes/origin/main HEAD', { cwd: tmp });
      } else {
        execSync('git update-ref refs/remotes/origin/main HEAD', { cwd: tmp });
        execSync('git checkout -q -b side-branch', { cwd: tmp });
        fs.writeFileSync(path.join(tmp, 'unmerged.txt'), 'unmerged\n');
        execSync('git add unmerged.txt', { cwd: tmp });
        execSync('git commit -q -m unmerged', { cwd: tmp });
      }
      const tag = opts.tag === undefined ? 'v9.99.0' : opts.tag;
      if (tag) {
        execSync(`git tag -a ${tag} -m ${tag}`, { cwd: tmp });
      }
    }
  };

  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const tempDir = (): string => {
    const dir = makeTempDir('mercure-vcode-snapshot-test');
    tempDirs.push(dir);
    return dir;
  };

  test('merges rows from all 8 fixture files into v2 schema with semantic_hash, summary, alias_id, and local_semantic_hash', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, { withGit: true });
    const bhPath = path.join(tmp, 'blackhole-vcodes.md');
    fs.writeFileSync(
      bhPath,
      [
        '| Code | Rule | Severity | Site |',
        '|------|------|----------|------|',
        '| V-FIXTURE-0 | Local fixture rule for ada | WARN | reviewer.md |',
      ].join('\n'),
    );
    const now = new Date('2026-09-07T00:00:00.000Z');
    const snapshot = buildMercureVcodeSnapshot(tmp, now, { blackholeVcodesPath: bhPath });

    expect(snapshot.schema_version).toBe(2);
    expect(snapshot.source_repo).toBe('mercure');
    expect(Object.keys(snapshot.codes).length).toBe(9);
    const expectedSummary = normalizeRuleSummary('Fixture row for v-codes-ada.md');
    expect(snapshot.codes['V-FIXTURE-0']).toEqual({
      id: 'V-FIXTURE-0',
      severity: 'MEDIUM',
      description: 'Fixture row for v-codes-ada.md',
      summary: expectedSummary,
      semantic_hash: computeSemanticHash(expectedSummary),
      local_semantic_hash: computeSemanticHash('Local fixture rule for ada'),
    });
    expect(snapshot.codes['V-SEC-08'].alias_id).toBe('V-SEC-14');
    expect(snapshot.mercure_version).toBe('9.99.0');
    expect(snapshot.source_version).toBe('9.99.0');
    expect(snapshot.source_files.length).toBe(8);
    expect(snapshot.synced_at).toBe(now.toISOString());
    expect(typeof snapshot.mercure_commit).toBe('string');
    expect(snapshot.mercure_commit).not.toBeNull();
  });

  test('stabilizeSnapshotTimestamp preserves synced_at when content is unchanged', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, { withGit: false });
    const first = buildMercureVcodeSnapshot(tmp, new Date('2026-09-07T00:00:00.000Z'));
    const outPath = path.join(tmp, 'snapshot.json');
    fs.writeFileSync(outPath, `${JSON.stringify(first, null, 2)}\n`);

    const second = buildMercureVcodeSnapshot(tmp, new Date('2026-10-01T12:00:00.000Z'));
    const stabilized = stabilizeSnapshotTimestamp(second, outPath);
    expect(stabilized.synced_at).toBe(first.synced_at);
    expect(JSON.stringify(stabilized)).toBe(JSON.stringify(first));
  });

  test('a non-git mercure root nulls mercure_commit rather than crashing the sync', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, { withGit: false });
    const snapshot = buildMercureVcodeSnapshot(tmp);
    expect(snapshot.mercure_commit).toBeNull();
    expect(snapshot.source_commit).toBeNull();
  });

  test('aborts when the references directory does not have exactly 8 v-codes-*.md files (a 9th file)', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, {
      fileNames: [
        'v-codes-ada.md',
        'v-codes-architecture.md',
        'v-codes-delegation.md',
        'v-codes-doc-gov.md',
        'v-codes-quality.md',
        'v-codes-security.md',
        'v-codes-testing.md',
        'v-codes-ux.md',
        'v-codes-new-domain.md',
      ],
    });
    expect(() => buildMercureVcodeSnapshot(tmp)).toThrow(/expected 8 v-codes-\*\.md files/);
  });

  test('aborts when a v-codes-*.md file has no parseable rows (a header shape change)', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp);
    const refsDir = path.join(tmp, 'mercure-plugin', 'rules', 'references');
    fs.writeFileSync(
      path.join(refsDir, 'v-codes-ada.md'),
      ['| Severity | ID | Description |', '|----------|----|-------------|', '| MEDIUM | V-FIXTURE-BAD | Reordered columns |'].join('\n'),
    );
    expect(() => buildMercureVcodeSnapshot(tmp)).toThrow(/no \| ID \| Severity \| Description \| rows found/);
  });

  test('rejects a git mercure root whose HEAD is not on a v* release tag', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, { withGit: true, tag: null, onOriginMain: true });
    expect(() => buildMercureVcodeSnapshot(tmp)).toThrow(/not on a v\* release tag/);
  });

  test('rejects a git mercure root whose HEAD is not an ancestor of origin/main', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, { withGit: true, tag: 'v9.99.0', onOriginMain: false });
    expect(() => buildMercureVcodeSnapshot(tmp)).toThrow(/not an ancestor of origin\/main/);
  });

  test('rejects a git mercure root with no origin/main ref', () => {
    const tmp = tempDir();
    writeFixtureRoot(tmp, { withGit: true, tag: 'v9.99.0', onOriginMain: true });
    execSync('git update-ref -d refs/remotes/origin/main', { cwd: tmp });
    expect(() => buildMercureVcodeSnapshot(tmp)).toThrow(/no refs\/remotes\/origin\/main ref/);
  });

  test('findUpstreamingCandidates excludes shared codes, alias targets, and internal plumbing prefixes', () => {
    const mercureCodes = { 'V-DRY-01': {}, 'V-SEC-08': {} };
    const blackholeCodes = ['V-DRY-01', 'V-SEC-14', 'V-WAVE-01', 'V-TEST-10', 'V-UNFALSIFIABLE-01', 'V-CTRLCHAR-01'];
    expect(findUpstreamingCandidates(mercureCodes, blackholeCodes)).toEqual([
      'V-CTRLCHAR-01',
      'V-TEST-10',
      'V-UNFALSIFIABLE-01',
    ]);
  });
});

describe('mercure-vcode-snapshot edges and command line', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const temp = (): string => {
    const dir = makeTempDir('mercure-snapshot-edge');
    dirs.push(dir);
    return dir;
  };

  test('a work tree with no commit cannot be verified', () => {
    const repo = temp();
    execSync('git init -q -b main', { cwd: repo });
    expect(() => resolveVerifiedMercureCommit(repo)).toThrow(`cannot resolve git HEAD in ${repo}`);
  });

  test('a references directory that is absent reports zero files', () => {
    expect(() => buildMercureVcodeSnapshot(temp())).toThrow('found 0: (none)');
  });

  const cli = (...args: string[]) => {
    const r = Bun.spawnSync(['bun', 'run', path.join(import.meta.dir, 'mercure-vcode-snapshot.ts'), ...args], { timeout: 60_000 });
    return { code: r.exitCode, stderr: r.stderr.toString() };
  };

  test('exits 2 without --mercure-root and 1 when the root is unusable', () => {
    expect(cli()).toEqual({ code: 2, stderr: 'Usage: bun run scripts/lib/mercure-vcode-snapshot.ts --mercure-root <path>\n' });
    const res = cli('--mercure-root', temp());
    expect(res.code).toBe(1);
    expect(res.stderr).toStartWith('mercure-vcode-snapshot: expected 8 v-codes-*.md files under ');
  });
});
