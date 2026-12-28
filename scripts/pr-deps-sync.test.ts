import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, test } from 'bun:test';
import { bodyOnlyNotice, parseCliArgs, skippedNotice } from './pr-deps-sync.ts';

describe('bodyOnlyNotice', () => {
  test('names every issue whose forge has no native dependency feature', () => {
    expect(bodyOnlyNotice([{ issue: 4, native: false }, { issue: 7, native: true }, { issue: 9, native: false }])).toBe(
      'no native dependency feature (HTTP 404/410) for #4, #9: their edges are PR-body lines',
    );
  });

  test('says nothing when every row is native', () => {
    expect(bodyOnlyNotice([{ issue: 4, native: true }])).toBeNull();
    expect(bodyOnlyNotice([])).toBeNull();
  });
});

describe('bodyOnlyNotice for issues with no PR yet', () => {
  test('names a pre-PR issue apart: its edges are not mirrored, not PR-body lines', () => {
    expect(bodyOnlyNotice([{ issue: 4, native: false, pr: 104 }, { issue: 6, native: false, pr: null }])).toBe(
      'no native dependency feature (HTTP 404/410) for #4: their edges are PR-body lines; no native dependency feature (HTTP 404/410) for #6: no PR yet, so their edges are not mirrored',
    );
  });
});

describe('skippedNotice', () => {
  test('one line per skipped row, naming the kind, the issue and the reason', () => {
    expect(
      skippedNotice([
        { kind: 'pre-pr-dependency', issue: 6, reason: 'unsupported: gitlab has no pre-PR native edge' },
        { kind: 'sub-issues', reason: 'unsupported: gitea has no native sub-issues' },
      ]),
    ).toBe('skipped pre-pr-dependency #6: unsupported: gitlab has no pre-PR native edge\nskipped sub-issues: unsupported: gitea has no native sub-issues');
  });

  test('is null when nothing was skipped', () => {
    expect(skippedNotice([])).toBeNull();
  });
});

describe('parseCliArgs', () => {
  test('accepts dry-run with --campaign-dir only', () => {
    expect(parseCliArgs(['--campaign-dir', '.blackhole'])).toEqual({
      dir: '.blackhole',
      apply: false,
      out: null,
    });
  });

  test('accepts --apply paired with a non-empty --out path', () => {
    expect(parseCliArgs(['--campaign-dir', '.blackhole', '--apply', '--out', '.blackhole/queue.json.tmp'])).toEqual({
      dir: '.blackhole',
      apply: true,
      out: '.blackhole/queue.json.tmp',
    });
  });

  test('rejects unknown flags such as misspelled --aply', () => {
    expect(parseCliArgs(['--campaign-dir', '.blackhole', '--aply', '--out', '.blackhole/queue.json.tmp'])).toEqual({
      error: 'Unknown flag(s): --aply',
    });
  });

  test('rejects --apply given a value', () => {
    expect(parseCliArgs(['--campaign-dir', '.blackhole', '--apply', 'true', '--out', '.blackhole/queue.json.tmp'])).toEqual({
      error: '--apply takes no value',
    });
  });

  test('rejects missing --campaign-dir with bare usage', () => {
    expect(parseCliArgs([])).toEqual({ error: null });
  });

  test.each([
    [['--campaign-dir']],
    [['--campaign-dir', '']],
    [['--campaign-dir', '   ']],
    [['--campaign-dir', '--apply']],
  ] as [string[]][])('rejects valueless or empty --campaign-dir %j', (argv) => {
    const res = parseCliArgs(argv);
    expect('error' in res).toBe(true);
    if ('error' in res) expect(res.error).toContain('--campaign-dir');
  });

  test('rejects --apply without --out with bare usage', () => {
    expect(parseCliArgs(['--campaign-dir', '.blackhole', '--apply'])).toEqual({ error: null });
  });

  test.each([
    [['--campaign-dir', '.blackhole', '--out'], '--out'],
    [['--campaign-dir', '.blackhole', '--out', ''], '--out'],
    [['--campaign-dir', '.blackhole', '--out', '   '], '--out'],
    [['--campaign-dir', '.blackhole', '--out', '.blackhole/queue.json.tmp'], '--out requires --apply'],
    [['--campaign-dir', '.blackhole', '--apply', '--out'], '--out'],
    [['--campaign-dir', '.blackhole', '--out', '--apply'], '--out'],
    [['--campaign-dir', '.blackhole', '--apply', '--out', ''], '--out'],
    [['--campaign-dir', '.blackhole', '--apply', '--out', '   '], '--out'],
  ] as [string[], string][])('rejects invalid --apply/--out combination %j', (argv, expected) => {
    const res = parseCliArgs(argv);
    expect('error' in res).toBe(true);
    if ('error' in res) expect(res.error).toContain(expected);
  });
});

describe('pr-deps-sync CLI usage validation (#3691)', () => {
  const cli = path.join(import.meta.dir, 'pr-deps-sync.ts');

  const withCampaignFixture = (fn: (campaignDir: string, outPath: string) => void) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-deps-sync-cli-'));
    try {
      const campaignDir = path.join(tmp, '.blackhole');
      fs.mkdirSync(campaignDir);
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'o/r', forge: 'github' }));
      fs.writeFileSync(path.join(campaignDir, 'queue.json'), JSON.stringify({ issues: {} }));
      fn(campaignDir, path.join(tmp, 'queue.json.tmp'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  test('unknown flag (--aply) exits 2 with usage and does not write --out', () => {
    withCampaignFixture((campaignDir, outPath) => {
      const r = Bun.spawnSync(['bun', cli, '--campaign-dir', campaignDir, '--aply', '--out', outPath], {
        stderr: 'pipe',
        stdout: 'pipe',
      });
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
      expect(r.stderr.toString()).toContain('Unknown flag(s): --aply');
      expect(r.stderr.toString()).toContain('Usage:');
      expect(fs.existsSync(outPath)).toBe(false);
    });
  });

  test('valueless --out without --apply exits 2 with usage', () => {
    withCampaignFixture((campaignDir) => {
      const r = Bun.spawnSync(['bun', cli, '--campaign-dir', campaignDir, '--out'], {
        stderr: 'pipe',
        stdout: 'pipe',
      });
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
      expect(r.stderr.toString()).toContain('Invalid --out:');
      expect(r.stderr.toString()).toContain('Usage:');
    });
  });

  test('--out <path> without --apply exits 2 with usage and does not create <path>', () => {
    withCampaignFixture((campaignDir, outPath) => {
      const r = Bun.spawnSync(['bun', cli, '--campaign-dir', campaignDir, '--out', outPath], {
        stderr: 'pipe',
        stdout: 'pipe',
      });
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
      expect(r.stderr.toString()).toContain('--out requires --apply');
      expect(r.stderr.toString()).toContain('Usage:');
      expect(fs.existsSync(outPath)).toBe(false);
    });
  });

  test('missing --campaign-dir exits 2 with bare usage', () => {
    const r = Bun.spawnSync(['bun', cli], { stderr: 'pipe', stdout: 'pipe' });
    expect(r.exitCode).toBe(2);
    expect(r.stdout.toString()).toBe('');
    expect(r.stderr.toString()).toBe('Usage: bun run scripts/pr-deps-sync.ts --campaign-dir <.blackhole> [--apply --out <queue.json.tmp>]\n');
  });

  test.each([
    [['--campaign-dir'], 'Invalid --campaign-dir:'],
    [['--campaign-dir', ''], 'Invalid --campaign-dir:'],
    [['--campaign-dir', '   '], 'Invalid --campaign-dir:'],
  ] as [string[], string][])('invalid --campaign-dir %j exits 2 with usage', (args, expected) => {
    const r = Bun.spawnSync(['bun', cli, ...args], { stderr: 'pipe', stdout: 'pipe' });
    expect(r.exitCode).toBe(2);
    expect(r.stdout.toString()).toBe('');
    expect(r.stderr.toString()).toContain(expected);
    expect(r.stderr.toString()).toContain('Usage:');
  });

  test('--apply without --out exits 2 with bare usage', () => {
    withCampaignFixture((campaignDir) => {
      const r = Bun.spawnSync(['bun', cli, '--campaign-dir', campaignDir, '--apply'], {
        stderr: 'pipe',
        stdout: 'pipe',
      });
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
      expect(r.stderr.toString()).toBe('Usage: bun run scripts/pr-deps-sync.ts --campaign-dir <.blackhole> [--apply --out <queue.json.tmp>]\n');
    });
  });

  test.each([
    [['--apply', '--out'], 'Invalid --out:'],
    [['--out', '--apply'], 'Invalid --out:'],
    [['--apply', '--out', ''], 'Invalid --out:'],
    [['--apply', '--out', '   '], 'Invalid --out:'],
    [['--apply', 'true'], '--apply takes no value'],
  ] as [string[], string][])('invalid --apply/--out flags %j exit 2 with usage', (tail, expected) => {
    withCampaignFixture((campaignDir) => {
      const r = Bun.spawnSync(['bun', cli, '--campaign-dir', campaignDir, ...tail], {
        stderr: 'pipe',
        stdout: 'pipe',
      });
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
      expect(r.stderr.toString()).toContain(expected);
      expect(r.stderr.toString()).toContain('Usage:');
    });
  });
});
