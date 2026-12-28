import { describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { runCli } from './eval-replay.ts';
import { INVENTORY_JSON_PATH } from './lib/eval/enforcement-inventory.ts';
import { DEFAULT_EVALS_REL } from './lib/eval/fixture-lock.ts';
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

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function seedReplayRepo(
  repoRoot: string,
  evalsRoot: string = path.join(repoRoot, DEFAULT_EVALS_REL),
  opts: { failFixture?: boolean } = {},
): void {
  writeFile(
    repoRoot,
    INVENTORY_JSON_PATH,
    JSON.stringify(
      {
        schema: 1,
        generatedBy: 'eval-replay.test.ts',
        counts: { 'v-code': { rows: 1, proven: 1, exempt: 0, unmapped: 0 } },
        rows: [{ id: 'V-SEC-01', severity: 'BLOCK' }],
      },
      null,
      2,
    ),
  );

  const fxDir = path.join(evalsRoot, opts.failFixture ? 'incidents/sec-miss' : 'clean/clean-sample');
  fs.mkdirSync(fxDir, { recursive: true });
  fs.writeFileSync(
    path.join(fxDir, 'meta.json'),
    JSON.stringify(
      opts.failFixture
        ? { id: 'sec-miss', kind: 'incident', expected_vcodes: ['V-SEC-01'] }
        : { id: 'clean-sample', kind: 'clean', expected_vcodes: [] },
      null,
      2,
    ),
    'utf-8',
  );
  fs.writeFileSync(
    path.join(fxDir, 'transcript.jsonl'),
    `${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: JSON.stringify({ status: 'complete', findings: [], loaded_modules: [] }),
    })}\n`,
    'utf-8',
  );
}

describe('eval-replay CLI (#3778)', () => {
  it('rejects unknown flags with exit 2 and usage', () => {
    const res = captureCli(['--bogus']);
    expect(res.code).toBe(2);
    expect(res.stderr.join('\n')).toContain('Unknown flag(s): bogus');
    expect(res.stderr.join('\n')).toContain('Usage: bun run eval:replay');
    expect(res.stdout).toEqual([]);
  });

  it.each<[string, string[]]>([
    ['--json true', ['--json', 'true']],
    ['--json false', ['--json', 'false']],
    ['--json empty string', ['--json', '']],
  ])('rejects valued %s with exit 2 and usage', (_label, argv) => {
    const res = captureCli(argv);
    expect(res.code).toBe(2);
    expect(res.stderr.join('\n')).toContain('--json takes no value');
    expect(res.stderr.join('\n')).toContain('Usage: bun run eval:replay');
    expect(res.stdout).toEqual([]);
  });

  it.each<[string, string[], string]>([
    ['valueless --repo-root', ['--repo-root'], '--repo-root requires a non-empty value'],
    ['valueless --repo-root before --json', ['--repo-root', '--json'], '--repo-root requires a non-empty value'],
    ['empty --repo-root', ['--repo-root', ''], '--repo-root requires a non-empty value'],
    ['whitespace --repo-root', ['--repo-root', '   '], '--repo-root requires a non-empty value'],
    ['valueless --evals-root', ['--evals-root'], '--evals-root requires a non-empty value'],
    ['valueless --evals-root before --json', ['--evals-root', '--json'], '--evals-root requires a non-empty value'],
    ['empty --evals-root', ['--evals-root', ''], '--evals-root requires a non-empty value'],
    ['whitespace --evals-root', ['--evals-root', '   '], '--evals-root requires a non-empty value'],
  ])('rejects %s with exit 2 and usage', (_label, argv, expectedError) => {
    const res = captureCli(argv);
    expect(res.code).toBe(2);
    expect(res.stderr.join('\n')).toContain(expectedError);
    expect(res.stderr.join('\n')).toContain('Usage: bun run eval:replay');
    expect(res.stdout).toEqual([]);
  });

  it('preserves valid default text and --json output with --repo-root', () => {
    withTempDir('bh-eval-replay-cli-', (dir) => {
      seedReplayRepo(dir);

      const textRes = captureCli(['--repo-root', dir]);
      expect(textRes.code).toBe(0);
      expect(textRes.stderr).toEqual([]);
      expect(textRes.stdout.join('\n')).toContain('reviewer/clean-sample');
      expect(textRes.stdout.join('\n')).toContain('Offline replay: 1/1 fixtures passed');

      const jsonRes = captureCli(['--repo-root', dir, '--json']);
      expect(jsonRes.code).toBe(0);
      expect(jsonRes.stderr).toEqual([]);
      const parsed = JSON.parse(jsonRes.stdout.join('\n'));
      expect(parsed.ok).toBe(true);
      expect(parsed.reviewers).toHaveLength(1);
      expect(parsed.reviewers[0].id).toBe('clean-sample');
    });
  });

  it('supports explicit --evals-root and returns exit 1 on failing replay in text and --json modes', () => {
    withTempDir('bh-eval-replay-custom-', (dir) => {
      const customEvalsRoot = path.join(dir, 'custom-evals');
      seedReplayRepo(dir, customEvalsRoot, { failFixture: true });

      const textRes = captureCli(['--repo-root', dir, '--evals-root', customEvalsRoot]);
      expect(textRes.code).toBe(1);
      expect(textRes.stdout.join('\n')).toContain('reviewer/sec-miss');
      expect(textRes.stdout.join('\n')).toContain('missing: V-SEC-01');
      expect(textRes.stdout.join('\n')).toContain('Offline replay: 0/1 fixtures passed');

      const jsonRes = captureCli(['--repo-root', dir, '--evals-root', customEvalsRoot, '--json']);
      expect(jsonRes.code).toBe(1);
      const parsed = JSON.parse(jsonRes.stdout.join('\n'));
      expect(parsed.ok).toBe(false);
      expect(parsed.reviewers[0].missing).toEqual(['V-SEC-01']);
    });
  });
});
