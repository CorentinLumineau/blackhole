import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as path from 'path';
import { main, parseCliArgs, reportPolicy, type GitRunner } from './release-policy.ts';

const SCRIPT = path.join(import.meta.dir, 'release-policy.ts');
const runCli = (args: string[]) => spawnSync('bun', ['run', SCRIPT, ...args], { encoding: 'utf-8' });
const parseOrThrow = (argv: string[]) =>
  parseCliArgs(argv, (message) => {
    throw new Error(message);
  });

const VERIFIED_SHA = 'f'.repeat(40);
const STALE_SHA = 'e'.repeat(40);
const UNVERIFIED_COMMIT = 'd'.repeat(40);
const VERIFIED_COMMIT = 'c'.repeat(40);
const NOW = new Date('2026-11-26T12:00:00Z');

function fakeGit(log: string, tagDate = '2026-11-20T00:00:00Z'): GitRunner {
  return (args) => {
    if (args[0] === 'tag') return 'v0.36.0\nv0.35.0';
    if (args[0] === 'merge-base') {
      if (args[2] === STALE_SHA || args[2] === UNVERIFIED_COMMIT) throw new Error('not an ancestor');
      return '';
    }
    if (args[0] === 'log' && args.includes('-1')) return tagDate;
    if (args[0] === 'log') {
      expect(args).toContain('v0.36.0..HEAD');
      return log;
    }
    throw new Error(`unexpected git ${args.join(' ')}`);
  };
}

describe('reportPolicy', () => {
  test('reports the class, reason and next version when a cut is due', () => {
    const log = `\x1e${'a'.repeat(40)}\x1f2026-11-24T00:00:00Z\x1ffeat(x): y (#7)\x1f\x1f\n\nskills/a.md\n`;
    const report = reportPolicy(fakeGit(log), '0.36.0', NOW, false, VERIFIED_SHA);
    expect(report).toMatchObject({ class: 'age', cut: true, tag: 'v0.36.0', nextVersion: '0.37.0', pending: 1 });
    expect(report.reason.length).toBeGreaterThan(0);
  });

  test('reports no cut and no next version for an empty range', () => {
    expect(reportPolicy(fakeGit(''), '0.36.0', NOW, false, VERIFIED_SHA)).toMatchObject({ class: 'none', cut: false, nextVersion: null });
  });

  test('fails closed without a verified SHA: nothing but force cuts', () => {
    const log = `\x1e${'a'.repeat(40)}\x1f2026-11-24T00:00:00Z\x1ffeat(x): y (#7)\x1f\x1f\n\nskills/a.md\n`;
    const report = reportPolicy(fakeGit(log), '0.36.0', NOW);
    expect(report).toMatchObject({ class: 'none', cut: false, nextVersion: null });
    expect(report.reason).toContain('verified');
    expect(reportPolicy(fakeGit(log), '0.36.0', NOW, true)).toMatchObject({ class: 'force', cut: true });
  });

  test('a verified SHA that is not an ancestor of the tip blocks the cut', () => {
    const log = `\x1e${'a'.repeat(40)}\x1f2026-11-24T00:00:00Z\x1ffeat(x): y (#7)\x1f\x1f\n\nskills/a.md\n`;
    expect(reportPolicy(fakeGit(log), '0.36.0', NOW, false, STALE_SHA)).toMatchObject({ class: 'none', cut: false });
  });

  test('an immediate commit that is not an ancestor of the verified SHA does not cut', () => {
    const fresh = new Date('2026-11-26T10:00:00Z').toISOString();
    const log = `\x1e${UNVERIFIED_COMMIT}\x1f${fresh}\x1ffix(x): y (#8)\x1fRelease: immediate\x1f\n\nskills/a.md\n`;
    const report = reportPolicy(fakeGit(log, '2026-11-26T00:00:00Z'), '0.36.0', NOW, false, VERIFIED_SHA);
    expect(report).toMatchObject({ class: 'none', cut: false });
  });

  test('an immediate commit that is an ancestor of the verified SHA cuts at once', () => {
    const fresh = new Date('2026-11-26T10:00:00Z').toISOString();
    const log = `\x1e${VERIFIED_COMMIT}\x1f${fresh}\x1ffix(x): y (#8)\x1fRelease: immediate\x1f\n\nskills/a.md\n`;
    const report = reportPolicy(fakeGit(log, '2026-11-26T00:00:00Z'), '0.36.0', NOW, false, VERIFIED_SHA);
    expect(report).toMatchObject({ class: 'immediate', cut: true });
  });
});

describe('parseCliArgs', () => {
  test('parses defaults and valid flag combinations', () => {
    expect(parseOrThrow([])).toEqual({ force: false, json: false, verifiedSha: null });
    expect(parseOrThrow(['--force'])).toEqual({ force: true, json: false, verifiedSha: null });
    expect(parseOrThrow(['--json'])).toEqual({ force: false, json: true, verifiedSha: null });
    expect(parseOrThrow(['--verified-sha', VERIFIED_SHA])).toEqual({
      force: false,
      json: false,
      verifiedSha: VERIFIED_SHA,
    });
    expect(parseOrThrow(['--force', '--json', '--verified-sha', `  ${VERIFIED_SHA}  `])).toEqual({
      force: true,
      json: true,
      verifiedSha: VERIFIED_SHA,
    });
  });

  test('rejects boolean flags given a value (e.g. --force false, --json false)', () => {
    expect(() => parseOrThrow(['--force', 'false'])).toThrow('--force takes no value');
    expect(() => parseOrThrow(['--force', 'true', '--json'])).toThrow('--force takes no value');
    expect(() => parseOrThrow(['--json', 'false'])).toThrow('--json takes no value');
    expect(() => parseOrThrow(['--force', 'false', '--force'])).toThrow('unexpected argument: false');
  });

  test('rejects missing, flag-swallowing, empty, whitespace, or dash-prefixed --verified-sha', () => {
    expect(() => parseOrThrow(['--verified-sha'])).toThrow('--verified-sha requires a non-empty value');
    expect(() => parseOrThrow(['--verified-sha', '--json'])).toThrow('--verified-sha requires a non-empty value');
    expect(() => parseOrThrow(['--verified-sha', '--force'])).toThrow('--verified-sha requires a non-empty value');
    expect(() => parseOrThrow(['--verified-sha', ''])).toThrow('--verified-sha requires a non-empty value');
    expect(() => parseOrThrow(['--verified-sha', '   '])).toThrow('--verified-sha requires a non-empty value');
    expect(() => parseOrThrow(['--verified-sha', '--verified-sha', VERIFIED_SHA])).toThrow(
      '--verified-sha requires a non-empty value',
    );
    expect(() => parseOrThrow(['--verified-sha', '-j'])).toThrow('--verified-sha must be a commit SHA');
  });

  test('rejects unknown flags and stray positional tokens', () => {
    expect(() => parseOrThrow(['--forse'])).toThrow('unknown flag(s): --forse');
    expect(() => parseOrThrow(['--verifed-sha', VERIFIED_SHA])).toThrow('unknown flag(s): --verifed-sha');
    expect(() => parseOrThrow(['--jsn'])).toThrow('unknown flag(s): --jsn');
    expect(() => parseOrThrow(['extra'])).toThrow('unexpected argument: extra');
    expect(() => parseOrThrow(['-f'])).toThrow('unexpected argument: -f');
    expect(() => parseOrThrow(['--', '--forse'])).toThrow('unexpected argument: --');
    expect(() => parseOrThrow(['--verified-sha', VERIFIED_SHA, 'extra'])).toThrow('unexpected argument: extra');
  });
});

describe('release-policy CLI', () => {
  test('importing scripts/release-policy.ts exports main with no import-time side effects', () => {
    expect(typeof main).toBe('function');
  });

  test('exits 2 on --force false --json instead of forcing a cut', () => {
    const res = runCli(['--force', 'false', '--json']);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('--force takes no value');
    expect(res.stderr).toContain('Usage:');
  });

  test('exits 2 on --verified-sha --json instead of swallowing --json as a SHA', () => {
    const res = runCli(['--verified-sha', '--json']);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('--verified-sha requires a non-empty value');
  });

  test('exits 2 on trailing/empty/whitespace --verified-sha, --json value, unknown flags, and stray tokens', () => {
    const cases: Array<[string[], string]> = [
      [['--verified-sha'], '--verified-sha requires a non-empty value'],
      [['--verified-sha', ''], '--verified-sha requires a non-empty value'],
      [['--verified-sha', '   '], '--verified-sha requires a non-empty value'],
      [['--verified-sha', '-f'], '--verified-sha must be a commit SHA'],
      [['--json', 'false'], '--json takes no value'],
      [['--forse'], 'unknown flag(s): --forse'],
      [['--verifed-sha', VERIFIED_SHA], 'unknown flag(s): --verifed-sha'],
      [['--jsn'], 'unknown flag(s): --jsn'],
      [['stray'], 'unexpected argument: stray'],
      [['--force', '--', '--forse'], 'unexpected argument: --'],
    ];

    for (const [args, expectedStderr] of cases) {
      const res = runCli(args);
      expect(res.status).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain(expectedStderr);
    }
  });

  test('exits 0 with valid JSON output on --json and human output without --json', () => {
    const jsonRes = runCli(['--json']);
    expect(jsonRes.status).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as Record<string, unknown>;
    expect(typeof parsed.class).toBe('string');
    expect(typeof parsed.cut).toBe('boolean');
    expect(typeof parsed.reason).toBe('string');

    const humanRes = runCli([]);
    expect(humanRes.status).toBe(0);
    expect(humanRes.stdout.trim()).toMatch(/^[a-z]+: .+ \((?:cut|no cut)\)$/);
  });
});
