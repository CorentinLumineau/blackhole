import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { readWorkerContext } from './lib/worker-context-report.ts';
import { formatWorkerContextReport, runCli, runWorkerContextReport } from './worker-context-report.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

const transcript = (tokens: number, from: string, to: string): string =>
  [from, to].map((t, i) => JSON.stringify({ type: 'assistant', timestamp: t, message: { usage: { cache_creation_input_tokens: i === 0 ? tokens : 5 } } })).join('\n');

const fixture = (): { transcripts: string; campaignDir: string } => {
  const root = makeTempDir('wcr');
  dirs.push(root);
  const sub = path.join(root, 'transcripts', 'proj', 'session', 'subagents');
  write(path.join(sub, 'agent-aimplementer-4-0123456789abcdef.jsonl'), transcript(100_000, '2026-11-25T10:00:00.000Z', '2026-11-25T10:10:00.000Z'));
  write(path.join(sub, 'agent-aimplementer-4-fedcba9876543210.jsonl'), transcript(80_000, '2026-11-25T10:12:00.000Z', '2026-11-25T10:20:00.000Z'));
  write(path.join(sub, 'agent-a87fb169909c83e19.jsonl'), transcript(120_000, '2026-11-25T10:00:00.000Z', '2026-11-25T10:01:00.000Z'));
  write(path.join(sub, 'agent-a87fb169909c83e19.meta.json'), JSON.stringify({ agentType: 'blackhole:reviewer' }));
  write(path.join(root, 'transcripts', 'proj', 'main.jsonl'), transcript(999, '2026-11-25T10:00:00.000Z', '2026-11-25T10:01:00.000Z'));
  write(path.join(root, 'campaign', 'queue.json'), JSON.stringify({ campaign_started_at: '2026-11-25T00:00:00.000Z', issues: { '4': { status: 'merged' }, '5': { status: 'ready' } } }));
  return { transcripts: path.join(root, 'transcripts'), campaignDir: path.join(root, 'campaign') };
};

describe('runWorkerContextReport', () => {
  test('reads only subagent transcripts, takes merged issues from the queue and records the report', () => {
    const f = fixture();
    const report = runWorkerContextReport({ ...f, record: true });
    expect(report.workers).toBe(3);
    expect(report.unattributed).toBe(1);
    expect(report.median_first_turn_tokens).toBe(100_000);
    expect(report.spawns_per_merged_pr).toBe(2);
    expect(report.respawns).toEqual({ total: 1, warm: 1, cold: 0 });
    const recorded = JSON.parse(fs.readFileSync(path.join(f.campaignDir, 'worker-context.json'), 'utf8'));
    expect(recorded).toMatchObject({ workers: 3, spawns_per_merged_pr: 2, respawns: { total: 1 } });
    expect(typeof recorded.recorded_at).toBe('string');
    expect(recorded.transcripts).toEqual([f.transcripts]);
    expect(readWorkerContext(f.campaignDir)).toMatchObject({ workers: 3 });
    expect(readWorkerContext(f.campaignDir)).not.toHaveProperty('transcripts');
  });

  test('without --record nothing is written, and --since drops older transcripts', () => {
    const f = fixture();
    const report = runWorkerContextReport({ ...f, since: '2026-11-26T00:00:00.000Z' });
    expect(report.workers).toBe(0);
    expect(fs.existsSync(path.join(f.campaignDir, 'worker-context.json'))).toBe(false);
  });

  test('a since that is not a timestamp is refused', () => {
    expect(() => runWorkerContextReport({ ...fixture(), since: 'yesterday' })).toThrow('not an ISO timestamp');
  });
});

describe('formatWorkerContextReport', () => {
  test('prints the median, the ratio and the warm/cold split', () => {
    const text = formatWorkerContextReport(runWorkerContextReport(fixture()));
    expect(text).toContain('median first-turn cache creation   100000 tokens');
    expect(text).toContain('spawns per merged PR               2.00 (1 merged issues with workers)');
    expect(text).toContain('1 (1 cache-warm, 0 cold)');
  });
});

const captureCli = (argv: string[]): { code: number; stdout: string; stderr: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const code = runCli(argv, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  });
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
};

describe('runCli', () => {
  test('prints human-readable report by default and JSON when --json is passed', () => {
    const f = fixture();
    const text = captureCli(['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir]);
    expect(text.code).toBe(0);
    expect(text.stderr).toBe('');
    expect(text.stdout).toContain('Worker context (runtime, 3 transcripts, 1 without an issue number)');
    expect(fs.existsSync(path.join(f.campaignDir, 'worker-context.json'))).toBe(false);

    const json = captureCli(['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir, '--since', '2026-11-26T00:00:00.000Z', '--json', '--record']);
    expect(json.code).toBe(0);
    expect(json.stderr).toBe('');
    expect(JSON.parse(json.stdout)).toMatchObject({ workers: 0 });
    expect(fs.existsSync(path.join(f.campaignDir, 'worker-context.json'))).toBe(true);
  });

  test('exits 2 on valueless or blank --campaign-dir without falling back to default .blackhole/', () => {
    const f = fixture();
    const fakeCwd = makeTempDir('wcr-cwd');
    dirs.push(fakeCwd);
    const prevCwd = process.cwd();
    process.chdir(fakeCwd);
    try {
      for (const argv of [
        ['--transcripts', f.transcripts, '--campaign-dir', '--record'],
        ['--transcripts', f.transcripts, '--campaign-dir'],
        ['--transcripts', f.transcripts, '--campaign-dir', '', '--record'],
        ['--transcripts', f.transcripts, '--campaign-dir', '   ', '--record'],
      ]) {
        const res = captureCli(argv);
        expect(res.code).toBe(2);
        expect(res.stdout).toBe('');
        expect(res.stderr).toContain('--campaign-dir requires a non-empty value');
        expect(res.stderr).toContain('usage: worker-context-report.ts');
        expect(fs.existsSync(path.join(fakeCwd, '.blackhole', 'worker-context.json'))).toBe(false);
        expect(fs.existsSync(path.join(fakeCwd, 'worker-context.json'))).toBe(false);
      }
    } finally {
      process.chdir(prevCwd);
    }
  });

  test('exits 2 on missing, valueless, or blank --transcripts', () => {
    const missing = captureCli([]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('missing --transcripts <dir>');
    expect(missing.stderr).toContain('usage: worker-context-report.ts');

    for (const argv of [
      ['--transcripts'],
      ['--transcripts', '--record'],
      ['--transcripts', ''],
      ['--transcripts', '   '],
    ]) {
      const res = captureCli(argv);
      expect(res.code).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain('--transcripts requires a non-empty value');
      expect(res.stderr).toContain('usage: worker-context-report.ts');
    }
  });

  test('exits 2 on valueless or blank --since', () => {
    const f = fixture();
    for (const argv of [
      ['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir, '--since', '--json'],
      ['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir, '--since'],
      ['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir, '--since', ''],
      ['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir, '--since', '   '],
    ]) {
      const res = captureCli(argv);
      expect(res.code).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain('--since requires a non-empty value');
      expect(res.stderr).toContain('usage: worker-context-report.ts');
    }
  });

  test('exits 2 on unknown flags', () => {
    const f = fixture();
    for (const argv of [
      ['--transcripts', f.transcripts, '--bogus'],
      ['--bogus', 'value'],
    ]) {
      const res = captureCli(argv);
      expect(res.code).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain('unknown flag(s): --bogus');
      expect(res.stderr).toContain('usage: worker-context-report.ts');
    }
  });

  test('exits 2 when boolean switches --record or --json are given a value', () => {
    const f = fixture();
    for (const [flag, val] of [
      ['record', 'true'],
      ['record', 'false'],
      ['json', 'false'],
      ['json', 'true'],
    ] as const) {
      const res = captureCli(['--transcripts', f.transcripts, '--campaign-dir', f.campaignDir, `--${flag}`, val]);
      expect(res.code).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain(`--${flag} takes no value`);
      expect(res.stderr).toContain('usage: worker-context-report.ts');
      expect(fs.existsSync(path.join(f.campaignDir, 'worker-context.json'))).toBe(false);
    }
  });
});
