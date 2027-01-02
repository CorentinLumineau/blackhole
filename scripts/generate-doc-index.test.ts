import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { checkAllDocIndexes, checkDocIndexContent, parseCliMode, writeAllDocIndexes } from './generate-doc-index.ts';
import { MERCURE_CONTRACT_RELATIVE_PATH, defaultMercureContractPaths } from './lib/doc-contract.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');

// Spawns the CLI against the live tree, so only the read-only `--check` mode is ever run here.
describe('generate-doc-index --check — own-tree contract resolution', () => {
  test('an installed mercure contract does not change the archive rule', () => {
    withTempDir('generate-doc-index-mercure', (configDir) => {
      const contract = path.join(configDir, 'mercure', MERCURE_CONTRACT_RELATIVE_PATH);
      fs.mkdirSync(path.dirname(contract), { recursive: true });
      fs.writeFileSync(contract, JSON.stringify({ schema_version: 1, archive: { segment: 'plans', legacy_prefixes: [] } }));
      fs.mkdirSync(path.join(configDir, 'plugins'));
      const installed = { plugins: { 'mercure@mercure': [{ installPath: path.join(configDir, 'mercure'), version: '1.0.0' }] } };
      fs.writeFileSync(path.join(configDir, 'plugins', 'installed_plugins.json'), JSON.stringify(installed));
      const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
      // Guards against a vacuous pass: the fixture must be where default resolution looks.
      expect(defaultMercureContractPaths(REPO_ROOT, env)).toContain(contract);

      const run = Bun.spawnSync([process.execPath, 'run', 'scripts/generate-doc-index.ts', '--check'], { cwd: REPO_ROOT, env });

      expect(run.stdout.toString()).toContain('generate-doc-index --check: OK');
      expect(run.exitCode).toBe(0);
    });
  });
});

describe('checkDocIndexContent — title block check (#3240)', () => {
  const ROW = '| audits/foo.md | An audit doc | audit | current | on release |';
  const BLACKHOLE_HEADER =
    '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|';

  test('passes on a blackhole-generated index with a title block', () => {
    expect(checkDocIndexContent(`# Documentation Index\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
  });

  test('fails on a blackhole-generated index without a title line', () => {
    expect(checkDocIndexContent(`${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({
      ok: false,
      reason: 'missing-title',
    });
  });

  test('fails on a blackhole-generated index whose heading has no blank line', () => {
    expect(checkDocIndexContent(`# Documentation Index\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({
      ok: false,
      reason: 'missing-title',
    });
  });

  test('leaves a foreign index without a title line alone', () => {
    const foreignHeader = '| Path | Summary | Type | Status | Review trigger |\n|------|---------|------|--------|----------------|';
    expect(checkDocIndexContent(`${foreignHeader}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`Hand-written intro.\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`# Docs\n## Subtitle\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`\n# Custom Index\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
    expect(checkDocIndexContent(`#tag intro\n\n${BLACKHOLE_HEADER}\n${ROW}\n`, ROW)).toEqual({ ok: true });
  });

  test('fails with row-mismatch on a double-header corrupted index', () => {
    const corrupted = `${BLACKHOLE_HEADER}\n${BLACKHOLE_HEADER}\n${ROW}\n`;
    expect(checkDocIndexContent(corrupted, ROW)).toMatchObject({ ok: false, reason: 'row-mismatch' });
  });
});

describe('parseCliMode — CLI flag validation (#3671)', () => {
  const throwOnError = (message: string): never => {
    throw new Error(message);
  };

  test('resolves valid modes', () => {
    expect(parseCliMode([], throwOnError)).toBe('print');
    expect(parseCliMode(['--check'], throwOnError)).toBe('check');
    expect(parseCliMode(['--write'], throwOnError)).toBe('write');
    expect(parseCliMode(['--check', '--check'], throwOnError)).toBe('check');
  });

  test('rejects unknown flags including misspelled --check', () => {
    expect(() => parseCliMode(['--chekc'], throwOnError)).toThrow('unknown flag(s): --chekc');
    expect(() => parseCliMode(['--check', '--unknown'], throwOnError)).toThrow('unknown flag(s): --unknown');
    expect(() => parseCliMode(['--check=true'], throwOnError)).toThrow('unknown flag(s): --check=true');
  });

  test('rejects values attached to boolean switches', () => {
    expect(() => parseCliMode(['--check', 'false'], throwOnError)).toThrow('--check takes no value');
    expect(() => parseCliMode(['--write', 'foo'], throwOnError)).toThrow('--write takes no value');
    expect(() => parseCliMode(['--check', ''], throwOnError)).toThrow('--check takes no value');
  });

  test('rejects unexpected positional, short, and -- arguments', () => {
    expect(() => parseCliMode(['foo'], throwOnError)).toThrow('unexpected argument: foo');
    expect(() => parseCliMode(['-c'], throwOnError)).toThrow('unexpected argument: -c');
    expect(() => parseCliMode(['--'], throwOnError)).toThrow('unexpected argument: --');
    expect(() => parseCliMode(['--check', '--'], throwOnError)).toThrow('unexpected argument: --');
    expect(() => parseCliMode(['--', '--check'], throwOnError)).toThrow('unexpected argument: --');
    expect(() => parseCliMode(['foo', '--check'], throwOnError)).toThrow('unexpected argument: foo');
    expect(() => parseCliMode(['--check', 'false', '--check'], throwOnError)).toThrow('--check takes no value');
  });

  test('rejects mutually exclusive --check and --write', () => {
    expect(() => parseCliMode(['--check', '--write'], throwOnError)).toThrow('--check and --write cannot be combined');
    expect(() => parseCliMode(['--write', '--check'], throwOnError)).toThrow('--check and --write cannot be combined');
  });
});

describe('generate-doc-index CLI — exit 2 on invalid flags (#3671)', () => {
  const runCli = (args: string[]) =>
    Bun.spawnSync([process.execPath, 'run', 'scripts/generate-doc-index.ts', ...args], { cwd: REPO_ROOT });

  test('exits 2 with usage on stderr for misspelled --check without printing index', () => {
    const run = runCli(['--chekc']);
    expect(run.exitCode).toBe(2);
    expect(run.stdout.toString()).toBe('');
    expect(run.stderr.toString()).toContain('unknown flag(s): --chekc');
    expect(run.stderr.toString()).toContain('Usage: bun run scripts/generate-doc-index.ts [--check | --write]');
  });

  test('exits 2 on mutually exclusive --check --write', () => {
    const run = runCli(['--check', '--write']);
    expect(run.exitCode).toBe(2);
    expect(run.stdout.toString()).toBe('');
    expect(run.stderr.toString()).toContain('--check and --write cannot be combined');
    expect(run.stderr.toString()).toContain('Usage: bun run scripts/generate-doc-index.ts [--check | --write]');
  });

  test('exits 2 when a value is passed to --check or --write', () => {
    for (const [args, expected] of [
      [['--check', 'false'], '--check takes no value'],
      [['--write', 'foo'], '--write takes no value'],
    ] as const) {
      const run = runCli([...args]);
      expect(run.exitCode).toBe(2);
      expect(run.stdout.toString()).toBe('');
      expect(run.stderr.toString()).toContain(expected);
      expect(run.stderr.toString()).toContain('Usage: bun run scripts/generate-doc-index.ts [--check | --write]');
    }
  });

  test('exits 2 on positional, short flag, or -- terminator', () => {
    // Bun consumes a single leading `--` itself, so pass `-- --` and `--check --` to deliver `--` to process.argv.
    for (const args of [['positional'], ['-c'], ['--', '--'], ['--check', '--']]) {
      const run = runCli(args);
      expect(run.exitCode).toBe(2);
      expect(run.stdout.toString()).toBe('');
      expect(run.stderr.toString()).toContain('unexpected argument:');
      expect(run.stderr.toString()).toContain('Usage: bun run scripts/generate-doc-index.ts [--check | --write]');
    }
  });

  test('default invocation with no flags prints index table and exits 0', () => {
    const run = runCli([]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr.toString()).toBe('');
    expect(run.stdout.toString()).toContain('| path | summary | type | status | review_trigger |');
  });
});

describe('writeAllDocIndexes & checkAllDocIndexes (#4047)', () => {
  const writeDoc = (dir: string, rel: string, type: string, summary: string) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(
      abs,
      `---\ntype: ${type}\nsummary: ${JSON.stringify(summary)}\nstatus: current\nreview_trigger: "on release"\n---\n\n# Doc\n`,
    );
  };

  test('writes root, plans/INDEX.md, and reviews/INDEX.md and passes check when synchronized', () => {
    withTempDir('generate-doc-index-split', (docsDir) => {
      writeDoc(docsDir, 'audits/a.md', 'audit', 'Audit A');
      writeDoc(docsDir, 'plans/plan-a.md', 'plan', 'Plan A');
      writeDoc(docsDir, 'reviews/review-a.md', 'review', 'Review A');

      const written = writeAllDocIndexes(docsDir);
      expect(written).toEqual(['documentation/plans/INDEX.md', 'documentation/reviews/INDEX.md', 'documentation/INDEX.md']);
      expect(checkAllDocIndexes(docsDir)).toEqual({
        ok: true,
        checked: ['documentation/INDEX.md', 'documentation/plans/INDEX.md', 'documentation/reviews/INDEX.md'],
      });
      expect(fs.readFileSync(path.join(docsDir, 'INDEX.md'), 'utf-8')).toContain('| plans/INDEX.md |');
      expect(fs.readFileSync(path.join(docsDir, 'INDEX.md'), 'utf-8')).not.toContain('plan-a.md');
    });
  });

  test('fails check naming the exact stale subfolder index when a plan or review changes', () => {
    withTempDir('generate-doc-index-stale', (docsDir) => {
      writeDoc(docsDir, 'audits/a.md', 'audit', 'Audit A');
      writeDoc(docsDir, 'plans/plan-a.md', 'plan', 'Plan A');
      writeDoc(docsDir, 'reviews/review-a.md', 'review', 'Review A');
      writeAllDocIndexes(docsDir);

      writeDoc(docsDir, 'plans/plan-b.md', 'plan', 'Plan B');
      const planFail = checkAllDocIndexes(docsDir);
      expect(planFail.ok).toBe(false);
      if (!planFail.ok) expect(planFail.failures.map((f) => f.repoPath)).toEqual(['documentation/plans/INDEX.md']);

      writeAllDocIndexes(docsDir);
      writeDoc(docsDir, 'reviews/review-a.md', 'review', 'Updated Review A');
      const reviewFail = checkAllDocIndexes(docsDir);
      expect(reviewFail.ok).toBe(false);
      if (!reviewFail.ok) expect(reviewFail.failures.map((f) => f.repoPath)).toEqual(['documentation/reviews/INDEX.md']);
    });
  });

  test.each([
    ['conflict markers after the table', '<<<<<<< HEAD\n'],
    ['a hand-written line', 'Hand-written note.\n'],
  ])('fails check on a damaged plans/INDEX.md: %s', (_label, addition) => {
    withTempDir('generate-doc-index-damaged-sub', (docsDir) => {
      writeDoc(docsDir, 'plans/plan-a.md', 'plan', 'Plan A');
      writeAllDocIndexes(docsDir);
      fs.appendFileSync(path.join(docsDir, 'plans/INDEX.md'), addition);

      const fail = checkAllDocIndexes(docsDir);
      expect(fail).toEqual({ ok: false, failures: [{ repoPath: 'documentation/plans/INDEX.md', result: { ok: false, reason: 'damaged' } }] });
    });
  });

  test('deleting plans/INDEX.md fails check on documentation/INDEX.md (no blind spot)', () => {
    withTempDir('generate-doc-index-deleted-sub', (docsDir) => {
      writeDoc(docsDir, 'plans/plan-a.md', 'plan', 'Plan A');
      writeAllDocIndexes(docsDir);
      fs.unlinkSync(path.join(docsDir, 'plans/INDEX.md'));

      const fail = checkAllDocIndexes(docsDir);
      expect(fail.ok).toBe(false);
      if (!fail.ok) expect(fail.failures.map((f) => f.repoPath)).toEqual(['documentation/INDEX.md']);
    });
  });
});
