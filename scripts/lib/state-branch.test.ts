import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { listStateFiles, mergeFindingsLedgerJson, mergeQueueJson, pullState, pushState, STATE_BRANCH } from './state-branch.ts';
import { runGit, withTempDir } from './test-fixtures.ts';

const STATE: Record<string, string | Buffer> = {
  '.blackhole/config.json': '{"repo":"o/r"}\n',
  '.blackhole/queue.json': JSON.stringify({ refreshed_at: 't', issues: { '1': { status: 'ready' } } }, null, 2),
  '.blackhole/findings-ledger.json': '{"next_id":2,"findings":[{"id":"F-00001"}]}',
  '.blackhole/campaign-checkpoint.md': '---\norchestrator_turn_id: 7\n---\n\n# Campaign Checkpoint\n',
  '.blackhole/doc-health.json': '{"version":1,"doc_debt":"no","lifecycle_debt":0,"decision_log_silent_prs":0}\n',
  '.blackhole/plans/issue-1.md': '# Plan\r\nwith CRLF and trailing spaces   \n',
  '.blackhole/staged/1/manifest.json': '{"issue":1,"entries":[]}',
  '.blackhole/staged/1/blob.bin': Buffer.from([0, 255, 10, 13, 128]),
};
const MACHINE_ONLY: Record<string, string> = {
  '.blackhole/run-context.json': '{}',
  '.blackhole/plugin-update.json': '{}',
  '.blackhole/pace-log.jsonl': '{}',
  '.blackhole/usage-history.jsonl': '{}',
  '.blackhole/worker-context.json': '{}',
  '.blackhole/wave-plan.json': '{}',
  '.blackhole/wave-receipt.json': '{}',
  '.blackhole/queue.json.tmp': 'partial',
  '.blackhole/archive/queue-1.json': '{}',
  '.blackhole/hook-events/e.json': '{}',
  '.blackhole/.tmp/x': 'x',
};

const write = (repo: string, files: Record<string, string | Buffer>) => {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  }
};

const gitOut = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf-8' }).stdout.trim();

/** A bare remote with one commit on main, and `clone(name)` for fresh checkouts of it. */
const withRemote = (fn: (clone: (name: string) => string) => void) =>
  withTempDir('state-branch-', (dir) => {
    const remote = path.join(dir, 'remote.git');
    runGit(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
    const clone = (name: string) => {
      const repo = path.join(dir, name);
      runGit(dir, ['clone', '--quiet', remote, repo]);
      runGit(repo, ['config', 'user.email', 't@example.com']);
      runGit(repo, ['config', 'user.name', 'T']);
      return repo;
    };
    const seed = clone('seed');
    fs.writeFileSync(path.join(seed, '.gitignore'), '.blackhole/\n');
    fs.writeFileSync(path.join(seed, 'README.md'), 'x\n');
    runGit(seed, ['add', '.']);
    runGit(seed, ['commit', '--quiet', '-m', 'init']);
    runGit(seed, ['push', '--quiet', 'origin', 'main']);
    fn(clone);
  });

describe('state branch store (ADR-049)', () => {
  test('a state file over 1 MiB restores byte-for-byte (regression for #1824)', () => {
    withRemote((clone) => {
      const a = clone('a');
      const big = Buffer.from(Array.from({ length: 2 * 1024 * 1024 }, (_, i) => (i * 31 + 7) % 251));
      write(a, { '.blackhole/queue.json': big });
      expect(pushState(a, 'big').status).toBe('pushed');

      const b = clone('b');
      expect(pullState(b).status).toBe('restored');
      expect(fs.readFileSync(path.join(b, '.blackhole/queue.json')).equals(big)).toBe(true);
    });
  });

  test('a fresh clone restores queue, ledger, checkpoint, plans and staging byte-for-byte', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, { ...STATE, ...MACHINE_ONLY });
      const head = gitOut(a, ['rev-parse', 'HEAD']);

      const pushed = pushState(a, 'checkpoint turn 7');
      expect(pushed).toMatchObject({ status: 'pushed', files: Object.keys(STATE).length });
      // The checked-out branch, its index and the working tree are untouched.
      expect(gitOut(a, ['rev-parse', 'HEAD'])).toBe(head);
      expect(gitOut(a, ['status', '--porcelain'])).toBe('');
      expect(gitOut(a, ['symbolic-ref', '--short', 'HEAD'])).toBe('main');

      const b = clone('b');
      const pulled = pullState(b);
      expect(pulled.status).toBe('restored');
      for (const [rel, content] of Object.entries(STATE)) {
        expect(fs.readFileSync(path.join(b, rel)).equals(Buffer.from(content))).toBe(true);
      }
      for (const rel of Object.keys(MACHINE_ONLY)) expect(fs.existsSync(path.join(b, rel))).toBe(false);
      expect(listStateFiles(b)).toEqual(Object.keys(STATE).sort());
    });
  });

  test('many state files, including names with spaces, restore byte-for-byte', () => {
    withRemote((clone) => {
      const a = clone('a');
      const files: Record<string, string> = {
        '.blackhole/plans/issue 12 - draft.md': '# Plan with a spaced name\n',
        '.blackhole/reviews/ leading space.md': 'leading space\n',
      };
      for (let i = 0; i < 150; i++) files[`.blackhole/plans/issue-${i}.md`] = `# Plan ${i}\n`;
      write(a, files);
      expect(pushState(a, 'many')).toMatchObject({ status: 'pushed', files: Object.keys(files).length });

      const b = clone('b');
      expect(pullState(b).status).toBe('restored');
      for (const [rel, content] of Object.entries(files)) expect(fs.readFileSync(path.join(b, rel), 'utf-8')).toBe(content);
    });
  });

  test('pushing unchanged state adds no commit; a change commits on top of the previous tip', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, STATE);
      const first = pushState(a, 'turn 1');
      expect(pushState(a, 'turn 1 again')).toEqual({ status: 'unchanged', commit: first.commit, files: first.files });

      write(a, { '.blackhole/queue.json': '{"issues":{}}' });
      const second = pushState(a, 'turn 2');
      expect(second.status).toBe('pushed');
      expect(gitOut(a, ['rev-parse', `${second.commit}^`])).toBe(first.commit!);
      expect(gitOut(a, ['log', '--format=%s', `refs/remotes/origin/${STATE_BRANCH}`]).split('\n')).toEqual(['turn 2', 'turn 1']);
    });
  });

  test('pull refuses to overwrite a differing local file unless forced', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, STATE);
      pushState(a, 'turn 1');

      const b = clone('b');
      write(b, { '.blackhole/queue.json': 'local, newer' });
      const refused = pullState(b);
      expect(refused).toMatchObject({ status: 'conflict', differing: ['.blackhole/queue.json'] });
      expect(fs.readFileSync(path.join(b, '.blackhole/queue.json'), 'utf-8')).toBe('local, newer');
      expect(fs.existsSync(path.join(b, '.blackhole/findings-ledger.json'))).toBe(false);

      expect(pullState(b, { force: true }).status).toBe('restored');
      expect(fs.readFileSync(path.join(b, '.blackhole/queue.json'), 'utf-8')).toBe(STATE['.blackhole/queue.json']);
    });
  });

  test('pull reports an absent branch and push reports empty state', () => {
    withRemote((clone) => {
      const a = clone('a');
      expect(pullState(a)).toEqual({ status: 'absent' });
      expect(pushState(a, 'nothing')).toEqual({ status: 'empty', commit: null, files: 0 });
    });
  });

  test('pull reports an absent branch under a translated git locale', () => {
    withRemote((clone) => {
      const a = clone('a');
      const saved = { LANGUAGE: process.env.LANGUAGE, LC_ALL: process.env.LC_ALL };
      process.env.LANGUAGE = 'fr';
      process.env.LC_ALL = 'fr_FR.UTF-8';
      try {
        expect(pullState(a)).toEqual({ status: 'absent' });
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  });

  test('two concurrent linked worktree slots editing different issues in queue.json and findings-ledger.json both succeed and preserve both edits', () => {
    withRemote((clone) => {
      const mainCheckout = clone('main-checkout');
      const initialQueue = {
        refreshed_at: '2026-12-10T10:00:00Z',
        issues: {
          '10': { title: 'Issue 10', status: 'ready', labels: ['ready'] },
          '20': { title: 'Issue 20', status: 'ready', labels: ['ready'] },
        },
      };
      const initialLedger = {
        refreshed_at: '2026-12-10T10:00:00Z',
        next_id: 2,
        findings: [{ id: 'F-00001', status: 'open', summary: 'Initial finding' }],
      };
      write(mainCheckout, {
        '.blackhole/queue.json': `${JSON.stringify(initialQueue, null, 2)}\n`,
        '.blackhole/findings-ledger.json': `${JSON.stringify(initialLedger, null, 2)}\n`,
      });
      expect(pushState(mainCheckout, 'seed state').status).toBe('pushed');

      const wtDirA = path.join(path.dirname(mainCheckout), 'slot-a');
      const wtDirB = path.join(path.dirname(mainCheckout), 'slot-b');
      runGit(mainCheckout, ['worktree', 'add', '--quiet', '-b', 'slot-a', wtDirA, 'main']);
      runGit(mainCheckout, ['worktree', 'add', '--quiet', '-b', 'slot-b', wtDirB, 'main']);

      // Both slots pull the same base tip at startup.
      expect(pullState(wtDirA, { force: true }).status).toBe('restored');
      expect(pullState(wtDirB, { force: true }).status).toBe('restored');

      // Slot A marks issue 10 merged and appends F-00002.
      const queueA = JSON.parse(fs.readFileSync(path.join(wtDirA, '.blackhole/queue.json'), 'utf-8'));
      queueA.refreshed_at = '2026-12-10T10:05:00Z';
      queueA.issues['10'].status = 'merged';
      const ledgerA = JSON.parse(fs.readFileSync(path.join(wtDirA, '.blackhole/findings-ledger.json'), 'utf-8'));
      ledgerA.next_id = 3;
      ledgerA.findings.push({ id: 'F-00002', status: 'open', summary: 'From slot A' });
      write(wtDirA, {
        '.blackhole/queue.json': `${JSON.stringify(queueA, null, 2)}\n`,
        '.blackhole/findings-ledger.json': `${JSON.stringify(ledgerA, null, 2)}\n`,
      });

      // Slot B marks issue 20 blocked and appends F-00003.
      const queueB = JSON.parse(fs.readFileSync(path.join(wtDirB, '.blackhole/queue.json'), 'utf-8'));
      queueB.refreshed_at = '2026-12-10T10:06:00Z';
      queueB.issues['20'].status = 'blocked';
      const ledgerB = JSON.parse(fs.readFileSync(path.join(wtDirB, '.blackhole/findings-ledger.json'), 'utf-8'));
      ledgerB.next_id = 4;
      ledgerB.findings.push({ id: 'F-00003', status: 'open', summary: 'From slot B' });
      write(wtDirB, {
        '.blackhole/queue.json': `${JSON.stringify(queueB, null, 2)}\n`,
        '.blackhole/findings-ledger.json': `${JSON.stringify(ledgerB, null, 2)}\n`,
      });

      // Slot A pushes first; Slot B pushes second and merges cleanly.
      const headB = gitOut(wtDirB, ['rev-parse', 'HEAD']);
      expect(pushState(wtDirA, 'slot A done').status).toBe('pushed');
      expect(pushState(wtDirB, 'slot B done').status).toBe('pushed');
      // Working tree, HEAD, and checked-out branch of Slot B are untouched.
      expect(gitOut(wtDirB, ['rev-parse', 'HEAD'])).toBe(headB);
      expect(gitOut(wtDirB, ['symbolic-ref', '--short', 'HEAD'])).toBe('slot-b');
      expect(gitOut(wtDirB, ['status', '--porcelain'])).toBe('');

      // Verify resulting blackhole/state tip contains BOTH edits.
      const verify = clone('verify');
      expect(pullState(verify).status).toBe('restored');
      const finalQueue = JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/queue.json'), 'utf-8'));
      expect(finalQueue.issues['10'].status).toBe('merged');
      expect(finalQueue.issues['20'].status).toBe('blocked');
      expect(finalQueue.refreshed_at).toBe('2026-12-10T10:06:00Z');

      const finalLedger = JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/findings-ledger.json'), 'utf-8'));
      expect(finalLedger.findings.map((f: { id: string }) => f.id)).toEqual(['F-00001', 'F-00002', 'F-00003']);
      expect(finalLedger.next_id).toBe(4);
    });
  });

  test('catches non-fast-forward push rejection, merges remote tip, validates with state-write-guard, and retries', () => {
    withRemote((clone) => {
      const a = clone('a');
      const b = clone('b');
      const baseQueue = {
        refreshed_at: '2026-12-10T10:00:00Z',
        issues: {
          '1': { title: 'One', status: 'ready' },
          '2': { title: 'Two', status: 'ready' },
        },
      };
      write(a, { '.blackhole/queue.json': `${JSON.stringify(baseQueue, null, 2)}\n` });
      expect(pushState(a, 'init').status).toBe('pushed');
      expect(pullState(b, { force: true }).status).toBe('restored');

      // Clone A edits issue 1; Clone B edits issue 2.
      write(a, {
        '.blackhole/queue.json': `${JSON.stringify({
          refreshed_at: '2026-12-10T10:01:00Z',
          issues: { '1': { title: 'One', status: 'merged' }, '2': { title: 'Two', status: 'ready' } },
        }, null, 2)}\n`,
      });
      write(b, {
        '.blackhole/queue.json': `${JSON.stringify({
          refreshed_at: '2026-12-10T10:02:00Z',
          issues: { '1': { title: 'One', status: 'ready' }, '2': { title: 'Two', status: 'blocked' } },
        }, null, 2)}\n`,
      });

      // Race: right before Clone A pushes on attempt 0, Clone B pushes first, forcing a real non-fast-forward rejection.
      const attempts: number[] = [];
      const res = pushState(a, 'slot A race', 'origin', {
        onBeforePush: (attempt) => {
          attempts.push(attempt);
          if (attempt === 0) {
            expect(pushState(b, 'slot B wins first').status).toBe('pushed');
          }
        },
      });
      expect(res.status).toBe('pushed');
      expect(attempts).toEqual([0, 1]);

      const verify = clone('verify');
      expect(pullState(verify).status).toBe('restored');
      const merged = JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/queue.json'), 'utf-8'));
      expect(merged.issues['1'].status).toBe('merged');
      expect(merged.issues['2'].status).toBe('blocked');
    });
  });

  test('refuses to push when state-write-guard rejects an invalid merged queue entry', () => {
    withRemote((clone) => {
      const a = clone('a');
      const b = clone('b');
      write(a, {
        '.blackhole/queue.json': `${JSON.stringify({
          refreshed_at: '2026-12-10T10:00:00Z',
          issues: { '1': { title: 'One', status: 'ready' } },
        }, null, 2)}\n`,
      });
      expect(pushState(a, 'init').status).toBe('pushed');
      expect(pullState(b, { force: true }).status).toBe('restored');

      // Clone A pushes a valid update.
      write(a, {
        '.blackhole/queue.json': `${JSON.stringify({
          refreshed_at: '2026-12-10T10:01:00Z',
          issues: { '1': { title: 'One', status: 'merged' } },
        }, null, 2)}\n`,
      });
      expect(pushState(a, 'valid').status).toBe('pushed');

      // Clone B writes an invalid status enum and tries to push against the advanced remote.
      write(b, {
        '.blackhole/queue.json': `${JSON.stringify({
          refreshed_at: '2026-12-10T10:02:00Z',
          issues: { '1': { title: 'One', status: 'ready' }, '2': { title: 'Bad', status: 'not-a-valid-status' } },
        }, null, 2)}\n`,
      });
      expect(() => pushState(b, 'invalid')).toThrow(/state-write-guard refused/);
    });
  });

  test('queue merge honours a deletion on only one side and keeps an edit made against a deletion', () => {
    const base = { issues: { '1': { status: 'ready' }, '2': { status: 'ready' }, '3': { status: 'ready' } } };
    const localDeleted = { issues: { '2': { status: 'ready' }, '3': { status: 'ready' } } };
    const remoteEdited3 = { issues: { '1': { status: 'ready' }, '2': { status: 'ready' }, '3': { status: 'merged' } } };
    expect(Object.keys((mergeQueueJson(base, localDeleted, remoteEdited3).issues as object))).toEqual(['2', '3']);

    const remoteDeleted = { issues: { '2': { status: 'ready' }, '3': { status: 'ready' } } };
    const localEdited3 = { issues: { '1': { status: 'ready' }, '2': { status: 'ready' }, '3': { status: 'merged' } } };
    expect(Object.keys((mergeQueueJson(base, localEdited3, remoteDeleted).issues as object))).toEqual(['2', '3']);

    const remoteEdited1 = { issues: { '1': { status: 'merged' }, '2': { status: 'ready' }, '3': { status: 'ready' } } };
    expect(mergeQueueJson(base, localDeleted, remoteEdited1).issues).toHaveProperty('1');
    const localEdited1 = remoteEdited1;
    expect(mergeQueueJson(base, localEdited1, { issues: { '2': { status: 'ready' }, '3': { status: 'ready' } } }).issues).toHaveProperty('1');

    const added = { issues: { ...base.issues, '4': { status: 'ready' } } };
    expect(Object.keys(mergeQueueJson(base, added, base).issues as object)).toEqual(['1', '2', '3', '4']);
    expect(Object.keys(mergeQueueJson(base, base, added).issues as object)).toEqual(['1', '2', '3', '4']);
  });

  test('ledger merge honours a deletion on only one side and keeps an edit made against a deletion', () => {
    const row = (id: string, status = 'open') => ({ id, status });
    const base = { next_id: 4, findings: [row('F-00001'), row('F-00002'), row('F-00003')] };
    const ids = (m: Record<string, unknown>) => (m.findings as Array<{ id: string }>).map((f) => f.id);

    const localRotated = { next_id: 4, findings: [row('F-00002'), row('F-00003')] };
    const remoteSame = { next_id: 4, findings: [row('F-00001'), row('F-00002'), row('F-00003', 'fixed')] };
    expect(ids(mergeFindingsLedgerJson(base, localRotated, remoteSame))).toEqual(['F-00002', 'F-00003']);

    const remoteRotated = localRotated;
    const localEdited = { next_id: 4, findings: [row('F-00001'), row('F-00002'), row('F-00003', 'fixed')] };
    expect(ids(mergeFindingsLedgerJson(base, localEdited, remoteRotated))).toEqual(['F-00002', 'F-00003']);

    const remoteEdited1 = { next_id: 4, findings: [row('F-00001', 'fixed'), row('F-00002'), row('F-00003')] };
    expect(ids(mergeFindingsLedgerJson(base, localRotated, remoteEdited1))).toContain('F-00001');
    expect(ids(mergeFindingsLedgerJson(base, remoteEdited1, localRotated))).toContain('F-00001');
  });

  test('a deliberate local removal survives a push against an advanced remote', () => {
    withRemote((clone) => {
      const a = clone('a');
      const b = clone('b');
      const queue = (issues: Record<string, unknown>, at: string) => `${JSON.stringify({ refreshed_at: at, issues }, null, 2)}\n`;
      write(a, { '.blackhole/queue.json': queue({ '1': { status: 'ready' }, '2': { status: 'ready' }, '3': { status: 'ready' } }, '2026-12-10T10:00:00Z') });
      expect(pushState(a, 'init').status).toBe('pushed');
      expect(pullState(b, { force: true }).status).toBe('restored');

      write(a, { '.blackhole/queue.json': queue({ '1': { status: 'ready' }, '2': { status: 'ready' }, '3': { status: 'merged' } }, '2026-12-10T10:01:00Z') });
      expect(pushState(a, 'a edits 3').status).toBe('pushed');

      write(b, { '.blackhole/queue.json': queue({ '2': { status: 'ready' }, '3': { status: 'ready' } }, '2026-12-10T10:02:00Z') });
      expect(pushState(b, 'b removes 1').status).toBe('pushed');

      const verify = clone('verify');
      expect(pullState(verify).status).toBe('restored');
      const final = JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/queue.json'), 'utf-8'));
      expect(Object.keys(final.issues)).toEqual(['2', '3']);
      expect(final.issues['3'].status).toBe('merged');
    });
  });

  test('a first push with no recorded base merges instead of overwriting the remote', () => {
    withRemote((clone) => {
      const a = clone('a');
      const fresh = clone('fresh');
      const queue = (issues: Record<string, unknown>) => `${JSON.stringify({ refreshed_at: '2026-12-10T10:00:00Z', issues }, null, 2)}\n`;
      write(a, { '.blackhole/queue.json': queue({ '1': { status: 'ready' } }) });
      expect(pushState(a, 'slot a').status).toBe('pushed');

      expect(fs.existsSync(path.join(fresh, '.blackhole/.tmp/state-branch-base'))).toBe(false);
      write(fresh, { '.blackhole/queue.json': queue({ '2': { status: 'ready' } }) });
      expect(pushState(fresh, 'fresh slot').status).toBe('pushed');

      const verify = clone('verify');
      expect(pullState(verify).status).toBe('restored');
      const final = JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/queue.json'), 'utf-8'));
      expect(Object.keys(final.issues)).toEqual(['1', '2']);
    });
  });
});
