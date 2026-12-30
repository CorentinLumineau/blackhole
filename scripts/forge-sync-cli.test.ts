import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { parseCliArgs } from './forge-sync.ts';
import { makeTempDir } from './lib/fs.ts';

const FORGE_SYNC = path.join(import.meta.dir, 'forge-sync.ts');
const USAGE_PREFIX = 'Usage: bun run scripts/forge-sync.ts [--campaign-dir <dir>] [--lane <name>] [--dry-run]';

describe('forge-sync CLI argument validation (#4093)', () => {
  let root: string;
  let binDir: string;
  let campaignDir: string;
  let queuePath: string;
  const initialQueue = `${JSON.stringify({ refreshed_at: '2026-01-01T00:00:00.000Z', issues: { '1': { title: 'Keep intact', status: 'ready' } } }, null, 2)}\n`;

  beforeAll(() => {
    root = makeTempDir('forge-sync-cli');
    binDir = path.join(root, 'bin');
    campaignDir = path.join(root, '.blackhole');
    queuePath = path.join(campaignDir, 'queue.json');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(campaignDir, { recursive: true });
    // Sentinel config and queue in cwd/.blackhole so any silent fallback to the default dir would
    // hit this fixture and invoke the fake forge CLI instead of exiting 2.
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
    fs.writeFileSync(queuePath, initialQueue);
    for (const bin of ['gh', 'glab', 'tea']) {
      fs.writeFileSync(path.join(binDir, bin), '#!/bin/sh\necho "forge CLI should not be called" >&2\nexit 99\n', { mode: 0o755 });
    }
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const runCli = (args: string[]) =>
    Bun.spawnSync(['bun', FORGE_SYNC, ...args], {
      cwd: root,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      stdout: 'pipe',
      stderr: 'pipe',
    });

  test.each<[string, string[], string]>([
    ['trailing --campaign-dir', ['--campaign-dir'], '--campaign-dir requires a non-empty value'],
    ['--campaign-dir followed by --dry-run', ['--campaign-dir', '--dry-run'], '--campaign-dir requires a non-empty value'],
    ['--campaign-dir followed by --lane', ['--campaign-dir', '--lane', 'worker-a'], '--campaign-dir requires a non-empty value'],
    ['empty --campaign-dir ""', ['--campaign-dir', ''], '--campaign-dir requires a non-empty value'],
    ['whitespace --campaign-dir "   "', ['--campaign-dir', '   '], '--campaign-dir requires a non-empty value'],
    ['shadowed empty repeated --campaign-dir', ['--campaign-dir', '', '--campaign-dir', 'other'], '--campaign-dir requires a non-empty value'],
    ['trailing --lane', ['--lane'], '--lane requires a non-empty value'],
    ['--lane followed by --dry-run', ['--lane', '--dry-run'], '--lane requires a non-empty value'],
    ['--lane followed by --campaign-dir', ['--lane', '--campaign-dir', 'other'], '--lane requires a non-empty value'],
    ['empty --lane ""', ['--lane', ''], '--lane requires a non-empty value'],
    ['whitespace --lane "   "', ['--lane', '   '], '--lane requires a non-empty value'],
    ['shadowed empty repeated --lane', ['--lane', '', '--lane', 'worker-a'], '--lane requires a non-empty value'],
    ['valued --dry-run', ['--dry-run', 'true'], '--dry-run takes no value'],
    ['equals-form --campaign-dir=dir', ['--campaign-dir=other'], 'Unknown flag(s): campaign-dir=other'],
    ['equals-form --lane=worker-a', ['--lane=worker-a'], 'Unknown flag(s): lane=worker-a'],
    ['stray positional argument', ['extra'], 'Unexpected argument: extra'],
    ['POSIX -- separator after flag', ['--dry-run', '--'], 'Unexpected argument: --'],
  ])('rejects %s with exit 2, usage on stderr, and zero writes', (_label, argv, expectedError) => {
    const beforeFiles = fs.readdirSync(campaignDir).sort();
    const out = runCli(argv);
    expect(out.exitCode).toBe(2);
    expect(out.stdout.toString()).toBe('');
    const stderr = out.stderr.toString();
    expect(stderr).toContain(expectedError);
    expect(stderr).toContain(USAGE_PREFIX);
    expect(stderr).not.toContain('forge CLI should not be called');
    expect(fs.readFileSync(queuePath, 'utf8')).toBe(initialQueue);
    expect(fs.readdirSync(campaignDir).sort()).toEqual(beforeFiles);
  }, 15_000);

  test('accepts valid --campaign-dir, --lane, and --dry-run flags and passes them through to runForgeSync', () => {
    const missingDir = path.join(root, 'nonexistent-campaign');
    const out = runCli(['--campaign-dir', missingDir, '--lane', 'worker-a', '--dry-run']);
    expect(out.exitCode).toBe(1);
    expect(out.stderr.toString()).toContain(`No ${path.join(missingDir, 'config.json')}`);
    expect(fs.readFileSync(queuePath, 'utf8')).toBe(initialQueue);
  }, 15_000);
});

describe('parseCliArgs', () => {
  const cwd = path.resolve('fixture-project');

  test('defaults to .blackhole, dryRun false, and omitted lane when no flags are passed', () => {
    expect(parseCliArgs([], cwd)).toEqual({ campaignDir: path.resolve(cwd, '.blackhole'), dryRun: false });
  });

  test('parses valid --campaign-dir, --lane, and --dry-run in any order', () => {
    const absCampaign = path.resolve('abs-campaign');
    expect(parseCliArgs(['--campaign-dir', 'custom/.blackhole', '--lane', 'worker-a', '--dry-run'], cwd)).toEqual({
      campaignDir: path.resolve(cwd, 'custom/.blackhole'),
      dryRun: true,
      lane: 'worker-a',
    });
    expect(parseCliArgs(['--dry-run', '--lane', 'worker-b', '--campaign-dir', absCampaign], cwd)).toEqual({
      campaignDir: absCampaign,
      dryRun: true,
      lane: 'worker-b',
    });
  });

  test('keeps the last value when a valid value flag is repeated', () => {
    expect(parseCliArgs(['--campaign-dir', 'first', '--campaign-dir', 'second', '--lane', 'a', '--lane', 'b'], cwd)).toEqual({
      campaignDir: path.resolve(cwd, 'second'),
      dryRun: false,
      lane: 'b',
    });
  });

  test('rejects unknown flags, equals-form flags, valueless/empty flags, valued --dry-run, and positionals', () => {
    expect(parseCliArgs(['--bogus'], cwd)).toEqual({ error: 'Unknown flag(s): bogus' });
    expect(parseCliArgs(['--campaign-dir=other'], cwd)).toEqual({ error: 'Unknown flag(s): campaign-dir=other' });
    expect(parseCliArgs(['--lane=worker-a'], cwd)).toEqual({ error: 'Unknown flag(s): lane=worker-a' });
    expect(parseCliArgs(['--campaign-dir'], cwd)).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--campaign-dir', '--dry-run'], cwd)).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--campaign-dir', ''], cwd)).toEqual({ error: '--campaign-dir requires a non-empty value' });
    expect(parseCliArgs(['--lane'], cwd)).toEqual({ error: '--lane requires a non-empty value' });
    expect(parseCliArgs(['--lane', '--dry-run'], cwd)).toEqual({ error: '--lane requires a non-empty value' });
    expect(parseCliArgs(['--lane', ''], cwd)).toEqual({ error: '--lane requires a non-empty value' });
    expect(parseCliArgs(['--dry-run', 'true'], cwd)).toEqual({ error: '--dry-run takes no value' });
    expect(parseCliArgs(['extra'], cwd)).toEqual({ error: 'Unexpected argument: extra' });
    expect(parseCliArgs(['--'], cwd)).toEqual({ error: 'Unexpected argument: --' });
  });
});
