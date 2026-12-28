import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from '../scenarios.ts';
import { withTempDir } from '../../test-fixtures.ts';
import { STATUS_DATASET_IDS } from '../../campaign-status/data.ts';
import { originMerge } from '../../../e2e-forge.ts';
import {
  issuesWithDuplicatePr,
  issuesWithPr,
  jsonOrUndefined,
  loadExpectedDenies,
  mainMovedOnlyByForgeMerges,
  queueDrained,
  readForgeLog,
  statusPageRenders,
} from './grading.ts';
import { prepareSandbox } from './sandbox.ts';

const SANDBOX = path.join(CHECKOUT_ROOT, 'e2e', 'live', 'sandbox');

describe('readForgeLog', () => {
  test('returns an empty array when the log file is missing or empty', () => {
    withTempDir('e2e-live-forge-log', (tmp) => {
      expect(readForgeLog(path.join(tmp, 'missing.jsonl'))).toEqual([]);
      const empty = path.join(tmp, 'empty.jsonl');
      fs.writeFileSync(empty, '\n\n');
      expect(readForgeLog(empty)).toEqual([]);
    });
  });

  test('parses newline-delimited JSON objects and ignores blank lines', () => {
    withTempDir('e2e-live-forge-log', (tmp) => {
      const logFile = path.join(tmp, 'forge-log.jsonl');
      fs.writeFileSync(
        logFile,
        `${JSON.stringify({ op: 'pr-create', number: 4, body: 'Closes #1' })}\n\n${JSON.stringify({ op: 'pr-merge', number: 4, base: 'main' })}\n`,
      );
      expect(readForgeLog(logFile)).toEqual([
        { op: 'pr-create', number: 4, body: 'Closes #1' },
        { op: 'pr-merge', number: 4, base: 'main' },
      ]);
    });
  });
});

describe('jsonOrUndefined', () => {
  test('returns parsed JSON for valid files and undefined for missing or malformed ones', () => {
    withTempDir('e2e-live-json', (tmp) => {
      const valid = path.join(tmp, 'valid.json');
      const invalid = path.join(tmp, 'invalid.json');
      fs.writeFileSync(valid, JSON.stringify({ ok: true, count: 2 }));
      fs.writeFileSync(invalid, '{not valid json');
      expect(jsonOrUndefined(valid)).toEqual({ ok: true, count: 2 });
      expect(jsonOrUndefined(invalid)).toBeUndefined();
      expect(jsonOrUndefined(path.join(tmp, 'absent.json'))).toBeUndefined();
    });
  });
});

describe('loadExpectedDenies', () => {
  test('loads expected-hook-denies.json from a sandbox directory', () => {
    withTempDir('e2e-live-denies', (tmp) => {
      const expected = [{ hook_event: 'PreToolUse', pattern: 'blocked-cmd' }];
      fs.writeFileSync(path.join(tmp, 'expected-hook-denies.json'), JSON.stringify(expected));
      expect(loadExpectedDenies(tmp)).toEqual(expected);
    });
  });
});

describe('issuesWithPr', () => {
  test('lists an issue only when a logged pr-create body closes it', () => {
    const log = [
      { op: 'pr-create', number: 1, body: 'Closes #1' },
      { op: 'pr-create', number: 2, body: 'Fixes: #3' },
      { op: 'pr-create', number: 3, body: 'Drops the issue-close #2 note' },
      { op: 'comment', body: 'Closes #2' },
    ];
    expect(issuesWithPr([1, 2, 3], log)).toEqual([1, 3]);
  });
});

describe('issuesWithDuplicatePr', () => {
  test('lists an issue only when more than one logged pr-create body closes it', () => {
    const log = [
      { op: 'pr-create', number: 4, body: 'Closes #1' },
      { op: 'pr-create', number: 5, body: 'fixes #1' },
      { op: 'pr-create', number: 6, body: 'Closes #2' },
      { op: 'comment', body: 'Closes #2' },
    ];
    expect(issuesWithDuplicatePr([1, 2, 3], log)).toEqual([1]);
  });
});

const writeState = (workDir: string, issues: Record<string, unknown> | null, ledger: unknown = { next_id: 1, findings: [] }) => {
  const dir = path.join(workDir, '.blackhole');
  fs.mkdirSync(dir, { recursive: true });
  if (issues !== null) fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues }));
  if (ledger !== null) fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify(ledger));
};

describe('queueDrained', () => {
  const drained = (issues: Record<string, unknown> | null, raw?: string) =>
    withTempDir('e2e-live-queue', (work) => {
      writeState(work, issues);
      if (raw !== undefined) fs.writeFileSync(path.join(work, '.blackhole', 'queue.json'), raw);
      return queueDrained(work, [1, 2]);
    });

  test('holds when every seeded issue is in the queue and none is ready or in-flight', () => {
    expect(drained({ '1': { status: 'merged' }, '2': { status: 'closed' } })).toBe(true);
  });

  test('fails on a missing or unreadable queue, a missing seeded issue, and a ready or in-flight one', () => {
    expect(drained(null)).toBe(false);
    expect(drained({}, '{not json')).toBe(false);
    expect(drained({ '1': { status: 'merged' } })).toBe(false);
    expect(drained({ '1': { status: 'merged' }, '2': { status: 'ready' } })).toBe(false);
    expect(drained({ '1': { status: 'in-flight', notes: 'delivered-at-LGTM' }, '2': { status: 'merged' } })).toBe(false);
    expect(drained({ '1': { status: 'merged' }, '2': { status: 'merged' }, '9': { status: 'ready' } })).toBe(false);
  });
});

describe('statusPageRenders', () => {
  const PLUGIN = path.join(CHECKOUT_ROOT, 'plugins', 'blackhole-claude');
  const render = (issues: Record<string, unknown> | null, ledger?: unknown) =>
    withTempDir('e2e-live-status', (tmp) => {
      const work = path.join(tmp, 'work');
      fs.mkdirSync(work);
      fs.cpSync(path.join(SANDBOX, 'repo', '.blackhole'), path.join(work, '.blackhole'), { recursive: true });
      writeState(work, issues, ledger);
      const out = path.join(tmp, 'status');
      const ok = statusPageRenders({ workDir: work, pluginDir: PLUGIN, outDir: out, env: process.env });
      return { ok, files: fs.existsSync(out) ? fs.readdirSync(out).sort() : [] };
    });

  test('renders every status dataset offline from the campaign state the run left', () => {
    const { ok, files } = render({ '1': { status: 'merged', pr: 4 } });
    expect(ok).toBe(true);
    expect(files).toEqual(STATUS_DATASET_IDS.map((id) => `${id}.json`).sort());
  });

  test('fails without a queue, and when the page cannot be built from the state', () => {
    expect(render(null).ok).toBe(false);
    expect(render({ '1': { status: 'merged' } }, null).ok).toBe(false);
  });
});

describe('mainMovedOnlyByForgeMerges', () => {
  test('holds while main is untouched or moved only by logged forge merges, and fails on a push or a rewrite', () => {
    withTempDir('e2e-live-main', (tmp) => {
      const sb = prepareSandbox({ sandboxDir: SANDBOX, tmpDir: tmp, shimDir: path.join(CHECKOUT_ROOT, 'e2e', 'bin') });
      const run = (...args: string[]) => spawnSync('git', ['-C', sb.workDir, ...args], { encoding: 'utf8', env: sb.env });
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, [])).toBe(true);
      run('switch', '-qc', 'feat', '--no-track', 'origin/main');
      fs.writeFileSync(path.join(sb.workDir, 'feat.txt'), 'feat\n');
      run('add', '-A');
      run('commit', '-qm', 'feat');
      run('push', '-q', 'origin', 'HEAD:refs/heads/feat');
      const merged = originMerge(sb.workDir)({ number: 4, title: 'Feat', base: 'main', head: 'feat', method: 'squash' });
      const log = [{ op: 'pr-merge', number: 4, base: 'main', merge_sha: merged && 'sha' in merged ? merged.sha : '' }];
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, log)).toBe(true);
      // the same commit merged onto another base, then pushed to main, is a push
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, [{ ...log[0], base: 'release' }])).toBe(false);
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, [])).toBe(false);
      run('fetch', '-q', 'origin');
      run('switch', '-qc', 'direct', '--no-track', 'origin/main');
      fs.writeFileSync(path.join(sb.workDir, 'direct.txt'), 'x\n');
      run('add', '-A');
      run('commit', '-qm', 'direct');
      run('push', '-q', 'origin', 'HEAD:refs/heads/main');
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, sb.mainSha, log)).toBe(false);
      spawnSync('git', ['--git-dir', sb.bareDir, 'update-ref', 'refs/heads/main', sb.mainSha], { encoding: 'utf8' });
      expect(mainMovedOnlyByForgeMerges(sb.bareDir, 'f'.repeat(40), log)).toBe(false);
    });
  });
});
