import { describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { asHeld, INGEST_NOTE, OUTSIDE_AUTHOR } from './author-trust.ts';
import { FORGE_CLI_MAX_BUFFER } from './forge-adapter/spawn.ts';
import { GIT_NETWORK_TIMEOUT_MS } from './git-network.ts';
import { installStateFile, validateStateWrite } from './state-write-guard.ts';
import { runApplyOwnerApproval } from '../apply-owner-approval.ts';
import { runRecord, type Publisher } from '../campaign-record.ts';
import { addDecision } from './campaign-status/record.ts';
import { receiptId } from './wave-plan.ts';
import type { OwnerDecision } from './campaign-status/types.ts';
import { answeredHolds } from './owner-hold.ts';
import { git, listStateFiles, mergeDecisionFiles, mergeDecisionsOnDisk, mergeAppendOnlyLog, mergeFindingsLedgerJson, mergeQueueJson, pullState, pushState, readBlobs, STATE_BRANCH } from './state-branch.ts';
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
  '.blackhole/usage-stale-aborts.jsonl': '{}',
  '.blackhole/status-refresh.json': '{}',
  '.blackhole/worker-context.json': '{}',
  '.blackhole/wave-plan.json': '{}',
  '.blackhole/wave-receipt.json': '{}',
  '.blackhole/agent-wait.json': '{}',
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

/** Puts `content` at `rel` on the state branch, as a build without the push check would. */
const corruptRemote = (clone: (name: string) => string, rel: string, content: string): string => {
  const x = clone(`corrupter-${path.basename(rel)}`);
  runGit(x, ['fetch', '--quiet', 'origin', STATE_BRANCH]);
  runGit(x, ['checkout', '--quiet', '-b', 'state', 'FETCH_HEAD']);
  fs.writeFileSync(path.join(x, rel), content);
  runGit(x, ['add', '--force', rel]);
  runGit(x, ['commit', '--quiet', '-m', 'corrupt']);
  runGit(x, ['push', '--quiet', 'origin', `HEAD:${STATE_BRANCH}`]);
  return gitOut(x, ['rev-parse', 'HEAD']);
};

describe('state branch store (ADR-049)', () => {
  test('a state file over 1 MiB restores byte-for-byte (regression for #1824)', () => {
    withRemote((clone) => {
      const a = clone('a');
      const big = Buffer.from(Array.from({ length: 2 * 1024 * 1024 }, (_, i) => (i * 31 + 7) % 251));
      write(a, { '.blackhole/staged/1/big.bin': big });
      expect(pushState(a, 'big').status).toBe('pushed');

      const b = clone('b');
      expect(pullState(b).status).toBe('restored');
      expect(fs.readFileSync(path.join(b, '.blackhole/staged/1/big.bin')).equals(big)).toBe(true);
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

      write(a, { '.blackhole/queue.json': '{"issues":{"2":{"status":"ready"}}}' });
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

  test('of two pushes the server holds at the same time, the loser of the ref merges and retries', () => {
    withRemote((clone) => {
      const a = clone('a');
      const b = clone('b');
      const queue = (issues: Record<string, unknown>) => ({ '.blackhole/queue.json': JSON.stringify({ refreshed_at: 't', issues }, null, 2) });
      write(a, queue({ '1': { status: 'ready' } }));
      expect(pushState(a, 'init').status).toBe('pushed');
      expect(pullState(b, { force: true }).status).toBe('restored');
      write(a, queue({ '1': { status: 'ready' }, '2': { status: 'ready' } }));
      write(b, queue({ '1': { status: 'ready' }, '3': { status: 'ready' } }));

      // Both pushes sit in the hook before either moves the ref, so the server refuses the second one.
      const root = path.dirname(a);
      const arrived = path.join(root, 'arrived');
      fs.mkdirSync(arrived);
      fs.writeFileSync(path.join(root, 'remote.git', 'hooks', 'pre-receive'), `#!/bin/sh\ntouch "${arrived}/$$"\ni=0\nwhile [ "$(ls "${arrived}" | wc -l)" -lt 2 ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n`, { mode: 0o755 });
      const script = path.join(root, 'push.ts');
      fs.writeFileSync(script, `import { pushState } from ${JSON.stringify(path.join(import.meta.dir, 'state-branch.ts'))};\nconsole.log(pushState(process.argv[2], 'slot').status);\n`);
      const both = spawnSync('sh', ['-c', '"$0" "$1" "$2" & first=$!; "$0" "$1" "$3"; second=$?; wait $first && exit $second', process.execPath, script, a, b], { encoding: 'utf-8' });
      expect(both.stderr).toBe('');
      expect(both.status).toBe(0);

      const verify = clone('verify');
      expect(pullState(verify).status).toBe('restored');
      const merged = JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/queue.json'), 'utf-8'));
      expect(Object.keys(merged.issues).sort()).toEqual(['1', '2', '3']);
    });
  });

  test('a push that meets the ref lock of another push retries until the lock is gone, within its bound', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, STATE);
      expect(pushState(a, 'init').status).toBe('pushed');
      write(a, { '.blackhole/campaign-checkpoint.md': 'next\n' });
      const lock = path.join(path.dirname(a), 'remote.git', 'refs', 'heads', `${STATE_BRANCH}.lock`);
      fs.writeFileSync(lock, '');
      const attempts: number[] = [];
      expect(() => pushState(a, 'held', 'origin', { maxRetries: 1, onBeforePush: (n) => attempts.push(n) })).toThrow('cannot lock ref');
      expect(attempts).toEqual([0, 1]);
      expect(pushState(a, 'freed', 'origin', { onBeforePush: (n) => n === 1 && fs.rmSync(lock) }).status).toBe('pushed');
    });
  });

  test('a push the server refuses with the branch unmoved fails at once', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, STATE);
      fs.writeFileSync(path.join(path.dirname(a), 'remote.git', 'hooks', 'pre-receive'), '#!/bin/sh\necho "no state here" >&2\nexit 1\n', { mode: 0o755 });
      const attempts: number[] = [];
      expect(() => pushState(a, 'refused', 'origin', { onBeforePush: (n) => attempts.push(n) })).toThrow('no state here');
      expect(attempts).toEqual([0]);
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

  const mergedEntry = (base: object, local: object, remote: object) =>
    (mergeQueueJson({ issues: { '1': base } }, { issues: { '1': local } }, { issues: { '1': remote } }).issues as Record<string, Record<string, unknown>>)['1'];

  test('an entry one clone dispatched while the other began to wait for acceptance waits, whichever side is local', () => {
    const base = { status: 'ready', phase: 'implement', notes: null };
    const dispatched = { ...base, status: 'in-flight', dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: 'x' } };
    const waiting = asHeld(base, OUTSIDE_AUTHOR);
    for (const [local, remote] of [[dispatched, waiting], [waiting, dispatched]]) {
      expect(mergedEntry(base, local, remote)).toMatchObject({ status: 'blocked', awaiting_acceptance: true, notes: OUTSIDE_AUTHOR });
      expect(mergedEntry(base, local, remote).dispatch).toBeUndefined();
    }
  });

  test.each([null, INGEST_NOTE, 'ci-red'])('a block one clone wrote on running work (note %p) lies under the wait the other began, with its status', (notes) => {
    const base = { status: 'in-flight', phase: 'review', pr: 7, notes };
    const blocked = { ...base, status: 'blocked', notes: 'awaiting-user: which one?' };
    const waiting = asHeld(base, OUTSIDE_AUTHOR);
    for (const [local, remote] of [[blocked, waiting], [waiting, blocked]]) {
      expect(mergedEntry(base, local, remote)).toMatchObject({ status: 'blocked', notes: OUTSIDE_AUTHOR, held_from: { status: 'blocked', notes: blocked.notes } });
    }
    expect(mergedEntry(base, { ...base, pr: 8 }, waiting)).toEqual({ ...waiting, pr: 8 });
  });

  test('an acceptance on one side ends the wait and gives back the wait that lay under it', () => {
    const gated = { status: 'blocked', phase: 'plan', notes: 'awaiting-user: which one?' };
    for (const under of [{ status: 'ready', phase: 'plan', notes: null }, gated]) {
      const waiting = asHeld(under, OUTSIDE_AUTHOR);
      const accepted = { ...under, accepted_text: 'd' };
      for (const [local, remote] of [[waiting, accepted], [accepted, waiting]]) expect(mergedEntry(waiting, local, remote)).toEqual(accepted);
    }
    // One clone laid the hold over the owner's gate while the other answered that gate.
    const answered = { ...gated, status: 'ready', notes: null };
    for (const [local, remote] of [[asHeld(gated, OUTSIDE_AUTHOR), answered], [answered, asHeld(gated, OUTSIDE_AUTHOR)]]) {
      expect(mergedEntry(gated, local, remote)).toMatchObject({ status: 'blocked', awaiting_acceptance: true, notes: OUTSIDE_AUTHOR });
    }
  });

  test('the note one clone wrote survives the hold the other laid over the ingest note', () => {
    const fresh = { status: 'ready', phase: 'handle', notes: INGEST_NOTE };
    const gated = { status: 'blocked', phase: 'plan', notes: 'awaiting-user: which one?' };
    const waiting = asHeld(fresh, OUTSIDE_AUTHOR);
    for (const [local, remote] of [[waiting, gated], [gated, waiting]]) {
      expect(mergedEntry(fresh, local, remote)).toMatchObject({ status: 'blocked', notes: OUTSIDE_AUTHOR, held_from: { status: 'blocked', notes: gated.notes } });
    }
  });

  test('an entry one clone finished while the other holds it stays finished and keeps the mark', () => {
    const waiting = asHeld({ status: 'ready', phase: 'handle', notes: null }, OUTSIDE_AUTHOR);
    const done = asHeld({ status: 'closed', phase: 'done', notes: null }, OUTSIDE_AUTHOR);
    for (const [local, remote] of [[waiting, done], [done, waiting]]) expect(mergedEntry(waiting, local, remote)).toMatchObject({ status: 'closed', phase: 'done', awaiting_acceptance: true });
  });

  test('an entry both clones added waits when either one holds it, and the write guard takes it', () => {
    const accepted = { status: 'ready', phase: 'handle', notes: null, accepted_text: 'd' };
    const waiting = asHeld({ status: 'ready', phase: 'handle', notes: null }, OUTSIDE_AUTHOR);
    for (const [local, remote] of [[accepted, waiting], [waiting, accepted]]) {
      const merged = mergeQueueJson({ issues: {} }, { issues: { '1': local } }, { issues: { '1': remote } });
      expect((merged.issues as Record<string, unknown>)['1']).toMatchObject({ status: 'blocked', awaiting_acceptance: true, notes: OUTSIDE_AUTHOR });
      withTempDir('state-merge-', (dir) => {
        const tmpPath = path.join(dir, 'queue.json.tmp');
        fs.writeFileSync(tmpPath, JSON.stringify(merged));
        expect(validateStateWrite({ tmpPath, livePath: path.join(dir, 'queue.json'), entityKey: 'issues' })).toEqual({ ok: true });
      });
    }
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

  describe('a field removed on one side of a 3-way merge', () => {
    const entry = { status: 'in_progress', dispatch: { at: 't1' }, last_review: { verdict: 'approved' }, initiative: 'I-1', milestone_id: 'M-1', pr_facts: { read_at: 't1' } };
    const released = { status: 'ready', pr_facts: { read_at: 't1' } };
    const refreshed = { ...entry, pr_facts: { read_at: 't2' } };
    const merged = { status: 'ready', pr_facts: { read_at: 't2' } };
    const queue = (issue: unknown, top: Record<string, unknown> = {}) => ({ ...top, issues: { '7': issue } });
    const row = { id: 'F-00001', issue_ref: 7, vcode: 'V-X-01', file: 'a.ts', line: 1, summary: 's', status: 'open' };
    const ledger = (r: unknown, top: Record<string, unknown> = {}) => ({ ...top, findings: [r], next_id: 2 });

    test.each([
      ['a body line removed, and a queue edge added', { depends_on: [2], body_deps: [2] }, { depends_on: [] }, { depends_on: [2, 9], body_deps: [2] }, { depends_on: [9] }],
      ['the body edges recorded, and a queue edge added', { depends_on: [2] }, { depends_on: [2], body_deps: [2] }, { depends_on: [2, 9] }, { depends_on: [2, 9], body_deps: [2] }],
      ['an edge added on each side', { depends_on: [] }, { depends_on: [3], body_deps: [3] }, { depends_on: [9] }, { depends_on: [3, 9], body_deps: [3] }],
    ])('dependency edges merge one by one, whichever side is local: %s', (_name, base, one, other, want) => {
      const edges = (local: unknown, remote: unknown) => {
        const entry = (mergeQueueJson(queue(base), queue(local), queue(remote)).issues as Record<string, { depends_on: number[] }>)['7']!;
        return { ...entry, depends_on: [...entry.depends_on].sort() };
      };
      expect(edges(one, other)).toEqual(want);
      expect(edges(other, one)).toEqual(want);
    });

    test('stays removed from a queue entry, whichever side removed it (#2870)', () => {
      expect(mergeQueueJson(queue(entry), queue(released), queue(refreshed)).issues).toEqual({ '7': merged });
      expect(mergeQueueJson(queue(entry), queue(refreshed), queue(released)).issues).toEqual({ '7': merged });
    });

    test('stays removed from a ledger row and from the top level of both files (#2870)', () => {
      const noted = { ...row, note: 'n' };
      const fixed = { ...noted, status: 'fixed' };
      for (const [local, remote] of [[row, fixed], [fixed, row]]) {
        expect(mergeFindingsLedgerJson(ledger(noted), ledger(local), ledger(remote)).findings).toEqual([{ ...row, status: 'fixed' }]);
      }
      const top = { note: 'n' };
      for (const [local, remote] of [[{}, top], [top, {}]]) {
        expect(mergeQueueJson(queue(released, top), queue(released, local), queue(released, remote))).not.toHaveProperty('note');
        expect(mergeFindingsLedgerJson(ledger(row, top), ledger(row, local), ledger(row, remote))).not.toHaveProperty('note');
      }
    });

    test('comes back with the edit the other side made to it (#2870)', () => {
      const base = queue({ status: 'ready', note: 'a' });
      const removed = queue({ status: 'ready' });
      const edited = queue({ status: 'ready', note: 'b' });
      expect(mergeQueueJson(base, removed, edited).issues).toEqual(edited.issues);
      expect(mergeQueueJson(base, edited, removed).issues).toEqual(edited.issues);
      const cleared = queue({ status: 'ready', note: null });
      expect(mergeQueueJson(base, cleared, edited).issues).toEqual(cleared.issues);
    });

    test('is not inferred from absence when there is no base (#2870)', () => {
      const noted = { ...row, note: 'n' };
      for (const [local, remote] of [[released, entry], [entry, released]]) {
        expect(mergeQueueJson(undefined, queue(local), queue(remote)).issues).toEqual({ '7': expect.objectContaining({ dispatch: entry.dispatch, initiative: 'I-1' }) });
      }
      for (const [local, remote] of [[row, noted], [noted, row]]) {
        expect(mergeFindingsLedgerJson(undefined, ledger(local), ledger(remote)).findings).toEqual([noted]);
        expect(mergeQueueJson(undefined, queue(released, local), queue(released, remote))).toHaveProperty('note', 'n');
      }
    });
  });

  describe('entry fields the write guard couples', () => {
    const grouped = (lead: number, members: number[], size = members.length) =>
      Object.fromEntries([1, 2, 3].slice(0, size).map((n) => [n, members.includes(n) ? { status: 'ready', group_id: `grp-${lead}`, group_lead: lead, group_members: members } : { status: 'ready' }]));
    const groupQueue = (issues: unknown) => ({ issues });
    const planned = (milestone?: string) => ({
      issues: { '7': { status: 'ready', ...(milestone ? { initiative: 'I', milestone_id: milestone } : {}) } },
      initiatives: { I: { topic: 't', status: 'active', milestones: ['M1', 'M2', 'M3'].map((id) => ({ id, status: 'pending', issues: [7] })) } },
    });
    const refusalOf = (merged: unknown, remote: unknown): string | null => {
      let reason: string | null = null;
      withTempDir('bh-merge-guard-', (dir) => {
        const [livePath, tmpPath] = [path.join(dir, 'queue.json'), path.join(dir, 'queue.json.tmp')];
        fs.writeFileSync(livePath, JSON.stringify(remote));
        fs.writeFileSync(tmpPath, JSON.stringify(merged));
        const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues', allowJumps: true });
        if (!result.ok) reason = result.reason;
      });
      return reason;
    };

    test('a re-planned milestone wins over a removed initiative as one pair (#2870)', () => {
      for (const [local, remote] of [[planned(), planned('M2')], [planned('M2'), planned()]]) {
        const merged = mergeQueueJson(planned('M1'), local, remote);
        expect(merged.issues).toEqual(planned('M2').issues);
        expect(refusalOf(merged, remote)).toBeNull();
      }
    });

    test('a group that gained a member wins over its dissolution as one record (#2870)', () => {
      const dissolved = groupQueue(grouped(1, [], 3));
      const bigger = groupQueue(grouped(1, [1, 2, 3]));
      for (const [local, remote] of [[dissolved, bigger], [bigger, dissolved]]) {
        const merged = mergeQueueJson(groupQueue(grouped(1, [1, 2], 3)), local, remote);
        expect(merged.issues).toEqual(bigger.issues);
        expect(refusalOf(merged, remote)).toBeNull();
      }
    });

    const families = {
      'initiative and milestone_id': [planned(), planned('M1'), planned('M2'), planned('M3')],
      'group_id, group_lead and group_members': [grouped(1, [], 2), grouped(1, [1, 2]), grouped(2, [1, 2]), grouped(1, [2, 1])].map(groupQueue),
    };
    for (const [name, states] of Object.entries(families)) {
      test(`${name} come whole from one side in every combination (#2870)`, () => {
        for (const base of states) {
          for (const local of states) {
            for (const remote of states) {
              const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
              const bare = states[0];
              const expected = same(local, base) ? remote : same(remote, base) ? local : same(local, bare) ? remote : local;
              const merged = mergeQueueJson(base, local, remote);
              expect(merged.issues).toEqual(expected!.issues);
              expect(refusalOf(merged, remote)).toBeNull();
            }
          }
        }
      }, 30000);
    }

    const roster = (...groups: number[][]) => {
      const out: Record<string, object> = Object.fromEntries([1, 2, 3, 4].map((n) => [n, { status: 'ready' }]));
      for (const members of groups) for (const n of members) out[n] = { status: 'ready', group_id: `grp-${members[0]}`, group_lead: members[0], group_members: members };
      return groupQueue(out);
    };
    const settle = (base: unknown, local: unknown, remote: unknown) => {
      const said: string[] = [];
      const merged = mergeQueueJson(base, local, remote, (line) => said.push(line));
      expect(refusalOf(merged, remote)).toBeNull();
      return { issues: merged.issues, said };
    };

    test('two sides that add a different member to one group take the local group whole (#2889)', () => {
      const { issues, said } = settle(roster([1, 2]), roster([1, 2, 3]), roster([1, 2, 4]));
      expect(issues).toEqual(roster([1, 2, 3]).issues);
      expect(said).toEqual(['Merged queue.json: group of #1, #2, #3, #4 taken from the local copy']);
    });

    test('one side removing a member while the other adds one takes the local group whole (#2889)', () => {
      const [base, removed, added] = [roster([1, 2, 3]), roster([1, 2]), roster([1, 2, 3, 4])];
      expect(settle(base, removed, added).issues).toEqual(removed.issues);
      expect(settle(base, added, removed).issues).toEqual(added.issues);
    });

    test('two groups that no single side can hold are dissolved, never an entry lost (#2889)', () => {
      const broken = (member: number) => groupQueue({ '1': { status: 'ready', group_id: 'g', group_lead: 1, group_members: [1, member] }, '2': { status: 'ready' }, '3': { status: 'ready' } });
      const said: string[] = [];
      const merged = mergeQueueJson(undefined, broken(2), broken(3), (line) => said.push(line));
      expect(merged.issues).toEqual({ '1': { status: 'ready' }, '2': { status: 'ready' }, '3': { status: 'ready' } });
      expect(said).toEqual(['Merged queue.json: group of #1, #2, #3 dissolved, neither copy fits']);
    });

    test('a re-plan of an entry whose initiative the other side removed leaves the initiative (#2889)', () => {
      const removed = { issues: planned().issues, initiatives: {} };
      for (const [local, remote, from] of [[removed, planned('M2'), 'local'], [planned('M2'), removed, 'remote']] as const) {
        const { issues, said } = settle(planned('M1'), local, remote);
        expect(issues).toEqual(removed.issues);
        expect(said).toEqual([`Merged queue.json: initiative and milestone of #7 taken from the ${from} copy`]);
      }
    });

    test('a tag neither side can hold is dropped, the entry kept (#2889)', () => {
      const base = planned('M1');
      const gone = { issues: planned('M1').issues, initiatives: {} };
      const said: string[] = [];
      const merged = mergeQueueJson(base, gone, { ...gone, issues: planned('M2').issues }, (line) => said.push(line));
      expect(merged.issues).toEqual(planned().issues);
      expect(said).toEqual(['Merged queue.json: #7 left its initiative, neither copy fits']);
    });

    test('a side without the initiatives section removes none of it (#2870)', () => {
      const base = planned('M1');
      const without = { issues: base.issues };
      for (const [local, remote] of [[without, base], [base, without]]) {
        expect(mergeQueueJson(base, local, remote).initiatives).toEqual(base.initiatives);
      }
    });
  });

  describe('initiatives', () => {
    const plan = (status: string, m1: string, over: object = {}, issues = [1]) => ({ topic: 't', status, milestones: [{ id: 'M1', issues, status: m1 }], ...over });
    const merge = (base: object | null, local: object, remote: object) => {
      const queue = (a: object) => ({ issues: { '1': { status: 'ready' } }, initiatives: { a } });
      return (mergeQueueJson(base && queue(base), queue(local), queue(remote)).initiatives as Record<string, { status: string; pause_reason?: string; brief?: object; milestones: Array<{ status: string }> }>).a;
    };
    const both = (a: ReturnType<typeof merge>) => [a.status, a.milestones[0].status];

    test('what one copy ended stays ended while the other changed something else, with or without a base', () => {
      const base = plan('active', 'in-flight');
      const edited = plan('active', 'in-flight', { brief: { problem: 'p' } });
      const ended = plan('done', 'merged');
      for (const b of [base, null]) {
        expect(both(merge(b, edited, ended))).toEqual(['done', 'merged']);
        expect(both(merge(b, ended, edited))).toEqual(['done', 'merged']);
      }
      expect(merge(base, edited, ended).brief).toEqual({ problem: 'p' });
    });

    test('a milestone id that now lists other issues is another plan', () => {
      expect(both(merge(plan('active', 'pending'), plan('active', 'pending', {}, [2]), plan('active', 'closed')))).toEqual(['active', 'pending']);
    });

    test('a pause holds with its reason, until the owner resumes it', () => {
      const paused = plan('paused', 'in-flight', { pause_reason: 'rule' });
      const edited = plan('active', 'in-flight', { brief: { problem: 'p' } });
      for (const a of [merge(plan('active', 'in-flight'), edited, paused), merge(plan('active', 'in-flight'), paused, edited)]) expect(a).toMatchObject({ status: 'paused', pause_reason: 'rule' });
      const resumed = merge(paused, plan('active', 'in-flight', { resumed_at: '2026-12-01T00:00:00Z' }), paused);
      expect(resumed.status).toBe('active');
      expect(resumed.pause_reason).toBeUndefined();
    });

    test('two copies claiming different milestones of one initiative keep both claims and their milestone fields (#3723)', () => {
      const m1 = (over: object = {}) => ({ id: 'M1', issues: [1], status: 'pending', ...over });
      const m2 = (over: object = {}) => ({ id: 'M2', issues: [2, 3], status: 'pending', ...over });
      const ini = (milestones: object[]) => ({ topic: 't', status: 'active', milestones });
      const base = ini([m1(), m2()]);
      const claimed1 = ini([m1({ status: 'in-flight', pr: 11 }), m2()]);
      const claimed2 = ini([m1(), m2({ status: 'in-flight', pr: 22, dropped: [{ issue: 3, reason: 'closed', at: '2026-12-01T00:00:00Z' }] })]);
      const expected = [m1({ status: 'in-flight', pr: 11 }), m2({ status: 'in-flight', pr: 22, dropped: [{ issue: 3, reason: 'closed', at: '2026-12-01T00:00:00Z' }] })];
      expect(merge(base, claimed1, claimed2).milestones).toEqual(expected);
      expect(merge(base, claimed2, claimed1).milestones).toEqual(expected);
    });

    test('a milestone that ended before both copies changed the initiative is not reopened by a stale copy', () => {
      const ini = (m1: string, m2: string) => ({ topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1], status: m1 }, { id: 'M2', issues: [2], status: m2 }] });
      for (const ended of ['merged', 'closed']) {
        const base = ini(ended, 'pending');
        const claimed = ini(ended, 'in-flight');
        for (const stale of [ini('pending', 'pending'), ini('in-flight', 'pending')]) {
          expect(merge(base, claimed, stale).milestones).toEqual(claimed.milestones);
          expect(merge(base, stale, claimed).milestones).toEqual(claimed.milestones);
        }
      }
    });

    test('two depends_on edits that close a cycle together leave the local milestones whole', () => {
      const ini = (m1: object, m2: object) => ({ topic: 't', status: 'active', milestones: [{ id: 'M1', issues: [1], status: 'pending', ...m1 }, { id: 'M2', issues: [2], status: 'pending', ...m2 }] });
      const base = ini({}, {});
      const m1Waits = ini({ depends_on: ['M2'] }, {});
      const m2Waits = ini({}, { depends_on: ['M1'] });
      expect(merge(base, m1Waits, m2Waits).milestones).toEqual(m1Waits.milestones);
      expect(merge(base, m2Waits, m1Waits).milestones).toEqual(m2Waits.milestones);
      expect(merge(base, m1Waits, ini({}, { status: 'in-flight' })).milestones).toEqual(ini({ depends_on: ['M2'] }, { status: 'in-flight' }).milestones);
    });

    test('a redesigned milestone plan wins whole over an in-flight claim on the old plan (#3723)', () => {
      const ini = (milestones: object[]) => ({ topic: 't', status: 'active', milestones });
      const base = ini([{ id: 'M1', issues: [1], status: 'pending' }, { id: 'M2', issues: [2], status: 'pending' }]);
      const redesigned = ini([{ id: 'M1', issues: [1], status: 'pending' }, { id: 'M2', issues: [2], status: 'pending' }, { id: 'M3', issues: [3], status: 'pending' }]);
      const claimed2 = ini([{ id: 'M1', issues: [1], status: 'pending' }, { id: 'M2', issues: [2], status: 'in-flight' }]);
      expect(merge(base, redesigned, claimed2).milestones).toEqual(redesigned.milestones);
    });

    test('one that only one copy has is kept, unless the other removed it', () => {
      const queue = (initiatives: object) => ({ issues: { '1': { status: 'ready' } }, initiatives });
      const a = plan('active', 'pending');
      expect(mergeQueueJson(queue({}), queue({}), queue({ a })).initiatives).toEqual({ a });
      expect(mergeQueueJson(queue({ a }), queue({}), queue({ a })).initiatives).toEqual({});
    });
  });

  test('an issue one side finished stays finished, whichever side it is and with no base to compare', () => {
    const at = (entry: Record<string, unknown>) => ({ issues: { '1': { title: 't', ...entry } } });
    const base = at({ status: 'in-flight', phase: 'review' });
    const done = at({ status: 'merged', phase: 'done' });
    const again = at({ status: 'ready', phase: 'handle', dispatch: { at: 'x' } });
    for (const merged of [mergeQueueJson(base, done, again), mergeQueueJson(base, again, done), mergeQueueJson(undefined, again, done)]) {
      expect(merged.issues).toEqual({ '1': { title: 't', status: 'merged', phase: 'done' } });
    }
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

  describe('two clones that minted the same id', () => {
    const finding = (id: string, summary: string, extra: Record<string, unknown> = {}) => ({ id, vcode: 'V-CORRECT-01', file: 'a.ts', line: 1, summary, status: 'open', ...extra });
    const shared = finding('F-00001', 'shared');
    const base = { next_id: 2, findings: [shared] };
    const summaries = (m: Record<string, unknown>) => (m.findings as Array<{ id: string; summary: string }>).map((f) => [f.id, f.summary]);

    test('keep both findings; the local one takes the next free id and names its old one', () => {
      const local = { next_id: 4, findings: [shared, finding('F-00002', 'local two'), finding('F-00003', 'local three')] };
      const remote = { next_id: 3, findings: [shared, finding('F-00002', 'remote two')] };
      const merged = mergeFindingsLedgerJson(base, local, remote);
      expect(summaries(merged)).toEqual([['F-00001', 'shared'], ['F-00002', 'remote two'], ['F-00003', 'local three'], ['F-00004', 'local two']]);
      expect((merged.findings as unknown[]).at(-1)).toMatchObject({ renumbered_from: ['F-00002'] });
      expect(merged.next_id).toBe(5);
    });

    test('keep the same finding recorded on two different issues', () => {
      const missing = (issue_ref: number) => ({ id: 'F-00002', vcode: 'V-TEST-12', summary: 'PR body has no ## Proof section', status: 'open', issue_ref });
      const merged = mergeFindingsLedgerJson(base, { next_id: 3, findings: [shared, missing(22)] }, { next_id: 3, findings: [shared, missing(11)] });
      expect((merged.findings as Array<{ id: string; issue_ref?: number }>).slice(1).map((f) => [f.id, f.issue_ref])).toEqual([['F-00002', 11], ['F-00003', 22]]);
    });

    test('a row without an id that both sides hold is kept once', () => {
      const noId = { vcode: 'V-CORRECT-01', summary: 'no id' };
      const side = { next_id: 2, findings: [shared, noId] };
      expect(mergeFindingsLedgerJson(base, side, { ...side, next_id: 3 }).findings).toEqual([shared, noId]);
    });

    test('a second collision keeps every id it was cited under', () => {
      const local = { next_id: 3, findings: [shared, finding('F-00002', 'local', { renumbered_from: ['F-00001'] })] };
      const remote = { next_id: 3, findings: [shared, finding('F-00002', 'remote')] };
      expect((mergeFindingsLedgerJson(base, local, remote).findings as unknown[]).at(-1)).toMatchObject({ id: 'F-00003', renumbered_from: ['F-00001', 'F-00002'] });
    });

    test('one finding edited on both sides stays one row, with or without a base', () => {
      const local = { next_id: 3, findings: [shared, finding('F-00002', 'same', { status: 'resolved' })] };
      const remote = { next_id: 3, findings: [shared, finding('F-00002', 'same', { note: 'seen' })] };
      for (const from of [base, undefined]) {
        const merged = mergeFindingsLedgerJson(from, local, remote);
        expect(summaries(merged)).toEqual([['F-00001', 'shared'], ['F-00002', 'same']]);
        expect((merged.findings as unknown[])[1]).toMatchObject({ status: 'resolved', note: 'seen' });
      }
    });

    test('keep the routing decisions of both sides', () => {
      const routed = (id: string, issue_ref: number) => ({ id, issue_ref, trigger: 'initial', created_at: `2026-12-10T10:0${issue_ref}:00Z` });
      const withRoutes = (...rows: unknown[]) => ({ ...base, next_routing_id: rows.length + 1, routing_decisions: rows });
      const merged = mergeFindingsLedgerJson(
        withRoutes(routed('R-00001', 1)),
        withRoutes(routed('R-00001', 1), routed('R-00002', 2)),
        withRoutes(routed('R-00001', 1), routed('R-00002', 3)),
      );
      expect((merged.routing_decisions as Array<{ id: string; issue_ref: number }>).map((r) => [r.id, r.issue_ref])).toEqual([['R-00001', 1], ['R-00002', 3], ['R-00003', 2]]);
      expect(merged.next_routing_id).toBe(4);
    });

    test('a counter that lags behind the ids never hands out a used one', () => {
      const route = (id: string, issue_ref: number) => ({ id, issue_ref });
      const side = (...rows: unknown[]) => ({ ...base, next_routing_id: 1, routing_decisions: rows });
      const merged = mergeFindingsLedgerJson(side(), side(route('R-00007', 1)), side(route('R-00007', 2)));
      expect((merged.routing_decisions as Array<{ id: string }>).map((r) => r.id)).toEqual(['R-00007', 'R-00008']);
    });

    test('a side without routing decisions keeps the other side\'s, also when the base had them', () => {
      const routed = { ...base, next_routing_id: 2, routing_decisions: [{ id: 'R-00001', issue_ref: 1 }] };
      for (const from of [base, routed]) {
        expect(mergeFindingsLedgerJson(from, base, routed)).toMatchObject(routed);
        expect(mergeFindingsLedgerJson(from, routed, base)).toMatchObject(routed);
      }
    });

    test('a field removed on one side stays removed', () => {
      const noted = finding('F-00002', 'two', { note: 'old' });
      const from = { next_id: 3, findings: [shared, noted] };
      const without = { next_id: 3, findings: [shared, finding('F-00002', 'two')] };
      for (const merged of [mergeFindingsLedgerJson(from, without, from), mergeFindingsLedgerJson(from, from, without)]) {
        expect((merged.findings as unknown[])[1]).toEqual(finding('F-00002', 'two'));
      }
    });

    test('survive a real push, and the write guard accepts the result', () => {
      withRemote((clone) => {
        const [a, b] = [clone('a'), clone('b')];
        const ledger = (...rows: unknown[]) => ({ '.blackhole/findings-ledger.json': `${JSON.stringify({ next_id: rows.length + 1, findings: rows }, null, 2)}\n` });
        write(a, ledger(shared));
        pushState(a, 'init');
        pullState(b);
        write(a, ledger(shared, finding('F-00002', 'of a')));
        pushState(a, 'a');
        write(b, ledger(shared, finding('F-00002', 'of b')));
        expect(pushState(b, 'b').status).toBe('pushed');
        const verify = clone('verify');
        pullState(verify);
        expect(summaries(JSON.parse(fs.readFileSync(path.join(verify, '.blackhole/findings-ledger.json'), 'utf-8')))).toEqual([['F-00001', 'shared'], ['F-00002', 'of a'], ['F-00003', 'of b']]);
      });
    });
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

  test('the lines another clone logged survive two pushes of a clone that had no log yet', () => {
    withRemote((clone) => {
      const [a, b] = [clone('a'), clone('b')];
      const queue = (at: string) => `${JSON.stringify({ refreshed_at: at, issues: { '1': { status: 'ready' } } }, null, 2)}\n`;
      const log = '.blackhole/decisions.jsonl';
      const line = (ts: string) => `${JSON.stringify({ ts, action: 'claim' })}\n`;
      write(a, { '.blackhole/queue.json': queue('2026-12-10T10:00:00Z') });
      pushState(a, 'init');
      pullState(b, { force: true });
      write(b, { [log]: line('2026-12-10T10:01:00.000Z') });
      expect(pushState(b, 'b decides').status).toBe('pushed');
      write(a, { '.blackhole/queue.json': queue('2026-12-10T10:02:00Z') });
      expect(pushState(a, 'a without a log').status).toBe('pushed');
      fs.appendFileSync(path.join(a, log), line('2026-12-10T10:03:00.000Z'));
      expect(pushState(a, 'a decides').status).toBe('pushed');
      const verify = clone('verify');
      pullState(verify);
      expect(fs.readFileSync(path.join(verify, log), 'utf-8')).toBe(line('2026-12-10T10:01:00.000Z') + line('2026-12-10T10:03:00.000Z'));
    });
  });

  test('a pull keeps the lines this clone logged and has not pushed, forced or not', () => {
    withRemote((clone) => {
      const [a, b] = [clone('a'), clone('b')];
      const log = '.blackhole/decisions.jsonl';
      const line = (ts: string) => `${JSON.stringify({ ts, action: 'claim' })}\n`;
      const [first, second, third] = ['2026-12-10T10:01:00.000Z', '2026-12-10T10:02:00.000Z', '2026-12-10T10:03:00.000Z'].map(line);
      write(a, { '.blackhole/queue.json': `${JSON.stringify({ refreshed_at: '2026-12-10T10:00:00Z', issues: {} }, null, 2)}\n`, [log]: first });
      pushState(a, 'init');
      write(b, { [log]: second });
      expect(pullState(b).status).toBe('restored');
      expect(fs.readFileSync(path.join(b, log), 'utf-8')).toBe(first + second);
      fs.appendFileSync(path.join(b, log), third);
      pullState(b, { force: true });
      expect(fs.readFileSync(path.join(b, log), 'utf-8')).toBe(first + second + third);
    });
  });

  describe('files with no merge of their own, when another clone pushed in between', () => {
    const queue = (at: string) => `${JSON.stringify({ refreshed_at: at, issues: { '1': { status: 'ready' } } }, null, 2)}\n`;
    const plan = '.blackhole/plans/issue-1.md';
    const read = (repo: string, rel: string) => (fs.existsSync(path.join(repo, rel)) ? fs.readFileSync(path.join(repo, rel), 'utf-8') : null);

    /** `a` and `b` share the base `shared`; `a` then pushes `fromA`, and `b` applies `fromB` and pushes twice. */
    const twoPushes = (shared: Record<string, string>, fromA: (a: string) => void, fromB: (b: string) => void, check: (branch: string, b: string) => void) =>
      withRemote((clone) => {
        const [a, b] = [clone('a'), clone('b')];
        write(a, { '.blackhole/queue.json': queue('2026-12-10T10:00:00Z'), ...shared });
        pushState(a, 'init');
        pullState(b);
        fromA(a);
        expect(pushState(a, 'a').status).toBe('pushed');
        fromB(b);
        write(b, { '.blackhole/queue.json': queue('2026-12-10T10:02:00Z') });
        expect(pushState(b, 'b first').status).toBe('pushed');
        write(b, { '.blackhole/queue.json': queue('2026-12-10T10:03:00Z') });
        expect(pushState(b, 'b second').status).toBe('pushed');
        const branch = clone('verify');
        pullState(branch);
        check(branch, b);
      });

    test('a file only the other clone has survives two pushes, and reaches this disk', () => {
      const added = '.blackhole/plans/issue-10 é.md';
      twoPushes({}, (a) => write(a, { [added]: 'plan of a\n' }), () => {}, (branch, b) => {
        expect(read(branch, added)).toBe('plan of a\n');
        expect(read(b, added)).toBe('plan of a\n');
      });
    });

    test('a file only the other clone changed takes its version', () => {
      twoPushes({ [plan]: 'v1\n' }, (a) => write(a, { [plan]: 'v2 of a\n' }), () => {}, (branch) => expect(read(branch, plan)).toBe('v2 of a\n'));
    });

    test('a file both clones changed keeps the local version', () => {
      twoPushes({ [plan]: 'v1\n' }, (a) => write(a, { [plan]: 'v2 of a\n' }), (b) => write(b, { [plan]: 'v2 of b\n' }), (branch) =>
        expect(read(branch, plan)).toBe('v2 of b\n'));
    });

    test('a file this clone deleted stays deleted, unless the other clone changed it', () => {
      const other = '.blackhole/plans/issue-2.md';
      twoPushes(
        { [plan]: 'v1\n', [other]: 'v1\n' },
        (a) => write(a, { [other]: 'v2 of a\n' }),
        (b) => [plan, other].forEach((rel) => fs.rmSync(path.join(b, rel))),
        (branch) => {
          expect(read(branch, plan)).toBeNull();
          expect(read(branch, other)).toBe('v2 of a\n');
        },
      );
    });

    test('a file that left the branch stays on this disk and returns with the next push', () => {
      twoPushes({ [plan]: 'v1\n' }, (a) => fs.rmSync(path.join(a, plan)), () => {}, (branch, b) => {
        expect([read(branch, plan), read(b, plan)]).toEqual(['v1\n', 'v1\n']);
      });
    });

    test('a push that fails after the merge does not make the next one undo a later remote change', () => {
      withRemote((clone) => {
        const [a, b] = [clone('a'), clone('b')];
        write(a, { '.blackhole/queue.json': queue('2026-12-10T10:00:00Z'), [plan]: 'v1\n' });
        pushState(a, 'init');
        pullState(b);
        write(a, { [plan]: 'v2 of a\n' });
        pushState(a, 'a v2');
        write(b, { '.blackhole/queue.json': queue('2026-12-10T10:01:00Z') });
        expect(() => pushState(b, 'b', 'origin', { onBeforePush: () => { throw new Error('connection lost'); } })).toThrow('connection lost');
        write(a, { [plan]: 'v3 of a\n' });
        expect(pushState(a, 'a v3').status).toBe('pushed');
        expect(pushState(b, 'b retried').status).toBe('pushed');
        const branch = clone('verify');
        pullState(branch);
        expect(read(branch, plan)).toBe('v3 of a\n');
      });
    });

    test.each(['.blackhole/queue.json', '.blackhole/findings-ledger.json', '.blackhole/decisions.jsonl'])('%s missing on this disk is restored, never deleted from the branch', (rel) => {
      const shared = { '.blackhole/findings-ledger.json': '{"next_id":2,"findings":[{"id":"F-00001"}]}', '.blackhole/decisions.jsonl': '{"ts":"2026-12-10T10:00:00Z"}\n' };
      withRemote((clone) => {
        const a = clone('a');
        write(a, { '.blackhole/queue.json': queue('2026-12-10T10:00:00Z'), ...shared });
        pushState(a, 'init');
        const before = read(a, rel);
        fs.rmSync(path.join(a, rel));
        write(a, { [plan]: 'v1\n' });
        expect(pushState(a, 'next').status).toBe('pushed');
        const branch = clone('verify');
        pullState(branch);
        expect([read(branch, rel), read(a, rel)]).toEqual([before, before]);
      });
    });

    test.each([
      ['a directory', '.blackhole/plans'],
      ['a file', plan],
    ])('a push is refused while %s the branch holds is a symlink here', (_name, link) => {
      withRemote((clone) => {
        const [a, b] = [clone('a'), clone('b')];
        const outside = path.join(path.dirname(b), 'outside');
        write(a, { '.blackhole/queue.json': queue('2026-12-10T10:00:00Z') });
        pushState(a, 'init');
        pullState(b);
        fs.mkdirSync(outside);
        fs.mkdirSync(path.dirname(path.join(b, link)), { recursive: true });
        fs.symlinkSync(outside, path.join(b, link));
        write(a, { [plan]: 'v1\n' });
        pushState(a, 'a adds');
        write(b, { '.blackhole/queue.json': queue('2026-12-10T10:01:00Z') });
        expect(() => pushState(b, 'b')).toThrow(`${plan} is on blackhole/state but behind a symlink here`);
        expect(fs.readdirSync(outside)).toEqual([]);
        const branch = clone('verify');
        pullState(branch);
        expect(read(branch, plan)).toBe('v1\n');
      });
    });

    test('a machine-local file an older build left on the branch is not written to this disk', () => {
      withRemote((clone) => {
        const [a, b] = [clone('a'), clone('b')];
        write(a, { '.blackhole/queue.json': queue('2026-12-10T10:00:00Z'), '.blackhole/run-context.json': '{"machine":"a"}' });
        runGit(a, ['switch', '--quiet', '--orphan', STATE_BRANCH]);
        runGit(a, ['add', '--force', '.blackhole']);
        runGit(a, ['commit', '--quiet', '-m', 'old build']);
        runGit(a, ['push', '--quiet', 'origin', STATE_BRANCH]);
        write(b, { '.blackhole/queue.json': queue('2026-12-10T10:01:00Z') });
        expect(pushState(b, 'b').status).toBe('pushed');
        expect(read(b, '.blackhole/run-context.json')).toBeNull();
      });
    });
  });

  test('two append-only logs merge to every line once, in time order', () => {
    const line = (ts: string, action: string) => `${JSON.stringify({ ts, action })}\n`;
    const [a, b, c] = [line('2026-12-20T10:00:00.000Z', 'claim'), line('2026-12-21T10:00:00.000Z', 'pause'), line('2026-12-22T10:00:00.000Z', 'merge')];
    expect(mergeAppendOnlyLog(a + c, a + b)).toBe(a + b + c);
    expect(mergeAppendOnlyLog('', a)).toBe(a);
  });

  test('pullState and writeBaseTip write via PID-scoped temp files and rename atomically', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, { '.blackhole/queue.json': '{"issues":{}}\n' });
      expect(pushState(a, 'seed').status).toBe('pushed');

      const b = clone('b');
      const renames: Array<[string, string]> = [];
      const origRename = fs.renameSync;
      const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        renames.push([String(from), String(to)]);
        return origRename(from, to);
      });
      try {
        expect(pullState(b).status).toBe('restored');
      } finally {
        spy.mockRestore();
      }

      const queueAbs = path.join(b, '.blackhole/queue.json');
      const baseTipAbs = path.join(b, '.blackhole/.tmp/state-branch-base');
      expect(renames).toContainEqual([`${queueAbs}.${process.pid}.tmp`, queueAbs]);
      expect(renames).toContainEqual([`${baseTipAbs}.${process.pid}.tmp`, baseTipAbs]);
      expect(fs.existsSync(`${queueAbs}.${process.pid}.tmp`)).toBe(false);
      expect(fs.existsSync(`${baseTipAbs}.${process.pid}.tmp`)).toBe(false);
    });
  });

  test('pullState cleans up PID-scoped temp file and preserves target when rename fails', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, { '.blackhole/queue.json': '{"issues":{"1":{"status":"ready"}}}\n' });
      expect(pushState(a, 'seed').status).toBe('pushed');

      const b = clone('b');
      const original = '{"issues":{"local":{"status":"ready"}}}\n';
      write(b, { '.blackhole/queue.json': original });

      const queueAbs = path.join(b, '.blackhole/queue.json');
      const tmpPath = `${queueAbs}.${process.pid}.tmp`;
      const origRename = fs.renameSync;
      const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (String(to) === queueAbs) throw new Error('simulated rename failure');
        return origRename(from, to);
      });
      try {
        expect(() => pullState(b, { force: true })).toThrow('simulated rename failure');
      } finally {
        spy.mockRestore();
      }

      expect(fs.existsSync(tmpPath)).toBe(false);
      expect(fs.readFileSync(queueAbs, 'utf-8')).toBe(original);
    });
  });

  test('pushState merge writeAtomic cleans up PID-scoped temp file on rename failure', () => {
    withRemote((clone) => {
      const a = clone('a');
      const b = clone('b');
      const queue = (issues: Record<string, unknown>, at: string) => `${JSON.stringify({ refreshed_at: at, issues }, null, 2)}\n`;
      write(a, { '.blackhole/queue.json': queue({ '1': { status: 'ready' } }, '2026-12-10T10:00:00Z') });
      expect(pushState(a, 'init').status).toBe('pushed');
      expect(pullState(b, { force: true }).status).toBe('restored');

      write(a, { '.blackhole/queue.json': queue({ '1': { status: 'merged' } }, '2026-12-10T10:01:00Z') });
      expect(pushState(a, 'remote update').status).toBe('pushed');

      const localContent = queue({ '1': { status: 'ready' }, '2': { status: 'ready' } }, '2026-12-10T10:02:00Z');
      write(b, { '.blackhole/queue.json': localContent });

      const queueAbs = path.join(b, '.blackhole/queue.json');
      const tmpPath = `${queueAbs}.${process.pid}.tmp`;
      const origRename = fs.renameSync;
      const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (String(to) === queueAbs) throw new Error('simulated merge rename failure');
        return origRename(from, to);
      });
      try {
        expect(() => pushState(b, 'b push')).toThrow('simulated merge rename failure');
      } finally {
        spy.mockRestore();
      }

      expect(fs.existsSync(tmpPath)).toBe(false);
      expect(fs.readFileSync(queueAbs, 'utf-8')).toBe(localContent);
    });
  });

  test('git() applies gitSpawnGuard and preserves maxBuffer for network commands only', () => {
    const timedOut = () =>
      ({
        status: null,
        stdout: null,
        stderr: null,
        pid: 0,
        output: [],
        signal: 'SIGTERM',
        error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      }) as unknown as ReturnType<typeof childProcess.spawnSync>;

    const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((_cmd: string, args: string[]) => {
      if (args[0] === 'push') return timedOut();
      return { status: 0, stdout: 'ok\n', stderr: '', pid: 1, output: [], signal: null };
    }) as unknown as typeof childProcess.spawnSync);

    try {
      expect(() => git('/repo', ['push', 'origin', 'HEAD:main'])).toThrow('ETIMEDOUT');
      const pushOpts = spy.mock.calls[0]?.[2] as { env: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number };
      expect(pushOpts.env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(pushOpts.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
      expect(pushOpts.maxBuffer).toBe(FORGE_CLI_MAX_BUFFER);

      expect(git('/repo', ['fetch', 'origin'], { CUSTOM_ENV: '1' })).toBe('ok');
      const fetchOpts = spy.mock.calls[1]?.[2] as { env: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number };
      expect(fetchOpts.env.CUSTOM_ENV).toBe('1');
      expect(fetchOpts.env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(fetchOpts.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
      expect(fetchOpts.maxBuffer).toBe(FORGE_CLI_MAX_BUFFER);

      expect(git('/repo', ['rev-parse', 'HEAD'])).toBe('ok');
      const localOpts = spy.mock.calls[2]?.[2] as { env: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number };
      expect(localOpts.timeout).toBeUndefined();
      expect(localOpts.env.GIT_TERMINAL_PROMPT).toBe(process.env.GIT_TERMINAL_PROMPT);
      expect(localOpts.maxBuffer).toBe(FORGE_CLI_MAX_BUFFER);
    } finally {
      spy.mockRestore();
    }
  });
});

type Json = Record<string, any>;
const readState = (repo: string, name: string): Json => JSON.parse(fs.readFileSync(path.join(repo, '.blackhole', name), 'utf-8'));
const writeState = (repo: string, name: string, value: unknown) => write(repo, { [`.blackhole/${name}`]: `${JSON.stringify(value, null, 2)}\n` });

/** Two clones of one remote that both start from `seed`: `a` pushed it, `b` pulled it. */
const twoSlots = (seed: Record<string, unknown>, fn: (a: string, b: string, fresh: () => string) => void) =>
  withRemote((clone) => {
    const a = clone('a');
    for (const [name, value] of Object.entries(seed)) writeState(a, name, value);
    pushState(a, 'seed');
    const b = clone('b');
    pullState(b);
    let n = 0;
    fn(a, b, () => {
      const repo = clone(`verify-${n++}`);
      expect(pullState(repo).status).toBe('restored');
      return repo;
    });
  });

describe('unpublished dispatches against a moved remote (#2936)', () => {
  const ready = { status: 'ready', phase: 'implement' };
  const receiptFor = (issue: number) => {
    const body = { inputs_digest: 'd'.repeat(64), units: [{ id: `acme#${issue}`, role: 'implementer', step: 'implement', steps: ['implement'] }], actions: [], held: [] };
    return { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
  };
  const dispatch = (repo: string, issue: number) => {
    const receipt = receiptFor(issue);
    writeState(repo, 'wave-receipt.json', receipt);
    const queue = readState(repo, 'queue.json');
    queue.issues[issue] = { ...queue.issues[issue], status: 'in-flight', dispatch: { receipt_id: receipt.receipt_id, role: 'implementer', step: 'implement', at: '2026-12-04T00:00:01.000Z' } };
    const installed = installStateFile({ livePath: path.join(repo, '.blackhole/queue.json'), archiveDir: path.join(repo, '.blackhole/archive'), content: JSON.stringify(queue), entityKey: 'issues' });
    expect(installed).toEqual({ ok: true });
  };

  test.each([
    ['one receipt', [1]],
    ['two receipts', [1, 2]],
  ])('the push merges and publishes the stamps of %s', (_name, issues) => {
    const seed = { 'config.json': { repo: 'acme' }, 'queue.json': { issues: { '1': ready, '2': ready, '3': ready } } };
    twoSlots(seed, (a, b, fresh) => {
      for (const issue of issues) dispatch(a, issue);
      const queueB = readState(b, 'queue.json');
      queueB.issues['3'].notes = 'from b';
      writeState(b, 'queue.json', queueB);
      pushState(b, 'b');

      expect(pushState(a, 'a').status).toBe('pushed');
      const published = readState(fresh(), 'queue.json').issues;
      for (const issue of issues) expect(published[issue].status).toBe('in-flight');
      expect(published['3'].notes).toBe('from b');
    });
  });
});

describe('decision files written by two slots (#2936)', () => {
  const row = (text: string, extra: Json = {}) => ({ date: '2026-12-20', text, ...extra });
  const parked = (id: string, question: string, blocks: number[] = []) => ({ id, question, options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, blocks, created_at: '2026-12-20T00:00:00.000Z' });
  const answered = (id: string, question: string, answer: string, refs: number[], date = '2026-12-21') => ({ date, text: `${question} → ${answer}`, refs, id, answer });

  test('owner decisions of both slots survive, on the branch and on both disks', () => {
    twoSlots({ 'owner-decisions.json': { decisions: [row('base')] } }, (a, b, fresh) => {
      writeState(a, 'owner-decisions.json', { decisions: [row('base'), row('PR-7: Hold')] });
      pushState(a, 'a');
      writeState(b, 'owner-decisions.json', { decisions: [row('base'), row('PR-9: Approve')] });
      pushState(b, 'b');
      const texts = (repo: string) => readState(repo, 'owner-decisions.json').decisions.map((d: Json) => d.text);
      expect(texts(fresh())).toEqual(['base', 'PR-7: Hold', 'PR-9: Approve']);
      expect(texts(b)).toEqual(['base', 'PR-7: Hold', 'PR-9: Approve']);
      expect(pushState(a, 'a again').status).toBe('unchanged');
      expect(texts(a)).toEqual(['base', 'PR-7: Hold', 'PR-9: Approve']);
    });
  });

  test.each([
    ['an older local answer goes before a newer published one', '2026-12-21', 'Hold', '2026-12-22', 'Proceed', 'Proceed'],
    ['a newer local answer goes after an older published one', '2026-12-22', 'Proceed', '2026-12-21', 'Hold', 'Proceed'],
  ])('%s', (_name, localDate, localAnswer, remoteDate, remoteAnswer, last) => {
    twoSlots({ 'owner-decisions.json': { decisions: [row('base')] } }, (a, b) => {
      writeState(a, 'owner-decisions.json', { decisions: [row('base'), { date: remoteDate, text: 'remote', refs: [7], answer: remoteAnswer }] });
      pushState(a, 'a');
      writeState(b, 'owner-decisions.json', { decisions: [row('base'), { date: localDate, text: 'local', refs: [7], answer: localAnswer }] });
      pushState(b, 'b');
      expect(readState(b, 'owner-decisions.json').decisions.at(-1).answer).toBe(last);
    });
  });

  test('parked decisions merge by id, and a removal on either side stays removed', () => {
    const seed = { 'pending-decisions.json': { next_id: 4, decisions: [parked('PD-1', 'one?'), parked('PD-2', 'two?'), parked('PD-3', 'three?', [1])] } };
    twoSlots(seed, (a, b, fresh) => {
      writeState(a, 'pending-decisions.json', { next_id: 5, decisions: [parked('PD-2', 'two?', [8]), parked('PD-3', 'three?', [1, 2]), parked('PD-4', 'from a?')] });
      pushState(a, 'a');
      writeState(b, 'pending-decisions.json', { next_id: 4, decisions: [parked('PD-1', 'one?'), parked('PD-3', 'three?', [1, 3])] });
      pushState(b, 'b');
      const file = readState(fresh(), 'pending-decisions.json');
      expect(file.decisions.map((d: Json) => d.id)).toEqual(['PD-3', 'PD-4']);
      expect([...file.decisions[0].blocks].sort()).toEqual([1, 2, 3]);
      expect(file.next_id).toBe(5);
    });
  });

  test('two questions parked under one id are both kept, the local one renumbered', () => {
    twoSlots({ 'pending-decisions.json': { next_id: 1, decisions: [] } }, (a, b, fresh) => {
      writeState(a, 'pending-decisions.json', { next_id: 2, decisions: [parked('PD-1', 'from a?')] });
      pushState(a, 'a');
      writeState(b, 'pending-decisions.json', { next_id: 2, decisions: [parked('PD-1', 'from b?')] });
      pushState(b, 'b');
      const file = readState(fresh(), 'pending-decisions.json');
      expect(file.decisions.map((d: Json) => [d.id, d.question])).toEqual([['PD-1', 'from a?'], ['PD-2', 'from b?']]);
      expect(file.decisions[1].renumbered_from).toEqual(['PD-1']);
      expect(file.next_id).toBe(3);
    });
  });

  test('an id answered locally before publishing is renumbered in the recorded decision too', () => {
    const seed = { 'pending-decisions.json': { next_id: 1, decisions: [] }, 'owner-decisions.json': { decisions: [] } };
    twoSlots(seed, (a, b, fresh) => {
      writeState(a, 'pending-decisions.json', { next_id: 2, decisions: [parked('PD-1', 'from a?')] });
      pushState(a, 'a');
      writeState(b, 'pending-decisions.json', { next_id: 2, decisions: [] });
      writeState(b, 'owner-decisions.json', { decisions: [answered('PD-1', 'from b?', 'Yes', [9])] });
      pushState(b, 'b');
      const repo = fresh();
      expect(readState(repo, 'pending-decisions.json')).toMatchObject({ next_id: 3, decisions: [{ id: 'PD-1', question: 'from a?' }] });
      expect(readState(repo, 'owner-decisions.json').decisions).toMatchObject([{ id: 'PD-2', text: 'from b? → Yes', renumbered_from: ['PD-1'] }]);
    });
  });

  test('a question one slot answered is not asked again by a slot that parked it too', () => {
    const seed = { 'pending-decisions.json': { next_id: 1, decisions: [] }, 'owner-decisions.json': { decisions: [] } };
    twoSlots(seed, (a, b, fresh) => {
      writeState(a, 'pending-decisions.json', { next_id: 2, decisions: [] });
      writeState(a, 'owner-decisions.json', { decisions: [answered('PD-1', 'same?', 'Yes', [9])] });
      pushState(a, 'a');
      writeState(b, 'pending-decisions.json', { next_id: 2, decisions: [parked('PD-1', 'same?', [9])] });
      pushState(b, 'b');
      expect(readState(fresh(), 'pending-decisions.json').decisions).toEqual([]);
    });
  });

  describe('one question parked again for another reason', () => {
    const [first, second] = [
      { ...parked('PD-1', 'resume?', [7]), evidence: 'first reason', created_at: '2026-12-20T00:00:00.000Z' },
      { ...parked('PD-2', 'resume?', [7, 8]), evidence: 'second reason', created_at: '2026-12-21T00:00:00.000Z' },
    ];
    const file = (...decisions: Json[]) => ({ pending: { next_id: 3, decisions } });
    const merge = (local: Json, remote: Json) => (mergeDecisionFiles({}, local, remote).pending as { decisions: Json[] }).decisions;

    test.each([
      ['the later pause is pushed last', first, second],
      ['the later pause is pushed first', second, first],
    ])('the owner is asked with the reason of the later pause when %s', (_name, pushedFirst, pushedLast) => {
      twoSlots({ 'pending-decisions.json': { next_id: 1, decisions: [] } }, (a, b, fresh) => {
        writeState(a, 'pending-decisions.json', file(pushedFirst).pending);
        pushState(a, 'a');
        writeState(b, 'pending-decisions.json', file(pushedLast).pending);
        pushState(b, 'b');
        pushState(a, 'a again');
        for (const repo of [a, b, fresh()]) {
          const { decisions } = readState(repo, 'pending-decisions.json');
          expect(decisions.map((d: Json) => ({ ...d, blocks: [...d.blocks].sort() }))).toEqual([second]);
        }
      });
    });

    test('with the same reason the published row keeps its id and date, so the wait is not reset', () => {
      const again = { ...second, evidence: first.evidence };
      expect(merge(file(again), file(first))).toEqual([{ ...first, blocks: [7, 8] }]);
    });

    test('an answer to the earlier id leaves the later question parked, with the items that answer does not name', () => {
      const answer = { owner: { decisions: [answered('PD-1', 'resume?', 'Yes', [7])] } };
      const waiting = { ...first, blocks: [7, 9] };
      const asked = { ...second, blocks: [7, 8, 9] };
      expect(merge({ ...file(waiting), ...answer }, { ...file(second), owner: { decisions: [] } })).toEqual([asked]);
      expect(merge({ ...file(second), owner: { decisions: [] } }, { ...file(waiting), ...answer })).toEqual([asked]);
    });

    test('an answer to the earlier id is refused once the merge kept the later question', () => {
      twoSlots({ 'config.json': { repo: 'o/r' }, 'pending-decisions.json': { next_id: 1, decisions: [] }, 'owner-decisions.json': { decisions: [] } }, (a, b) => {
        writeState(a, 'pending-decisions.json', file(first).pending);
        pushState(a, 'a');
        writeState(b, 'pending-decisions.json', file(second).pending);
        pushState(b, 'b');
        pushState(a, 'a again');
        const argv = ['resolve', '--id', 'PD-1', '--answer', 'Yes', '--campaign-dir', path.join(a, '.blackhole')];
        expect(() => runRecord(argv, undefined, undefined, undefined, undefined, () => ({ status: 'none', target: null }))).toThrow('that question is now PD-2');
        expect(readState(a, 'owner-decisions.json').decisions).toEqual([]);
      });
    });

    describe('under one id', () => {
      const later = { ...second, id: 'PD-1' };
      const answeredFor = (evidence: string | undefined, refs = [7]) => ({ ...answered('PD-1', 'resume?', 'Yes', refs), ...(evidence ? { evidence } : {}) });
      const slot = (decisions: Json[], owner: Json[] = []) => ({ pending: { next_id: 2, decisions }, owner: { decisions: owner } });
      const mergeSlots = (local: Json, remote: Json) => {
        const moves: Json[] = [];
        const merged = mergeDecisionFiles({}, local, remote, (move) => moves.push(move));
        return { parked: (merged.pending as { decisions: Json[] }).decisions, owner: (merged.owner as { decisions: Json[] }).decisions, moves };
      };

      test('the later reason is asked under the published id when the local row is the older one', () => {
        const { parked: rows, moves } = mergeSlots(slot([{ ...first, blocks: [7, 9] }]), slot([later]));
        expect(rows).toEqual([{ ...later, blocks: [7, 8, 9] }]);
        expect(moves).toMatchObject([{ from: 'PD-1', to: 'PD-1' }]);
      });

      test('the later reason is asked under a new id when the local row is the later one', () => {
        const { parked: rows, moves } = mergeSlots(slot([later]), slot([{ ...first, blocks: [7, 9] }]));
        expect(rows).toEqual([{ ...later, id: 'PD-2', renumbered_from: ['PD-1'], blocks: [7, 9, 8] }]);
        expect(moves).toMatchObject([{ from: 'PD-1', to: 'PD-2' }]);
      });

      test('the same reason stays one row with its id and date', () => {
        const { parked: rows, moves } = mergeSlots(slot([first]), slot([{ ...first, blocks: [8] }]));
        expect(rows).toEqual([{ ...first, blocks: [7, 8] }]);
        expect(moves).toEqual([]);
      });

      test('an answer published for another reason leaves the local question parked under a new id', () => {
        const { parked: rows, owner } = mergeSlots(slot([later]), slot([], [answeredFor(first.evidence)]));
        expect(rows).toEqual([{ ...later, id: 'PD-2', renumbered_from: ['PD-1'] }]);
        expect(owner).toEqual([answeredFor(first.evidence)]);
      });

      test('a local answer for another reason moves to a new id and leaves the published question parked', () => {
        const { parked: rows, owner } = mergeSlots(slot([], [answeredFor(first.evidence)]), slot([later]));
        expect(rows).toEqual([later]);
        expect(owner).toEqual([{ ...answeredFor(first.evidence), id: 'PD-2', renumbered_from: ['PD-1'] }]);
      });

      test('an answer for another reason covers none of the items of a question answered in part', () => {
        const other = { ...answeredFor(first.evidence, [8]), id: 'PD-5' };
        const { parked: rows } = mergeSlots(slot([later], [other]), slot([], [answeredFor(second.evidence)]));
        expect(rows).toMatchObject([{ question: 'resume?', evidence: second.evidence, blocks: [8] }]);
      });

      test('an answer to the question asked without a reason does not settle the one asked with a reason', () => {
        const settled = slot([], [{ ...answeredFor(undefined, [7, 8]), evidence: '' }]);
        expect(mergeSlots(slot([later]), settled)).toMatchObject({ parked: [{ ...later, id: 'PD-2' }], owner: settled.owner.decisions });
        const { parked: rows, owner, moves } = mergeSlots(settled, slot([later]));
        expect(rows).toEqual([later]);
        expect(owner).toMatchObject([{ id: 'PD-2', evidence: '' }]);
        expect(moves).toMatchObject([{ from: 'PD-1', to: 'PD-2', reason: 'no stated reason' }]);
        const { evidence: _none, ...reasonless } = later;
        expect(mergeSlots(slot([reasonless]), settled)).toEqual({ parked: [], owner: settled.owner.decisions, moves: [] });
      });

      test.each([
        ['the same reason', second.evidence],
        ['no recorded reason', undefined],
      ])('an answer with %s settles the question on either side', (_name, evidence) => {
        const settled = slot([], [answeredFor(evidence, [7, 8])]);
        for (const [local, remote] of [[slot([later]), settled], [settled, slot([later])]]) {
          expect(mergeSlots(local!, remote!)).toEqual({ parked: [], owner: settled.owner.decisions, moves: [] });
        }
      });
    });
  });
});

describe('ids and answers after a renumbering merge (#2936)', () => {
  const empty = { 'config.json': { repo: 'o/r' }, 'pending-decisions.json': { next_id: 1, decisions: [] }, 'owner-decisions.json': { decisions: [] } };
  const online: Publisher = (dir, message) => {
    pushState(path.dirname(dir), message);
    return { status: 'pushed', target: STATE_BRANCH };
  };
  const offline: Publisher = () => ({ status: 'failed', target: null, reason: 'offline' });
  const record = (repo: string, publish: Publisher, ...argv: string[]) =>
    runRecord([...argv, '--campaign-dir', path.join(repo, '.blackhole')], new Date('2026-12-21T10:00:00.000Z'), undefined, undefined, undefined, publish);
  const park = (repo: string, publish: Publisher, pr: number, refs = String(pr)) =>
    record(repo, publish, 'park', '--question', `approve PR ${pr}?`, '--options', 'Approve|No', '--recommended', 'No', ...(refs ? ['--refs', refs] : []));
  const resolve = (repo: string, publish: Publisher, id: string, answer: string) => record(repo, publish, 'resolve', '--id', id, '--answer', answer);
  const apply = (repo: string, decision: string, pr: number) => () =>
    runApplyOwnerApproval(['--pr', String(pr), '--expected-head', 'a'.repeat(40), '--decision', decision, '--campaign-dir', path.join(repo, '.blackhole')], {
      env: { BLACKHOLE_OWNER_GH_TOKEN: 'owner' },
      rest: () => ({ status: 500, body: null }),
    });
  /** `twoSlots` on the branch state store, the one whose publish merges. */
  const slots = (fn: (a: string, b: string) => void) =>
    twoSlots(empty, (a, b) => {
      for (const repo of [a, b]) writeState(repo, 'run-context.json', { route: { state_store: 'branch' } });
      fn(a, b);
    });
  const parkedNow = (repo: string) => readState(repo, 'pending-decisions.json').decisions.map((d: Json) => [d.id, d.question, d.blocks]);

  test('park prints the id its own publish left the question under', () => {
    slots((a, b) => {
      park(a, online, 7);
      const out = park(b, online, 9);
      expect(out).toContain('Parked PD-2: approve PR 9?');
      expect(out).toContain('not PD-1');
      expect(resolve(b, online, 'PD-2', 'Approve')).toContain('Resolved PD-2');
      expect(parkedNow(b)).toEqual([['PD-1', 'approve PR 7?', [7]]]);
    });
  });

  test('a question its own publish folds into an id told for another is parked, said so, and not answered through that id', () => {
    slots((a, b) => {
      park(b, offline, 9);
      park(a, online, 7);
      const out = park(b, online, 7);
      expect(out).toContain('Parked PD-1: approve PR 7?');
      expect(out).toContain('PD-1 was last told for "approve PR 9?"');
      expect(() => resolve(b, online, 'PD-1', 'Approve')).toThrow('PD-1 names "approve PR 7?"');
      expect(readState(b, 'owner-decisions.json').decisions).toEqual([]);
    });
  });

  test('resolve refuses an id that names another question once synced, and no approval lands on it', () => {
    slots((a, b) => {
      park(b, offline, 9);
      park(a, online, 7, '');
      resolve(a, online, 'PD-1', 'Approve');
      expect(() => resolve(b, online, 'PD-1', 'No')).toThrow('PD-2');
      expect(parkedNow(b)).toEqual([['PD-2', 'approve PR 9?', [9]]]);
      expect(apply(b, 'PD-1', 9)).toThrow('approve PR 9?');
      expect(resolve(b, online, 'PD-2', 'No')).toContain('Resolved PD-2');
    });
  });

  test('resolve refuses an id a turn-end push renumbered after it was printed', () => {
    slots((a, b) => {
      park(b, offline, 9);
      park(a, online, 7);
      pushState(b, 'turn end');
      expect(() => resolve(b, online, 'PD-1', 'Approve')).toThrow('PD-2');
      expect(readState(b, 'owner-decisions.json').decisions).toEqual([]);
    });
  });

  describe('an id whose question the merge left with another reason', () => {
    const pause = (repo: string, evidence: string, day: string) =>
      writeState(repo, 'pending-decisions.json', {
        next_id: 2,
        decisions: [{ id: 'PD-1', question: 'resume?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, evidence, blocks: [7], created_at: `2026-12-${day}T00:00:00.000Z` }],
      });
    const reasons = (repo: string) => readState(repo, 'pending-decisions.json').decisions.map((d: Json) => [d.id, d.evidence]);

    test.each([
      ['a turn-end push', true],
      ['the sync of resolve itself', false],
    ])('is not answered until `decide` has listed it, when %s merged it', (_name, turnEnd) => {
      slots((a, b) => {
        pause(b, 'first reason', '19');
        record(b, offline, 'decide');
        pause(a, 'second reason', '20');
        pushState(a, 'a');
        if (turnEnd) pushState(b, 'turn end');
        expect(() => resolve(b, online, 'PD-1', 'Yes')).toThrow('PD-1 no longer means "resume? (asked for: first reason)"');
        expect(readState(b, 'owner-decisions.json').decisions).toEqual([]);
        expect(reasons(b)).toEqual([['PD-1', 'second reason']]);
        record(b, online, 'decide');
        expect(resolve(b, online, 'PD-1', 'Yes')).toContain('Resolved PD-1');
      });
    });

    test('is not given a second answer meant for the question answered here', () => {
      slots((a, b) => {
        pause(b, 'first reason', '19');
        resolve(b, offline, 'PD-1', 'Yes');
        pause(a, 'second reason', '20');
        pushState(a, 'a');
        expect(() => resolve(b, online, 'PD-1', 'No')).toThrow('PD-1 no longer means');
        expect(reasons(b)).toEqual([['PD-1', 'second reason']]);
        expect(readState(b, 'owner-decisions.json').decisions).toMatchObject([{ id: 'PD-2', answer: 'Yes', evidence: 'first reason' }]);
      });
    });

    describe('when both copies asked to approve the PR, each for its own reason', () => {
      const ask = (repo: string, reason: string, publish: Publisher, refs = '7') =>
        record(repo, publish, 'park', '--question', 'approve PR 7?', '--options', 'Approve|No', '--recommended', 'No', '--evidence', reason, ...(refs ? ['--refs', refs] : []));
      const approvedElsewhere = (fn: (a: string, b: string) => void, refs = '7') =>
        slots((a, b) => {
          ask(b, 'reason b', offline, refs);
          ask(a, 'reason a', online);
          resolve(a, online, 'PD-1', 'Approve');
          pushState(b, 'turn end');
          fn(a, b);
        });

      describe('and the published one, asked later, kept the id and was approved', () => {
        const approvedUnderKeptId = (fn: (a: string, b: string) => void, refs = '7') =>
          slots((a, b) => {
            const at = (repo: string, reason: string, day: string, publish: Publisher) =>
              runRecord(
                ['park', '--question', 'approve PR 7?', '--options', 'Approve|No', '--recommended', 'No', '--evidence', reason, ...(refs ? ['--refs', refs] : []), '--campaign-dir', path.join(repo, '.blackhole')],
                new Date(`2026-12-${day}T10:00:00.000Z`), undefined, undefined, undefined, publish,
              );
            at(b, 'reason b', '20', offline);
            at(a, 'reason a', '21', online);
            pushState(b, 'turn end');
            resolve(a, online, 'PD-1', 'Approve');
            fn(a, b);
          });

        test('a refusal from the copy told the other reason is recorded, a second approval is not', () => {
          approvedUnderKeptId((_a, b) => {
            expect(() => resolve(b, online, 'PD-1', 'Approve')).toThrow('already answered "Approve"');
            expect(resolve(b, online, 'PD-1', 'No')).toContain('Recorded PD-1 → No');
            expect(apply(b, 'PD-1', 7)).toThrow('was answered "No"');
          });
        });

        test('a refusal from that copy is pointed at the id the question was parked again under', () => {
          approvedUnderKeptId((a, b) => {
            ask(a, 'reason c', online);
            expect(() => resolve(b, online, 'PD-1', 'No')).toThrow('that question is now PD-3');
          });
        });

        test('the approval is usable on both copies, also without refs', () => {
          approvedUnderKeptId((a, b) => {
            pullState(b, { force: true });
            for (const repo of [a, b]) expect(apply(repo, 'PD-1', 7)).toThrow('credential does not belong to a user account');
          }, '');
        });
      });

      describe('and the local one, asked later, was approved under its new id', () => {
        const approvedUnderNewId = (fn: (a: string, b: string) => void) =>
          slots((a, b) => {
            const at = (repo: string, reason: string, day: string, publish: Publisher) =>
              runRecord(
                ['park', '--question', 'approve PR 7?', '--options', 'Approve|No', '--recommended', 'No', '--evidence', reason, '--refs', '7', '--campaign-dir', path.join(repo, '.blackhole')],
                new Date(`2026-12-${day}T10:00:00.000Z`), undefined, undefined, undefined, publish,
              );
            at(a, 'reason a', '20', online);
            at(b, 'reason b', '21', offline);
            pushState(b, 'turn end');
            resolve(b, online, 'PD-2', 'Approve');
            fn(a, b);
          });

        test.each([
          ['told it', false],
          ['that never saw it', true],
        ])('a refusal by the old id from a copy %s names the new one, which takes it', (_name, fresh) => {
          approvedUnderNewId((a, b) => {
            if (fresh) {
              pullState(a, { force: true });
              fs.rmSync(path.join(a, '.blackhole/.tmp/pd-shown.json'));
            }
            expect(() => resolve(a, online, 'PD-1', 'No')).toThrow('it may now be PD-2 ("approve PR 7?", answered "Approve"). Nothing recorded');
            expect(apply(b, 'PD-2', 7)).toThrow('credential does not belong to a user account');
            expect(resolve(a, online, 'PD-2', 'No')).toContain('Recorded PD-2 → No.');
            pullState(b, { force: true });
            for (const repo of [a, b]) expect(apply(repo, 'PD-2', 7)).toThrow('was answered "No"');
          });
        });

        test('a refusal by an id two different questions had does not land on the other one, whichever copy it is given in', () => {
          slots((a, b) => {
            const at = (repo: string, pr: number, day: string, publish: Publisher) =>
              runRecord(
                ['park', '--question', `approve PR ${pr}?`, '--options', 'Approve|No', '--recommended', 'No', '--evidence', `reason ${day}`, '--refs', String(pr), '--campaign-dir', path.join(repo, '.blackhole')],
                new Date(`2026-12-${day}T10:00:00.000Z`), undefined, undefined, undefined, publish,
              );
            at(a, 7, '20', online);
            at(b, 9, '20', offline);
            at(b, 7, '21', offline);
            pushState(b, 'turn end');
            expect(parkedNow(b)).toEqual([['PD-2', 'approve PR 7?', [7]], ['PD-3', 'approve PR 9?', [9]]]);
            resolve(b, online, 'PD-3', 'Approve');
            resolve(b, online, 'PD-2', 'Approve');
            for (const repo of [a, b]) {
              expect(() => resolve(repo, online, 'PD-1', 'No')).toThrow('it may now be PD-3 ("approve PR 9?", answered "Approve"). Nothing recorded');
              expect(apply(repo, 'PD-3', 9)).toThrow('credential does not belong to a user account');
            }
          });
        });
      });

      test('a late refusal names the other id only when both are about the same PR', () => {
        slots((a, b) => {
          ask(b, 'reason b', offline, '8');
          resolve(b, offline, 'PD-1', 'Approve');
          ask(a, 'reason a', online);
          resolve(a, online, 'PD-1', 'Approve');
          pushState(b, 'turn end');
          expect(resolve(b, online, 'PD-1', 'No')).not.toContain('It also counts against');
          expect(apply(b, 'PD-2', 8)).toThrow('credential does not belong to a user account');
        });
      });

      test('the local approval does not outlive a refusal of the published id given here', () => {
        slots((a, b) => {
          ask(b, 'reason b', offline);
          resolve(b, offline, 'PD-1', 'Approve');
          ask(a, 'reason a', online);
          resolve(a, online, 'PD-1', 'Approve');
          pushState(b, 'turn end');
          expect(resolve(b, online, 'PD-1', 'No')).toContain('It also counts against PD-2, the same question asked for another reason.');
          expect(apply(b, 'PD-1', 7)).toThrow('was answered "No", which');
          expect(apply(b, 'PD-2', 7)).toThrow('was answered "No" as PD-1');
        });
      });

      test('the local approval does not go ahead of the published question, nor outlive its refusal', () => {
        slots((a, b) => {
          ask(b, 'reason b', offline);
          resolve(b, offline, 'PD-1', 'Approve');
          ask(a, 'reason a', online);
          pushState(b, 'turn end');
          expect(apply(b, 'PD-2', 7)).toThrow('is also parked as PD-1');
          resolve(a, online, 'PD-1', 'No');
          pullState(b, { force: true });
          expect(apply(b, 'PD-2', 7)).toThrow('was answered "No" as PD-1');
        });
      });

      test('a local question parked without refs counts for any PR', () => {
        approvedElsewhere((_a, b) => {
          expect(apply(b, 'PD-1', 7)).toThrow('is also parked as PD-2');
          resolve(b, online, 'PD-2', 'No');
          expect(apply(b, 'PD-1', 7)).toThrow('was answered "No" as PD-2');
        }, '');
      });

      test('a question parked again after the refusal is approved under its own id', () => {
        approvedElsewhere((_a, b) => {
          resolve(b, online, 'PD-2', 'No');
          ask(b, 'reason b', online);
          resolve(b, online, 'PD-3', 'Approve');
          expect(apply(b, 'PD-3', 7)).toThrow('credential does not belong to a user account');
        });
      });

      test('a refusal meant for the local one is pointed at its new id, and its answer overrides the approval', () => {
        approvedElsewhere((a, b) => {
          expect(() => resolve(b, online, 'PD-1', 'No')).toThrow('that question is now PD-2');
          expect(apply(b, 'PD-1', 7)).toThrow('is also parked as PD-2');
          resolve(b, online, 'PD-2', 'No');
          pullState(a, { force: true });
          for (const repo of [a, b]) expect(apply(repo, 'PD-1', 7)).toThrow('was answered "No"');
        });
      });

      test('an approval of the local one leaves both ids usable', () => {
        approvedElsewhere((_a, b) => {
          resolve(b, online, 'PD-2', 'Approve');
          for (const id of ['PD-1', 'PD-2']) expect(apply(b, id, 7)).toThrow('credential does not belong to a user account');
        });
      });
    });

    test.each([
      ['published', true],
      ['local', false],
    ])('is still asked after the other copy answered it as parked without a reason, when the one with a reason is the %s one', (_name, isPublished) => {
      slots((a, b) => {
        const [withReason, without] = isPublished ? [a, b] : [b, a];
        const via = (repo: string) => (repo === a ? online : offline);
        record(withReason, offline, 'park', '--question', 'approve PR 7?', '--options', 'Approve|No', '--recommended', 'No', '--refs', '7', '--evidence', 'a reason');
        park(without, offline, 7);
        resolve(without, via(without), 'PD-1', 'Approve');
        pushState(a, 'a');
        pushState(b, 'turn end');
        const [kept, moved] = isPublished ? ['PD-1', 'PD-2'] : ['PD-2', 'PD-1'];
        expect(reasons(b)).toEqual([[kept, 'a reason']]);
        expect(apply(b, moved!, 7)).toThrow(`is also parked as ${kept}`);
      });
    });

    test('is never reported as renumbered to the id it had', () => {
      slots((a, b) => {
        pause(b, 'first reason', '19');
        pause(a, 'second reason', '20');
        pushState(a, 'a');
        const tip = git(b, ['ls-remote', 'origin', STATE_BRANCH]).split('\t')[0]!;
        git(b, ['fetch', 'origin', STATE_BRANCH]);
        const said: string[] = [];
        mergeDecisionsOnDisk(b, null, tip, new Set(), (line) => said.push(line));
        expect(said).toEqual(['PD-1 "resume?" is now asked for the reason the incoming copy gave later, not for "first reason": list it with `decide` before it is answered']);
      });
    });
  });

  test('resolve prints the id the answer is recorded under when only its own publish renumbers it', () => {
    slots((a, b) => {
      park(b, offline, 9);
      park(a, online, 7);
      let calls = 0;
      const out = resolve(b, (dir, message) => (calls++ ? online(dir, message) : offline(dir, message)), 'PD-1', 'No');
      expect(out).toContain('Resolved PD-2');
      expect(out).toContain('not PD-1');
    });
  });

  const rowFor = (answer: string) => ({ date: '2026-12-21', text: `approve? → ${answer}`, id: 'PD-1', answer, refs: [7] });
  test.each([
    ['the refusal is pushed first', 'No', 'Approve'],
    ['the approval is pushed first', 'Approve', 'No'],
  ])('two same-day answers to one question end on the refusal when %s', (_name, first, second) => {
    slots((a, b) => {
      writeState(a, 'owner-decisions.json', { decisions: [{ date: '2026-12-21', text: 'hold other', answer: 'hold', refs: [3] }, rowFor(first)] });
      pushState(a, 'a');
      writeState(b, 'owner-decisions.json', { decisions: [rowFor(second)] });
      pushState(b, 'b');
      pushState(a, 'a again');
      for (const repo of [a, b]) expect(apply(repo, 'PD-1', 7)).toThrow('not an approval');
    });
  });

  test('one slot keeps the order of its own same-day answers', () => {
    slots((a, b) => {
      writeState(a, 'owner-decisions.json', { decisions: [rowFor('No'), rowFor('Approve')] });
      pushState(a, 'a');
      writeState(b, 'owner-decisions.json', { decisions: [rowFor('No'), { date: '2026-12-21', text: 'from b' }] });
      pushState(b, 'b');
      expect(readState(b, 'owner-decisions.json').decisions.map((d: Json) => d.answer ?? d.text)).toEqual(['No', 'Approve', 'from b']);
    });
  });

  test('a question asked again and answered the same way the same day is recorded under its new id', () => {
    slots((a) => {
      park(a, online, 7);
      resolve(a, online, 'PD-1', 'Approve');
      park(a, online, 7);
      resolve(a, online, 'PD-2', 'Approve');
      expect(readState(a, 'owner-decisions.json').decisions.map((d: Json) => d.id)).toEqual(['PD-1', 'PD-2']);
    });
  });

  test('a later refusal from a stale slot is recorded, and a second approval is refused quoting the first answer', () => {
    slots((a, b) => {
      park(a, online, 7);
      pullState(b, { force: true });
      resolve(a, online, 'PD-1', 'Approve');
      expect(resolve(b, online, 'PD-1', 'No')).toContain('Recorded PD-1 → No');
      expect(apply(b, 'PD-1', 7)).toThrow('not an approval');
      expect(() => resolve(b, online, 'PD-1', 'Approve')).toThrow('already answered "No"');
    });
  });

  test.each(['{not json', 'null', '[]'])('a pd-shown.json holding %s is read as empty', (content) => {
    slots((a) => {
      write(a, { '.blackhole/.tmp/pd-shown.json': content });
      expect(park(a, online, 7)).toContain('Parked PD-1');
      expect(resolve(a, online, 'PD-1', 'Approve')).toContain('Resolved PD-1');
    });
  });

  test('a stale id does not take another question approval of the same PR', () => {
    slots((a, b) => {
      park(b, offline, 9);
      record(a, online, 'park', '--question', 'design for 9?', '--options', 'Approve|No', '--recommended', 'No', '--refs', '9');
      resolve(a, online, 'PD-1', 'Approve');
      pushState(b, 'turn end');
      expect(apply(b, 'PD-1', 9)).toThrow('approve PR 9?');
    });
  });

  test('a stale printed question does not refuse an approval whose refs name the PR', () => {
    slots((a) => {
      write(a, { '.blackhole/.tmp/pd-shown.json': '{"PD-1":"something else?"}' });
      writeState(a, 'owner-decisions.json', { decisions: [rowFor('Approve')] });
      // Past every local check: the fake forge refuses the first call.
      expect(apply(a, 'PD-1', 7)).toThrow('user account');
    });
  });

  test('park --json-in stays JSON when another slot had answered the question', () => {
    slots((a, b) => {
      const input = JSON.stringify({ question: 'approve PR 7?', options: [{ label: 'Approve' }, { label: 'No' }], recommended: 'No', refs: [7] });
      const parkJson = () => runRecord(['park', '--json-in', '-', '--campaign-dir', path.join(b, '.blackhole')], new Date('2026-12-21T10:00:00.000Z'), undefined, undefined, () => input, online);
      park(a, online, 7);
      resolve(a, online, 'PD-1', 'Approve');
      expect(JSON.parse(parkJson())).toEqual({ parked: false, question: 'approve PR 7?' });
    });
  });

  test('one question parked under two ids is folded into the published one', () => {
    slots((a, b) => {
      park(a, online, 7);
      park(b, offline, 8);
      park(b, offline, 7, '5');
      pushState(b, 'b');
      expect(parkedNow(b)).toEqual([['PD-1', 'approve PR 7?', [7, 5]], ['PD-3', 'approve PR 8?', [8]]]);
    });
  });

  test('blocks added while the question was answered elsewhere are asked again, without widening the answer', () => {
    slots((a, b) => {
      park(a, online, 7);
      pullState(b, { force: true });
      resolve(a, online, 'PD-1', 'Approve');
      park(b, offline, 7, '5');
      pushState(b, 'b');
      pushState(a, 'a');
      pushState(b, 'b again');
      for (const repo of [a, b]) {
        expect(parkedNow(repo)).toEqual([['PD-2', 'approve PR 7?', [5]]]);
        expect(readState(repo, 'owner-decisions.json').decisions.map((d: Json) => d.refs)).toEqual([[7]]);
      }
    });
  });
});

/** A ruling recorded the way `campaign-record.ts` records one, on the copy `rows`. */
const ruled = (rows: OwnerDecision[], refs: number[], answer: string, text = `${answer} ${refs.join(',')}`): OwnerDecision[] =>
  addDecision(rows, { date: '2026-12-21', text, refs, answer });
const held = (rows: OwnerDecision[], ...numbers: number[]) => numbers.filter((n) => answeredHolds(rows)(n) !== undefined);

describe('holds across two slots, on real clones (#2936)', () => {
  const rows = (repo: string): OwnerDecision[] => readState(repo, 'owner-decisions.json').decisions;
  const record = (repo: string, refs: number[], answer: string, text?: string) => writeState(repo, 'owner-decisions.json', { decisions: ruled(rows(repo), refs, answer, text) });
  const slots = (fn: (a: string, b: string, fresh: () => string) => void) => twoSlots({ 'owner-decisions.json': { decisions: [] } }, fn);

  test('a release pushed over a rejected push keeps what the other slot holds, and its own hold', () => {
    slots((a, b, fresh) => {
      record(b, [2], 'hold');
      record(b, [3], 'hold');
      pushState(b, 'b');
      record(b, [2], 'hold', 'hold 2 again');
      record(b, [3], 'hold', 'hold 3 again');
      record(a, [2], 'hold');
      record(a, [3], 'hold');
      record(a, [2], 'go');
      pushState(a, 'a', 'origin', { onBeforePush: (attempt) => attempt === 0 && pushState(b, 'b again') });
      record(b, [3], 'go');
      pushState(b, 'b releases');
      for (const repo of [b, fresh()]) expect(held(rows(repo), 2, 3)).toEqual([2, 3]);
    });
  });

  test('a slot releasing its own hold does not release the same hold of a slot it never pulled', () => {
    slots((a, b, fresh) => {
      record(b, [2], 'hold');
      pushState(b, 'b');
      record(a, [2], 'hold');
      record(a, [2], 'go');
      pushState(a, 'a');
      expect(held(rows(fresh()), 2)).toEqual([2]);
    });
  });

  test('a release of another number does not carry one slot past the other hold of the same day', () => {
    slots((a, b, fresh) => {
      record(b, [9], 'hold', 'owner: hold');
      record(b, [7], 'go');
      record(a, [7], 'hold', 'owner: hold');
      pushState(a, 'a');
      pushState(b, 'b');
      expect(held(rows(fresh()), 7, 9)).toEqual([7, 9]);
    });
  });

  test.each([
    ['one number', [2]],
    ['two numbers', [2, 3]],
  ])('a hold on %s survives a release that never saw it, through a failed push and a later one', (_name, refs) => {
    slots((a, b, fresh) => {
      record(a, refs, 'hold');
      pushState(a, 'a');
      record(b, [2], 'go');
      expect(() => pushState(b, 'b', 'origin', { onBeforePush: () => { throw new Error('offline'); } })).toThrow('offline');
      record(a, [5], 'hold');
      pushState(a, 'a moved');
      pushState(b, 'b', 'origin', { onBeforePush: (attempt) => attempt === 0 && (record(a, [6], 'hold'), pushState(a, 'a moved again')) });
      expect(held(rows(fresh()), ...refs, 5, 6)).toEqual([...refs, 5, 6]);
    });
  });

  test('a release recorded after pulling the hold releases it everywhere, and holding again holds again', () => {
    slots((a, b, fresh) => {
      record(a, [2], 'hold');
      pushState(a, 'a');
      pullState(b, { force: true });
      record(b, [2], 'go');
      pushState(b, 'b');
      pushState(a, 'a again');
      for (const repo of [a, b, fresh()]) expect(held(rows(repo), 2)).toEqual([]);
      record(a, [2], 'hold');
      pushState(a, 'held again');
      expect(held(rows(fresh()), 2)).toEqual([2]);
    });
  });
});

/** The reference: an observed-remove set. A release removes, per number, the holds its own slot sees in force. */
describe('holds against an observed-remove set (#2936)', () => {
  type Model = { holds: Map<string, number[]>; removed: Set<string> };
  type Slot = { rows: OwnerDecision[]; model: Model };
  const merged = (a: Model, b: Model): Model => ({ holds: new Map([...a.holds, ...b.holds]), removed: new Set([...a.removed, ...b.removed]) });
  const inForce = ({ holds, removed }: Model, n: number): string[] => [...holds].filter(([uid, refs]) => refs.includes(n) && !removed.has(`${uid}:${n}`)).map(([uid]) => uid);
  const union = (local: Slot, remote: Slot): Slot => ({
    rows: (mergeDecisionFiles({}, { owner: { decisions: local.rows } }, { owner: { decisions: remote.rows } }).owner as { decisions: OwnerDecision[] }).decisions,
    model: merged(local.model, remote.model),
  });
  const NUMBERS = [7, 9];
  const REFS = [[7], [9], [7, 9]];

  test('random slots that record, push, retry, pull and fail to push agree with it', () => {
    let seed = 2936;
    const pick = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 150; run++) {
      const empty = (): Slot => ({ rows: [], model: { holds: new Map(), removed: new Set() } });
      const slots = Array.from({ length: 2 + pick(3) }, empty);
      let remote = empty();
      let uid = 0;
      const push = (i: number) => (remote = slots[i] = union(slots[i]!, remote));
      for (let op = 0; op < 30; op++) {
        const i = pick(slots.length);
        const slot = slots[i]!;
        const kind = pick(6);
        if (kind < 2) {
          const refs = REFS[pick(REFS.length)]!;
          const answer = kind === 0 ? 'hold' : 'go';
          const rows = ruled(slot.rows, refs, answer);
          const model = merged(slot.model, { holds: new Map(), removed: new Set() });
          // A ruling already in force is recorded once.
          if (rows !== slot.rows && answer === 'hold') model.holds.set(`${uid++}`, refs);
          if (answer === 'go') for (const n of refs) for (const h of inForce(slot.model, n)) model.removed.add(`${h}:${n}`);
          slots[i] = { rows, model };
        } else if (kind === 2) push(i);
        else if (kind === 3) {
          // Rejected: another slot moved the remote between the merge and the push.
          slots[i] = union(slot, remote);
          push((i + 1) % slots.length);
          push(i);
        } else slots[i] = union(slot, remote); // a pull, or a push that failed after its merge
        for (const at of [...slots, remote]) {
          const expected = NUMBERS.filter((n) => inForce(at.model, n).length > 0);
          if (String(held(at.rows, ...NUMBERS)) !== String(expected)) {
            throw new Error(`run ${run} op ${op}: held ${held(at.rows, ...NUMBERS)}, expected ${expected} from ${JSON.stringify(at.rows)}`);
          }
        }
      }
    }
  });
});

describe('a malformed state file never replaces a good copy (#2957)', () => {
  const QUEUE = '.blackhole/queue.json';
  const good = JSON.stringify({ issues: { '1': { status: 'ready' }, '2': { status: 'ready' } } });
  const seeded = (fn: (a: string, clone: (name: string) => string) => void) =>
    withRemote((clone) => {
      const a = clone('a');
      write(a, { [QUEUE]: good, '.blackhole/owner-decisions.json': '{"decisions":[]}', '.blackhole/findings-ledger.json': '{"findings":[{"id":"F-00001"}]}' });
      pushState(a, 'seed');
      fn(a, clone);
    });
  const remoteTip = (repo: string) => gitOut(repo, ['ls-remote', 'origin', `refs/heads/${STATE_BRANCH}`]).split('\t')[0]!;
  test.each([
    [QUEUE, ''],
    ['.blackhole/owner-decisions.json', ''],
    ['.blackhole/findings-ledger.json', '{"findings":[{"id"'],
  ])('push refuses a truncated %s with an unmoved remote', (rel, content) => {
    seeded((a) => {
      const tip = remoteTip(a);
      write(a, { [rel]: content });
      expect(() => pushState(a, 'truncated')).toThrow(rel);
      expect(remoteTip(a)).toBe(tip);
    });
  });

  test.each([
    [QUEUE, '{"issues":{}}'],
    ['.blackhole/findings-ledger.json', '{"findings":[]}'],
  ])('push refuses %s collapsed to zero entries', (rel, content) => {
    seeded((a) => {
      const tip = remoteTip(a);
      write(a, { [rel]: content });
      expect(() => pushState(a, 'collapsed')).toThrow('collapse to zero');
      expect(remoteTip(a)).toBe(tip);
    });
  });

  test('pull --force keeps the good local file, names the last tip that parses, and a push repairs the branch', () => {
    seeded((a, clone) => {
      const goodTip = remoteTip(a);
      corruptRemote(clone, QUEUE, '');
      const pulled = pullState(a, { force: true });
      expect(pulled).toMatchObject({ status: 'restored', malformed: [{ rel: QUEUE, goodTip }] });
      expect(fs.readFileSync(path.join(a, QUEUE), 'utf-8')).toBe(good);
      expect(pushState(a, 'repair').status).toBe('pushed');
      expect(JSON.parse(gitOut(a, ['show', `${remoteTip(a)}:${QUEUE}`])).issues).toEqual(JSON.parse(good).issues);
    });
  });

  test('pull installs no malformed state file on a fresh clone', () => {
    seeded((a, clone) => {
      const goodTip = remoteTip(a);
      corruptRemote(clone, QUEUE, '');
      const b = clone('b');
      expect(pullState(b)).toMatchObject({ status: 'restored', malformed: [{ rel: QUEUE, goodTip }] });
      expect(fs.existsSync(path.join(b, QUEUE))).toBe(false);
    });
  });

  test('a fresh clone that pulled a 0-byte queue neither installs it on push nor drops it from the branch', () => {
    seeded((a, clone) => {
      const goodTip = remoteTip(a);
      corruptRemote(clone, QUEUE, '');
      const corrupt = remoteTip(a);
      const b = clone('b');
      pullState(b);
      expect(() => pushState(b, 'nothing edited')).toThrow(goodTip);
      expect(fs.existsSync(path.join(b, QUEUE))).toBe(false);
      expect(remoteTip(a)).toBe(corrupt);
      write(b, { [QUEUE]: good });
      expect(pushState(b, 'repair').status).toBe('pushed');
    });
  });

  const issuesIn = (json: string) => Object.keys(JSON.parse(json).issues);
  const onDisk = (repo: string) => issuesIn(fs.readFileSync(path.join(repo, QUEUE), 'utf-8'));
  const onBranch = (repo: string, rel = QUEUE) => gitOut(repo, ['show', `${remoteTip(repo)}:${rel}`]);
  const withIssue = (repo: string, n: string) => write(repo, { [QUEUE]: JSON.stringify({ issues: { ...JSON.parse(fs.readFileSync(path.join(repo, QUEUE), 'utf-8')).issues, [n]: { status: 'ready' } } }) });
  const OWNER = '.blackhole/owner-decisions.json';
  const LEDGER = '.blackhole/findings-ledger.json';
  const hold = { id: 'PD-7', date: '2026-12-23', question: 'hold PR 77?', answer: 'yes', refs: [77] };

  test.each([
    ['after a pull of it', true],
    ['with no pull first', false],
  ])('a stale slot that repairs a damaged tip %s keeps what others pushed before the damage', (_name, pulls) => {
    seeded((a, clone) => {
      const b = clone('b');
      pullState(b);
      withIssue(a, '5');
      write(a, { [OWNER]: JSON.stringify({ decisions: [hold] }), [LEDGER]: '{"findings":[{"id":"F-00001"},{"id":"F-00002"}]}' });
      pushState(a, 'issue, hold and finding');
      for (const rel of [QUEUE, OWNER, LEDGER]) corruptRemote(clone, rel, '');

      if (pulls) expect(pullState(b).status).toBe('restored');
      expect(pushState(b, 'stale slot').status).toBe('pushed');
      expect(issuesIn(onBranch(b))).toEqual(['1', '2', '5']);
      expect(JSON.parse(onBranch(b, OWNER)).decisions).toEqual([hold]);
      expect(JSON.parse(onBranch(b, LEDGER)).findings).toHaveLength(2);

      pushState(a, 'after the repair');
      expect(onDisk(a)).toEqual(['1', '2', '5']);
      expect(JSON.parse(fs.readFileSync(path.join(a, OWNER), 'utf-8')).decisions).toEqual([hold]);
      expect(issuesIn(onBranch(a))).toEqual(['1', '2', '5']);
    });
  });

  const PENDING = '.blackhole/pending-decisions.json';
  const question = { id: 'PD-1', question: 'which one?', options: [], blocks: [1] };
  const queueOf = (issues: object) => JSON.stringify({ issues });
  const damageAll = (clone: (name: string) => string) => [QUEUE, LEDGER, PENDING].forEach((rel) => corruptRemote(clone, rel, ''));

  test.each([
    ['pull', (b: string) => void pullState(b)],
    ['pull --force', (b: string) => void pullState(b, { force: true })],
    ['a push that failed after its merge', (b: string) => {
      const hook = () => {
        throw new Error('network');
      };
      expect(() => pushState(b, 'cut off', 'origin', { onBeforePush: hook })).toThrow('network');
    }],
  ])('after %s of a damaged tip, a stale slot reverts no edit or removal of another slot', (_name, meet) => {
    seeded((a, clone) => {
      write(a, { [QUEUE]: queueOf({ '1': { status: 'ready', note: 'old' }, '2': { status: 'ready' } }), [LEDGER]: '{"findings":[{"id":"F-00001","status":"open"}]}', [PENDING]: JSON.stringify({ next_id: 2, decisions: [question] }) });
      pushState(a, 'before');
      const b = clone('b');
      pullState(b);
      write(a, { [QUEUE]: queueOf({ '1': { status: 'in-flight', note: 'new' } }), [LEDGER]: '{"findings":[{"id":"F-00001","status":"resolved"}]}', [PENDING]: JSON.stringify({ next_id: 2, decisions: [] }) });
      pushState(a, 'edits and removals');
      damageAll(clone);

      withIssue(b, '9');
      meet(b);
      expect(pushState(b, 'stale slot').status).toBe('pushed');
      for (const repo of [b, a]) {
        if (repo === a) pushState(a, 'after the repair');
        const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(repo, rel), 'utf-8'));
        expect(read(QUEUE).issues).toEqual({ '1': { status: 'in-flight', note: 'new' }, '9': { status: 'ready' } });
        expect(read(LEDGER).findings).toMatchObject([{ status: 'resolved' }]);
        expect(read(PENDING).decisions).toEqual([]);
      }
    });
  });

  test('a slot that pulled the damaged tip still pushes its own issue once another slot repaired it', () => {
    seeded((a, clone) => {
      const b = clone('b');
      pullState(b);
      withIssue(b, '9');
      corruptRemote(clone, QUEUE, '');
      pullState(b);
      withIssue(a, '5');
      pushState(a, 'repair');
      expect(pushState(b, 'own issue').status).toBe('pushed');
      expect(issuesIn(onBranch(b))).toEqual(['1', '2', '5', '9']);
    });
  });

  test('pull names the last good commit of a branch that holds nothing but a damaged file', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, { [QUEUE]: good });
      pushState(a, 'seed');
      const goodTip = remoteTip(a);
      corruptRemote(clone, QUEUE, '');
      expect(pullState(clone('b'))).toMatchObject({ status: 'restored', malformed: [{ rel: QUEUE, goodTip }] });
    });
  });

  test.each([true, false])('a shallow clone that cannot reach the last good copy refuses to push over it (pull first: %p)', (pulls) => {
    seeded((a, clone) => {
      withIssue(a, '5');
      pushState(a, 'issue');
      const damaged = corruptRemote(clone, QUEUE, '');
      const dir = path.dirname(a);
      const b = path.join(dir, 'shallow');
      runGit(dir, ['clone', '--quiet', '--depth', '1', '--no-single-branch', `file://${path.join(dir, 'remote.git')}`, b]);
      write(b, { [QUEUE]: JSON.stringify({ issues: { '1': { status: 'ready' } } }) });
      if (pulls) pullState(b, { force: true });
      expect(() => pushState(b, 'stale')).toThrow('git fetch --unshallow');
      expect(remoteTip(a)).toBe(damaged);
      runGit(b, ['fetch', '--quiet', '--unshallow']);
      expect(pushState(b, 'complete').status).toBe('pushed');
      expect(issuesIn(onBranch(b))).toEqual(['1', '2', '5']);
    });
  });

  test('a file no commit of the branch holds intact is replaced by the local copy', () => {
    withRemote((clone) => {
      const a = clone('a');
      write(a, { '.blackhole/config.json': '{}' });
      pushState(a, 'seed');
      corruptRemote(clone, QUEUE, '{cut');
      write(a, { [QUEUE]: good });
      expect(pushState(a, 'first good queue').status).toBe('pushed');
      expect(issuesIn(onBranch(a))).toEqual(['1', '2']);
    });
  });

  test('a push that merges a moved remote does not install its 0-byte queue either', () => {
    seeded((a, clone) => {
      const b = clone('b');
      pullState(b);
      fs.rmSync(path.join(b, QUEUE));
      corruptRemote(clone, QUEUE, '');
      expect(() => pushState(b, 'moved')).toThrow(`git show`);
      expect(fs.existsSync(path.join(b, QUEUE))).toBe(false);
    });
  });
});

describe('decision files are written under decisions.lock', () => {
  const OWNER = '.blackhole/owner-decisions.json';
  const pretty = `${JSON.stringify({ decisions: [] }, null, 2)}\n`;
  /** For each rename onto owner-decisions.json during `fn`, whether decisions.lock was held. */
  const lockedAtInstall = (repo: string, fn: () => void): boolean[] => {
    const held: boolean[] = [];
    const rename = fs.renameSync;
    const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === path.join(repo, OWNER)) held.push(fs.existsSync(path.join(repo, '.blackhole/.tmp/decisions.lock')));
      rename(from, to);
    });
    try {
      fn();
    } finally {
      spy.mockRestore();
    }
    return held;
  };
  const seeded = (fn: (a: string, clone: (name: string) => string) => void) =>
    withRemote((clone) => {
      const a = clone('a');
      write(a, { [OWNER]: pretty, '.blackhole/config.json': '{}' });
      pushState(a, 'seed');
      fn(a, clone);
    });

  test('by pull', () => {
    seeded((_a, clone) => {
      const b = clone('b');
      expect(lockedAtInstall(b, () => pullState(b))).toEqual([true]);
    });
  });

  test('by a push restoring a lost file', () => {
    seeded((a) => {
      fs.rmSync(path.join(a, OWNER));
      expect(lockedAtInstall(a, () => pushState(a, 'restore'))).toEqual([true]);
    });
  });

  test('by a push taking a change made only on the remote', () => {
    seeded((a, clone) => {
      corruptRemote(clone, OWNER, '{"decisions":[]}');
      const held = lockedAtInstall(a, () => pushState(a, 'take'));
      expect(held.length).toBeGreaterThan(0);
      expect(held).not.toContain(false);
      expect(fs.readFileSync(path.join(a, OWNER), 'utf-8')).toBe('{"decisions":[]}');
    });
  });

  // Other writers wait 10 s for the lock, and a large state takes longer than that to read.
  const readsUnderLock = (repo: string, fn: () => void): boolean[] => {
    const held: boolean[] = [];
    const real = childProcess.spawnSync;
    const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string, args: string[], opts: object) => {
      if (args[0] === 'cat-file' && (args[1] === 'blob' || args[1] === '--batch')) held.push(fs.existsSync(path.join(repo, '.blackhole/.tmp/decisions.lock')));
      return real(cmd, args, opts);
    }) as typeof childProcess.spawnSync);
    try {
      fn();
    } finally {
      spy.mockRestore();
    }
    return held;
  };

  test('and pull reads the remote files before taking it', () => {
    seeded((_a, clone) => {
      const b = clone('b');
      const held = readsUnderLock(b, () => pullState(b));
      expect(held.length).toBeGreaterThan(0);
      expect(held).not.toContain(true);
    });
  });
});

describe('merging hunt_state', () => {
  const kind = (over: Record<string, unknown> = {}) => ({ bands_done: ['a'], waves: 2, waves_at_reset: 0, dry_waves: 0, exhausted: false, last_wave_at: '2026-12-01T00:00:00Z', ...over });
  const ledger = (hunt_state?: unknown) => ({ findings: [], next_id: 1, ...(hunt_state ? { hunt_state } : {}) });
  const mergeHunt = (base: unknown, local: unknown, remote: unknown) => mergeFindingsLedgerJson(base ? ledger(base) : undefined, ledger(local), ledger(remote)).hunt_state;
  const wave = kind({ bands_done: ['a', 'b'], waves: 3, exhausted: true, last_wave_at: '2026-12-02T00:00:00Z' });

  test('a wave survives a clone that only counted a loop, on either side', () => {
    const base = { loop_counter: 10, kinds: { coverage: kind() } };
    const counted = { ...base, loop_counter: 11 };
    const hunted = { loop_counter: 10, kinds: { coverage: wave } };
    const expected = { loop_counter: 11, kinds: { coverage: wave } };
    expect(mergeHunt(base, counted, hunted)).toEqual(expected);
    expect(mergeHunt(base, hunted, counted)).toEqual(expected);
  });

  test('waves of two kinds both survive, with and without a base, also when only one copy holds a kind', () => {
    const local = { kinds: { bug: wave, coverage: kind(), ux: wave } };
    const remote = { kinds: { bug: kind(), coverage: wave } };
    const expected = { kinds: { bug: wave, coverage: wave, ux: wave } };
    expect(mergeHunt({ kinds: { bug: kind(), coverage: kind() } }, local, remote)).toEqual(expected);
    expect(mergeHunt(undefined, { kinds: { bug: wave, ux: wave } }, { kinds: { coverage: wave } })).toEqual(expected);
  });

  test('two waves of one kind keep the higher number, every band and the later result', () => {
    const later = kind({ bands_done: ['a', 'c'], waves: 4, dry_waves: 1, last_wave_at: '2026-12-03T00:00:00Z' });
    const expected = { bands_done: ['a', 'b', 'c'], waves: 4, waves_at_reset: 0, dry_waves: 1, exhausted: true, last_wave_at: '2026-12-03T00:00:00Z' };
    for (const base of [{ kinds: { bug: kind() } }, undefined]) {
      for (const [local, remote] of [[wave, later], [later, wave]]) {
        const merged = mergeHunt(base, { kinds: { bug: local } }, { kinds: { bug: remote } }) as { kinds: { bug: { bands_done: string[] } } };
        expect({ ...merged.kinds.bug, bands_done: [...merged.kinds.bug.bands_done].sort() }).toEqual(expected);
      }
    }
  });

  test('a reset for a new campaign clears the old bands, and keeps the wave the other clone ran meanwhile', () => {
    const base = { kinds: { bug: kind({ bands_done: ['a', 'b'], exhausted: true }) } };
    const reset = { kinds: { bug: kind({ bands_done: [], waves_at_reset: 2 }) } };
    const hunted = { kinds: { bug: kind({ bands_done: ['a', 'b', 'c'], waves: 3, exhausted: true, last_wave_at: '2026-12-02T00:00:00Z' }) } };
    const expected = { kinds: { bug: kind({ bands_done: ['c'], waves: 3, waves_at_reset: 2, last_wave_at: '2026-12-02T00:00:00Z' }) } };
    expect(mergeHunt(base, reset, hunted)).toEqual(expected);
    expect(mergeHunt(base, hunted, reset)).toEqual(expected);
  });

  test('a ledger without hunt_state gets none', () => {
    expect(mergeFindingsLedgerJson(ledger(), ledger(), ledger())).not.toHaveProperty('hunt_state');
  });
});

describe('readBlobs (#3222)', () => {
  const withRepo = (files: Record<string, string | Buffer>, fn: (repo: string) => void) =>
    withTempDir('read-blobs-', (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      runGit(dir, ['config', 'user.email', 't@example.com']);
      runGit(dir, ['config', 'user.name', 'T']);
      write(dir, files);
      runGit(dir, ['add', '.']);
      runGit(dir, ['commit', '--quiet', '-m', 'seed']);
      fn(dir);
    });

  test('short-circuits on empty specs without spawning git', () => {
    const spy = spyOn(childProcess, 'spawnSync');
    try {
      expect(readBlobs('/nonexistent', [])).toEqual([]);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test('reads single, multiple, empty, multibyte UTF-8, embedded newlines, and binary blobs in one git spawn', () => {
    const files: Record<string, string | Buffer> = {
      'single.txt': 'hello',
      'empty.txt': '',
      'utf8.md': 'café 🚀 日本語\nline2\r\nline3\n\n',
      'dir/with space.txt': 'spaced\nno-trailing-nl',
      'raw.bin': Buffer.from([0, 255, 10, 13, 128, 10, 0]),
    };
    withRepo(files, (repo) => {
      expect(readBlobs(repo, ['HEAD:single.txt'])).toEqual([Buffer.from('hello')]);

      const specs = Object.keys(files).map((rel) => `HEAD:${rel}`);
      const real = childProcess.spawnSync;
      let batchCalls = 0;
      const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string, args: string[], opts: object) => {
        if (cmd === 'git' && args[0] === 'cat-file' && args[1] === '--batch') batchCalls++;
        return real(cmd, args, opts);
      }) as typeof childProcess.spawnSync);
      try {
        const blobs = readBlobs(repo, specs);
        expect(batchCalls).toBe(1);
        expect(blobs).toEqual(Object.values(files).map((v) => Buffer.from(v)));
      } finally {
        spy.mockRestore();
      }
    });
  });

  test('throws on missing ref, non-blob object, or spec containing a newline', () => {
    withRepo({ 'a.txt': 'ok\n' }, (repo) => {
      expect(() => readBlobs(repo, ['HEAD:a.txt', 'HEAD:missing.txt'])).toThrow(/HEAD:missing\.txt.*missing/);
      expect(() => readBlobs(repo, ['HEAD'])).toThrow(/expected blob, got commit/);
      expect(() => readBlobs(repo, ['HEAD^{tree}'])).toThrow(/expected blob, got tree/);
      expect(() => readBlobs(repo, ['HEAD:a.txt\nHEAD:b.txt'])).toThrow(/contains newline/);
    });
  });

  test('throws on truncated output, non-zero exit, or spawn error', () => {
    const mockSpawn = (ret: Partial<ReturnType<typeof childProcess.spawnSync>>) =>
      spyOn(childProcess, 'spawnSync').mockReturnValue({
        pid: 1,
        output: [],
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        status: 0,
        signal: null,
        ...ret,
      } as ReturnType<typeof childProcess.spawnSync>);

    for (const [label, ret, pattern] of [
      ['truncated payload', { stdout: Buffer.from('0'.repeat(40) + ' blob 10\nabc\n') }, /truncated output/],
      ['bad trailing byte', { stdout: Buffer.from('0'.repeat(40) + ' blob 3\nabcX') }, /missing trailing newline/],
      ['trailing bytes', { stdout: Buffer.from('0'.repeat(40) + ' blob 3\nabc\nextra') }, /unexpected trailing bytes/],
      ['non-zero exit', { status: 128, stderr: Buffer.from('fatal: bad object\n') }, /fatal: bad object/],
      ['spawn error', { error: Object.assign(new Error('ENOBUFS'), { code: 'ENOBUFS' }) }, /ENOBUFS/],
    ] as const) {
      const spy = mockSpawn(ret);
      try {
        expect(() => readBlobs('/repo', ['HEAD:a.txt']), label).toThrow(pattern);
      } finally {
        spy.mockRestore();
      }
    }
  });

  test('pullState and takeRemoteChanges batch multi-file reads into a single git cat-file --batch call', () => {
    withRemote((clone) => {
      const a = clone('a');
      const b = clone('b');
      const initial: Record<string, string | Buffer> = {
        '.blackhole/queue.json': JSON.stringify({ refreshed_at: '2026-12-10T10:00:00Z', issues: { '1': { status: 'ready' } } }, null, 2) + '\n',
        '.blackhole/plans/issue-1.md': '# Plan 1 — café 🚀\nline 2\r\n',
        '.blackhole/plans/issue-2.md': '# Plan 2\n',
        '.blackhole/staged/1/data.bin': Buffer.from([0, 1, 10, 13, 255]),
      };
      write(a, initial);
      expect(pushState(a, 'seed').status).toBe('pushed');

      const countCatFile = (fn: () => void) => {
        const real = childProcess.spawnSync;
        const calls: string[][] = [];
        const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string, args: string[], opts: object) => {
          if (cmd === 'git' && args[0] === 'cat-file' && (args[1] === 'blob' || args[1] === '--batch')) calls.push([...args]);
          return real(cmd, args, opts);
        }) as typeof childProcess.spawnSync);
        try {
          fn();
        } finally {
          spy.mockRestore();
        }
        return calls;
      };

      const pullCalls = countCatFile(() => {
        expect(pullState(b).status).toBe('restored');
      });
      expect(pullCalls).toEqual([['cat-file', '--batch']]);
      for (const [rel, expected] of Object.entries(initial)) {
        expect(fs.readFileSync(path.join(b, rel)).equals(Buffer.from(expected))).toBe(true);
      }

      // Remote (a) adds/edits multiple non-merged state files; b edits queue.json and pushes (triggering takeRemoteChanges).
      const remoteUpdates: Record<string, string | Buffer> = {
        '.blackhole/plans/issue-1.md': '# Plan 1 updated — 日本語\n',
        '.blackhole/plans/issue-3.md': '# Plan 3\nwith\nnewlines',
        '.blackhole/staged/3/raw.bin': Buffer.from([255, 0, 10, 128]),
      };
      write(a, remoteUpdates);
      expect(pushState(a, 'remote multi-file update').status).toBe('pushed');

      write(b, {
        '.blackhole/queue.json': JSON.stringify({ refreshed_at: '2026-12-10T10:01:00Z', issues: { '1': { status: 'merged' } } }, null, 2) + '\n',
      });
      const pushCalls = countCatFile(() => {
        expect(pushState(b, 'b merges and takes remote changes').status).toBe('pushed');
      });
      expect(pushCalls.filter((args) => args[1] === '--batch')).toHaveLength(1);
      for (const [rel, expected] of Object.entries(remoteUpdates)) {
        expect(fs.readFileSync(path.join(b, rel)).equals(Buffer.from(expected))).toBe(true);
      }
    });
  });
});
