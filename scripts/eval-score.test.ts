import { describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './eval-score.ts';
import { INVENTORY_JSON_PATH, VCODES_PATH } from './lib/eval/enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, buildLock, lockPath, serializeLock } from './lib/eval/fixture-lock.ts';
import { SCORE_BASELINE_PATH } from './lib/eval/scorer.ts';
import { withTempDir } from './lib/test-fixtures.ts';

function captureCli(argv: string[]): { code: number; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(' '));
  });
  const errSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(' '));
  });
  try {
    const code = runCli(argv);
    return { code, stdout, stderr };
  } finally {
    logSpy.mockRestore();
    errSpy.mockRestore();
  }
}

function seedEvalRepo(repoRoot: string, opts: { staleReviewerLock?: boolean } = {}): void {
  const write = (rel: string, content: string) => {
    const abs = path.join(repoRoot, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf-8');
  };

  write(
    INVENTORY_JSON_PATH,
    JSON.stringify(
      {
        schema: 1,
        generatedBy: 'eval-score.test.ts',
        counts: { 'v-code': { rows: 0, proven: 0, exempt: 0, unmapped: 0 } },
        rows: [],
      },
      null,
      2,
    ),
  );
  write('src/agents/reviewer.md', '# Reviewer\n');
  write(VCODES_PATH, '# V-codes\n');

  const fxRel = `${DEFAULT_EVALS_REL}/clean/clean-sample`;
  write(
    `${fxRel}/meta.json`,
    JSON.stringify({ id: 'clean-sample', kind: 'clean', expected_vcodes: [] }, null, 2),
  );
  write(
    `${fxRel}/transcript.jsonl`,
    `${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: JSON.stringify({ status: 'complete', findings: [], loaded_modules: [] }),
    })}\n`,
  );

  const evalsRoot = path.join(repoRoot, DEFAULT_EVALS_REL);
  const lock = opts.staleReviewerLock
    ? { schema: 1 as const, alwaysOn: [], fixtures: {} }
    : buildLock(repoRoot, evalsRoot);
  fs.writeFileSync(lockPath(evalsRoot), serializeLock(lock), 'utf-8');
}

describe('eval-score CLI (#3656)', () => {
  it('rejects string values on boolean switches (--compare, --write-baseline, --json) with exit 2', () => {
    withTempDir('eval-score-bool-', (dir) => {
      seedEvalRepo(dir);
      const baselinePath = path.join(dir, SCORE_BASELINE_PATH);

      const writeRes = captureCli(['--write-baseline', 'true', '--repo-root', dir]);
      expect(writeRes.code).toBe(2);
      expect(writeRes.stderr.join('\n')).toContain('--write-baseline takes no value');
      expect(writeRes.stderr.join('\n')).toContain('Usage:');
      expect(fs.existsSync(baselinePath)).toBe(false);

      const writeFalseRes = captureCli(['--write-baseline', 'false', '--repo-root', dir]);
      expect(writeFalseRes.code).toBe(2);
      expect(writeFalseRes.stderr.join('\n')).toContain('--write-baseline takes no value');
      expect(fs.existsSync(baselinePath)).toBe(false);

      const jsonRes = captureCli(['--json', 'true', '--repo-root', dir]);
      expect(jsonRes.code).toBe(2);
      expect(jsonRes.stderr.join('\n')).toContain('--json takes no value');
      expect(jsonRes.stderr.join('\n')).toContain('Usage:');
      expect(jsonRes.stdout).toEqual([]);

      // Write a real baseline then introduce a regression so --compare would exit 1;
      // --compare true must exit 2 instead of silently bypassing the regression gate.
      expect(captureCli(['--write-baseline', '--repo-root', dir]).code).toBe(0);
      fs.writeFileSync(
        lockPath(path.join(dir, DEFAULT_EVALS_REL)),
        serializeLock({ schema: 1, alwaysOn: [], fixtures: {} }),
        'utf-8',
      );
      expect(captureCli(['--compare', '--repo-root', dir]).code).toBe(1);

      const compareRes = captureCli(['--compare', 'true', '--repo-root', dir]);
      expect(compareRes.code).toBe(2);
      expect(compareRes.stderr.join('\n')).toContain('--compare takes no value');
      expect(compareRes.stderr.join('\n')).toContain('Usage:');
      expect(compareRes.stdout).toEqual([]);
    });
  });

  it('reports (reviewer) and exits 1 on --write-baseline when only reviewer has a stale lock', () => {
    withTempDir('eval-score-stale-reviewer-', (dir) => {
      seedEvalRepo(dir, { staleReviewerLock: true });
      const baselinePath = path.join(dir, SCORE_BASELINE_PATH);

      const res = captureCli(['--write-baseline', '--repo-root', dir]);
      expect(res.code).toBe(1);
      expect(res.stderr.join('\n')).toContain(
        'Refusing to write baseline with failing assertions or stale locks (reviewer)',
      );
      expect(fs.existsSync(baselinePath)).toBe(false);
    });
  });

  it('rejects conflicting --write-baseline and --compare modes with exit 2', () => {
    withTempDir('eval-score-conflict-', (dir) => {
      seedEvalRepo(dir);
      const baselinePath = path.join(dir, SCORE_BASELINE_PATH);

      const res = captureCli(['--write-baseline', '--compare', '--repo-root', dir]);
      expect(res.code).toBe(2);
      expect(res.stderr.join('\n')).toContain('--write-baseline and --compare');
      expect(res.stderr.join('\n')).toContain('Usage:');
      expect(fs.existsSync(baselinePath)).toBe(false);
    });
  });

  it('rejects valueless or whitespace-only --repo-root with exit 2 without writing', () => {
    const liveBaseline = path.resolve(import.meta.dirname, '..', SCORE_BASELINE_PATH);
    const before = fs.existsSync(liveBaseline) ? fs.readFileSync(liveBaseline, 'utf-8') : null;

    for (const argv of [
      ['--repo-root'],
      ['--repo-root', '--json'],
      ['--write-baseline', '--repo-root'],
      ['--write-baseline', '--repo-root', ''],
      ['--write-baseline', '--repo-root', '   '],
    ]) {
      const res = captureCli(argv);
      expect(res.code).toBe(2);
      expect(res.stderr.join('\n')).toContain('--repo-root');
      expect(res.stderr.join('\n')).toContain('Usage:');
      expect(res.stdout).toEqual([]);
    }

    const after = fs.existsSync(liveBaseline) ? fs.readFileSync(liveBaseline, 'utf-8') : null;
    expect(after).toBe(before);
  });

  it('preserves unknown flag rejection and valid default, --json, --write-baseline, and --compare flows', () => {
    withTempDir('eval-score-valid-', (dir) => {
      seedEvalRepo(dir);
      const baselinePath = path.join(dir, SCORE_BASELINE_PATH);

      const unknownRes = captureCli(['--bogus', '--repo-root', dir]);
      expect(unknownRes.code).toBe(2);
      expect(unknownRes.stderr.join('\n')).toContain('Unknown flag(s): bogus');

      const summaryRes = captureCli(['--repo-root', dir]);
      expect(summaryRes.code).toBe(0);
      expect(summaryRes.stdout.join('\n')).toContain('Reviewer dimension');

      const jsonRes = captureCli(['--json', '--repo-root', dir]);
      expect(jsonRes.code).toBe(0);
      const parsed = JSON.parse(jsonRes.stdout.join('\n'));
      expect(parsed.reviewer.liveCoverage.staleLock).toBe(0);

      const missingCompare = captureCli(['--compare', '--repo-root', dir]);
      expect(missingCompare.code).toBe(2);
      expect(missingCompare.stderr.join('\n')).toContain('is missing');

      const writeRes = captureCli(['--write-baseline', '--repo-root', dir]);
      expect(writeRes.code).toBe(0);
      expect(fs.existsSync(baselinePath)).toBe(true);

      const compareOk = captureCli(['--compare', '--repo-root', dir]);
      expect(compareOk.code).toBe(0);

      // Stale lock after baseline write causes --compare to catch regression (exit 1)
      fs.writeFileSync(
        lockPath(path.join(dir, DEFAULT_EVALS_REL)),
        serializeLock({ schema: 1, alwaysOn: [], fixtures: {} }),
        'utf-8',
      );
      const compareRegressed = captureCli(['--compare', '--repo-root', dir]);
      expect(compareRegressed.code).toBe(1);
      expect(compareRegressed.stderr.join('\n')).toContain('regression: reviewer: liveCoverage.staleLock');
    });
  });
});
