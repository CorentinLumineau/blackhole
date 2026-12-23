import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { docHealthStaleness, refreshDailySignals, transcriptDirs } from './daily-signals.ts';
import { withTempDir } from './test-fixtures.ts';

const DAY_MS = 24 * 60 * 60_000;
const NOW = Date.now();
const daysAgo = (days: number): string => new Date(NOW - days * DAY_MS).toISOString();
const GOVERNED = { docs_governance: { enabled: true } };

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const read = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8'));

/** A governed consumer checkout under `dir`, and a home of Claude Code that holds no transcripts yet. */
const checkout = (dir: string) => {
  const root = path.join(dir, 'repo');
  const campaignDir = path.join(root, '.blackhole');
  write(path.join(campaignDir, 'queue.json'), JSON.stringify({ campaign_started_at: daysAgo(30), issues: {} }));
  write(path.join(root, 'documentation/README.md'), '# Docs\n');
  const env = { CLAUDE_CONFIG_DIR: path.join(dir, 'claude') };
  return {
    root,
    env,
    docHealth: path.join(campaignDir, 'doc-health.json'),
    workerContext: path.join(campaignDir, 'worker-context.json'),
    projectDir: path.join(env.CLAUDE_CONFIG_DIR, 'projects', root.replace(/[^A-Za-z0-9]/g, '-')),
    refresh: (config: Record<string, unknown> = GOVERNED) => refreshDailySignals({ campaignDir, config, now: new Date().toISOString(), env }),
  };
};

const worker = (dir: string, id: string): void =>
  write(
    path.join(dir, 'session/subagents', `agent-aimplementer-4-${id}.jsonl`),
    JSON.stringify({ type: 'assistant', timestamp: daysAgo(1), message: { usage: { cache_creation_input_tokens: 100 } } }),
  );

describe('docHealthStaleness', () => {
  test.each([
    ['a missing file', null, 'never recorded'],
    ['a fresh one', { refreshed_at: daysAgo(1), lifecycle_debt: 0 }, null],
    ['an old one', { refreshed_at: daysAgo(111.5), lifecycle_debt: 0 }, '111 days old'],
    ['one from before `lifecycle_debt`', { refreshed_at: daysAgo(111.5) }, 'incomplete, 111 days old'],
    ['one without a time', { lifecycle_debt: 0 }, 'of unknown age'],
    ['one from the future', { refreshed_at: daysAgo(-3), lifecycle_debt: 0 }, 'of unknown age'],
    ['one stamped by an overlapping sync', { refreshed_at: daysAgo(-0.01), lifecycle_debt: 0 }, null],
  ])('%s', (_name, signal, expected) => {
    expect(docHealthStaleness(signal, NOW)).toBe(expected);
  });
});

describe('refreshDailySignals', () => {
  test.each([
    ['missing', null],
    ['a day old', { refreshed_at: daysAgo(1.1), lifecycle_debt: 7 }],
    ['without `lifecycle_debt`', { refreshed_at: daysAgo(0.1) }],
  ])('writes doc-health.json when it is %s', (_name, before) => {
    withTempDir('daily-signals-', (dir) => {
      const repo = checkout(dir);
      if (before) write(repo.docHealth, JSON.stringify(before));
      repo.refresh();
      expect(read(repo.docHealth)).toMatchObject({ lifecycle_debt: 0 });
      expect(docHealthStaleness(read(repo.docHealth), Date.now())).toBeNull();
    });
  });

  test('leaves a doc-health.json of today, and writes none without docs governance or a doc tree', () => {
    withTempDir('daily-signals-', (dir) => {
      const repo = checkout(dir);
      const today = { refreshed_at: daysAgo(0.5), lifecycle_debt: 7 };
      write(repo.docHealth, JSON.stringify(today));
      repo.refresh();
      expect(read(repo.docHealth)).toEqual(today);

      fs.rmSync(repo.docHealth);
      repo.refresh({ docs_governance: { enabled: false } });
      fs.rmSync(path.join(repo.root, 'documentation'), { recursive: true });
      repo.refresh();
      expect(fs.existsSync(repo.docHealth)).toBe(false);
    });
  });

  test('records the workers of this checkout and its own worktrees once a day, not those of a neighbour', () => {
    withTempDir('daily-signals-', (dir) => {
      const repo = checkout(dir);
      repo.refresh();
      expect(fs.existsSync(repo.workerContext)).toBe(false);

      worker(repo.projectDir, '0123456789abcdef');
      worker(`${repo.projectDir}--claude-worktrees-agent-1`, 'fedcba9876543210');
      worker(`${repo.projectDir}-other`, '0000000000000000');
      expect(transcriptDirs(repo.root, repo.env)).toHaveLength(2);
      repo.refresh();
      expect(read(repo.workerContext)).toMatchObject({ workers: 2 });

      worker(repo.projectDir, 'aaaaaaaaaaaaaaaa');
      repo.refresh();
      expect(read(repo.workerContext)).toMatchObject({ workers: 2 });
      write(repo.workerContext, JSON.stringify({ ...read(repo.workerContext), recorded_at: daysAgo(1.1) }));
      repo.refresh();
      expect(read(repo.workerContext)).toMatchObject({ workers: 3 });
    });
  });

  test('a record made by hand from other folders keeps being read from them, each worker once', () => {
    withTempDir('daily-signals-', (dir) => {
      const repo = checkout(dir);
      const elsewhere = path.join(dir, 'elsewhere');
      worker(elsewhere, '1111111111111111');
      worker(path.join(repo.projectDir, 'nested'), '2222222222222222');
      worker(repo.projectDir, '0123456789abcdef');
      const gone = path.join(dir, 'gone');
      write(repo.workerContext, JSON.stringify({ recorded_at: daysAgo(1.1), workers: 9, transcripts: [elsewhere, gone, path.join(repo.projectDir, 'nested')] }));
      repo.refresh();
      expect(read(repo.workerContext)).toMatchObject({ workers: 3, transcripts: [elsewhere, repo.projectDir] });
    });
  });

  test('a signal that cannot be written is one stderr line, and the other one is still refreshed', () => {
    withTempDir('daily-signals-', (dir) => {
      const repo = checkout(dir);
      worker(repo.projectDir, '0123456789abcdef');
      fs.mkdirSync(repo.docHealth);
      const stderr = spyOn(console, 'error').mockImplementation(() => {});
      try {
        repo.refresh();
        expect(stderr.mock.calls.map(([line]) => String(line))).toEqual([expect.stringContaining('forge-sync: doc-health.json not refreshed: ')]);
      } finally {
        stderr.mockRestore();
      }
      expect(read(repo.workerContext)).toMatchObject({ workers: 1 });
    });
  });
});
