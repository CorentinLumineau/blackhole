import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { runRecord } from './campaign-record.ts';
import { holdInForce } from './lib/hold-rulings.ts';
import { runGit, withTempDir } from './lib/test-fixtures.ts';

const CLI = path.resolve(import.meta.dir, 'repo-state-guard.ts');
const run = (args: string[], cwd?: string) => spawnSync('bun', ['run', CLI, ...args], { encoding: 'utf-8', cwd });

const commitAll = (repo: string, message: string) => {
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '--quiet', '-m', message]);
};

describe('repo-state-guard CLI', () => {
  test('refuses a tracked repo behind origin with exit 1 and names repo and branch', () => {
    withTempDir('repo-state-guard-', (dir) => {
      const remote = path.join(dir, 'remote.git');
      runGit(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
      const clone = (name: string) => {
        const repo = path.join(dir, name);
        runGit(dir, ['clone', '--quiet', remote, repo]);
        runGit(repo, ['config', 'user.email', 't@example.com']);
        runGit(repo, ['config', 'user.name', 'T']);
        return repo;
      };
      const a = clone('a');
      fs.mkdirSync(path.join(a, '.blackhole'));
      fs.writeFileSync(path.join(a, '.blackhole/queue.json'), '{}\n');
      fs.writeFileSync(path.join(a, '.blackhole/config.json'), JSON.stringify({ repo: 'o/r', target_branch: 'main', forge: 'github' }));
      commitAll(a, 'init');
      runGit(a, ['push', '--quiet', 'origin', 'main']);
      const b = clone('b');
      fs.writeFileSync(path.join(b, '.blackhole/queue.json'), '{"v":2}\n');
      commitAll(b, 'state');
      runGit(b, ['push', '--quiet', 'origin', 'main']);

      const result = run(['check', '--repo', 'o/r', '--path', a, '--target-branch', 'main']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Refusing to write tracked .blackhole state in o/r');

      // No flags at all: cwd and the repo and branch come from .blackhole/config.json.
      const defaulted = run(['check'], a);
      expect(defaulted.status).toBe(1);
      expect(defaulted.stderr).toContain('Refusing to write tracked .blackhole state in o/r');
      expect(defaulted.stderr).toContain('origin/main');
    });
  });

  test('a local repo is writable with exit 0', () => {
    withTempDir('repo-state-guard-local-', (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      const result = run(['check', '--repo', 'o/r', '--path', dir, '--target-branch', 'main']);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe('State: o/r local, writable.');
    });
  });

  test('no resolvable repo, an unknown flag or a bad --kind exits 2 with usage', () => {
    withTempDir('repo-state-guard-usage-', (dir) => {
      for (const args of [
        ['check', '--path', dir, '--target-branch', 'main'],
        ['check', '--repo', 'o/r', '--path', dir],
        ['check', '--repo', 'o/r', '--path', dir, '--target-branch', 'main', '--bogus', 'x'],
        ['check', '--repo', 'o/r', '--path', dir, '--target-branch', 'main', '--kind', 'weird'],
      ]) {
        const result = run(args);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('Usage: bun run scripts/repo-state-guard.ts check');
      }
    });
  });

  test('a valueless flag exits 2 even when config.json could supply the value', () => {
    withTempDir('repo-state-guard-valueless-', (dir) => {
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      fs.mkdirSync(path.join(dir, '.blackhole'));
      fs.writeFileSync(path.join(dir, '.blackhole/config.json'), JSON.stringify({ repo: 'o/r', target_branch: 'main' }));
      for (const args of [
        ['check', '--repo', '--path', dir, '--target-branch', 'main'],
        ['check', '--target-branch', '--path', dir, '--repo', 'o/r'],
        ['check', '--path', dir, '--kind'],
      ]) {
        const result = run(args);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('Usage: bun run scripts/repo-state-guard.ts check');
      }
      // Control: the same config with no flags is accepted, so exit 2 above is the valueless flag.
      expect(run(['check', '--path', dir]).status).toBe(0);
    });
  });
});

describe('repo-state-guard fast-forward (#2868)', () => {
  const QUEUE = '.blackhole/queue.json';
  const PLAN = '.blackhole/plans/issue-1.md';

  const write = (repo: string, rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
  };
  const read = (repo: string, rel: string) => fs.readFileSync(path.join(repo, rel), 'utf-8');

  /** A main clone `a` and an upstream clone `b`, both on a shared `trunk` target branch. */
  const fixture = (dir: string) => {
    const remote = path.join(dir, 'remote.git');
    runGit(dir, ['init', '--quiet', '--bare', '-b', 'trunk', remote]);
    const clone = (name: string) => {
      const repo = path.join(dir, name);
      runGit(dir, ['clone', '--quiet', remote, repo]);
      runGit(repo, ['config', 'user.email', 't@example.com']);
      runGit(repo, ['config', 'user.name', 'T']);
      return repo;
    };
    const a = clone('a');
    write(a, QUEUE, 'v1\n');
    write(a, '.blackhole/config.json', JSON.stringify({ repo: 'o/r', target_branch: 'trunk' }));
    write(a, 'code.txt', 'c1\n');
    runGit(a, ['checkout', '--quiet', '-B', 'trunk']);
    commitAll(a, 'init');
    runGit(a, ['push', '--quiet', 'origin', 'trunk']);
    const b = clone('b');
    const upstream = (files: Record<string, string>) => {
      for (const [rel, body] of Object.entries(files)) write(b, rel, body);
      commitAll(b, 'upstream');
      runGit(b, ['push', '--quiet', 'origin', 'trunk']);
    };
    return { a, upstream };
  };

  const head = (repo: string) => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).stdout.trim();

  test('an issue the incoming copy finished stays finished, and the run says so (#2889)', () => {
    withTempDir('state-ff-finished-', (dir) => {
      const { a, upstream } = fixture(dir);
      const queue = (five: string, six: string) => `${JSON.stringify({ issues: { '5': { status: five }, '6': { status: 'ready', notes: six } } })}\n`;
      upstream({ [QUEUE]: queue('ready', 'base') });
      expect(run(['fast-forward'], a).status).toBe(0);
      upstream({ [QUEUE]: queue('closed', 'base') });
      write(a, QUEUE, queue('ready', 'edited here'));

      const result = run(['fast-forward'], a);
      expect(result.status).toBe(0);
      expect(JSON.parse(read(a, QUEUE)).issues).toEqual({ '5': { status: 'closed' }, '6': { status: 'ready', notes: 'edited here' } });
      expect(result.stdout).toContain('Merged queue.json: #5 stays closed, as the incoming copy finished it');
    });
  });

  test('an upstream-only member of a group the local copy does not hold joins no group (#2889)', () => {
    withTempDir('state-ff-group-', (dir) => {
      const { a, upstream } = fixture(dir);
      const queue = (issues: Record<string, unknown>) => `${JSON.stringify({ issues })}\n`;
      const grouped = { status: 'ready', group_id: 'g', group_lead: 1, group_members: [1, 2] };
      upstream({ [QUEUE]: queue({ '1': { status: 'ready' } }) });
      expect(run(['fast-forward'], a).status).toBe(0);
      upstream({ [QUEUE]: queue({ '1': grouped, '2': grouped }) });
      write(a, QUEUE, queue({ '1': { status: 'ready', notes: 'here' } }));

      const result = run(['fast-forward'], a);
      expect(result.stdout).toContain('Merged local and incoming state: .blackhole/queue.json');
      expect(JSON.parse(read(a, QUEUE)).issues).toEqual({ '1': { status: 'ready', notes: 'here' }, '2': { status: 'ready' } });
    });
  });

  test('upstream left the locally modified state file alone: fast-forwards and keeps it', () => {
    withTempDir('state-ff-untouched-', (dir) => {
      const { a, upstream } = fixture(dir);
      upstream({ 'code.txt': 'c2\n' });
      write(a, QUEUE, 'local newer\n');

      const result = run(['fast-forward'], a);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(read(a, 'code.txt')).toBe('c2\n');
      expect(read(a, QUEUE)).toBe('local newer\n');
    });
  });

  test('upstream changed the locally modified state file: plain ff refuses, the command keeps local', () => {
    withTempDir('state-ff-touched-', (dir) => {
      const { a, upstream } = fixture(dir);
      upstream({ [QUEUE]: 'checkpoint\n', [PLAN]: 'upstream plan\n', 'code.txt': 'c2\n' });
      write(a, QUEUE, 'local newer\n');
      write(a, PLAN, 'local plan\n');
      runGit(a, ['fetch', '--quiet', 'origin', 'trunk']);
      expect(spawnSync('git', ['merge', '--ff-only', 'origin/trunk'], { cwd: a }).status).not.toBe(0);

      const result = run(['fast-forward'], a);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(read(a, 'code.txt')).toBe('c2\n');
      expect(read(a, QUEUE)).toBe('local newer\n');
      expect(read(a, PLAN)).toBe('local plan\n');
      // Unparseable queue.json and a file with no semantic merger both stay local, and say so.
      expect(result.stdout).toContain(`Kept local state over the incoming version: ${QUEUE} (`);
      expect(result.stdout).toContain(`Kept local state over the incoming version: ${PLAN}`);
      const backups = fs.readdirSync(path.join(a, '.blackhole/.tmp'));
      expect(backups).toHaveLength(1);
      expect(read(a, `.blackhole/.tmp/${backups[0]}/${QUEUE}`)).toBe('local newer\n');
      // The upstream version stays readable as the new HEAD, so upstream-only entries can be carried over.
      const committed = spawnSync('git', ['show', `HEAD:${QUEUE}`], { cwd: a, encoding: 'utf-8' });
      expect(committed.stdout).toBe('checkpoint\n');
    });
  });

  test('state both sides changed is merged: rows added upstream and rows edited locally both survive', () => {
    withTempDir('state-ff-merge-', (dir) => {
      const { a, upstream } = fixture(dir);
      const LOG = '.blackhole/decisions.jsonl';
      const issue = (notes: string) => ({ status: 'ready', phase: 'plan', notes });
      const row = (id: string, issueRef: number, summary: string) => ({ id, issue_ref: issueRef, vcode: 'V-KISS-01', file: 'x.ts', line: 1, summary, status: 'open' });
      const queue = (issues: Record<string, unknown>) => `${JSON.stringify({ issues }, null, 2)}\n`;
      const ledger = (next_id: number, findings: unknown[]) => `${JSON.stringify({ next_id, findings }, null, 2)}\n`;
      const log = (...ts: string[]) => ts.map((t) => `{"ts":"${t}"}\n`).join('');

      upstream({ [QUEUE]: queue({ '1': issue('base') }), [LEDGER]: ledger(2, [row('F-00001', 1, 'base')]), [LOG]: log('1') });
      expect(run(['fast-forward'], a).status).toBe(0);

      upstream({
        [QUEUE]: queue({ '1': issue('base'), '2': issue('upstream B') }),
        [LEDGER]: ledger(3, [row('F-00001', 1, 'base'), row('F-00002', 2, 'upstream row')]),
        [LOG]: log('1', '2'),
      });
      write(a, QUEUE, queue({ '1': issue('local A') }));
      write(a, LEDGER, ledger(3, [{ ...row('F-00001', 1, 'base'), status: 'resolved' }, row('F-00002', 1, 'local row')]));
      write(a, LOG, log('1', '3'));

      const result = run(['fast-forward'], a);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(JSON.parse(read(a, QUEUE)).issues).toEqual({ '1': issue('local A'), '2': issue('upstream B') });
      const findings = JSON.parse(read(a, LEDGER)).findings as Array<{ summary: string; status: string }>;
      expect(findings.map((f) => `${f.summary}:${f.status}`).sort()).toEqual(['base:resolved', 'local row:open', 'upstream row:open']);
      expect(read(a, LOG)).toBe(log('1', '2', '3'));
      for (const file of [QUEUE, LEDGER, LOG]) expect(result.stdout).toContain(`Merged local and incoming state: ${file}`);
      expect(result.stdout).not.toContain('Kept local state');
    });
  });

  test('a local dispatch stamp is merged, its receipt not judged again (#2936)', () => {
    withTempDir('state-ff-stamp-', (dir) => {
      const { a, upstream } = fixture(dir);
      const queue = (issues: Record<string, unknown>) => `${JSON.stringify({ issues }, null, 2)}\n`;
      const ready = { status: 'ready', phase: 'implement' };
      const flying = { ...ready, status: 'in-flight', dispatch: { receipt_id: 'r', role: 'implementer', step: 'implement', at: '2026-12-04T00:00:01.000Z' } };
      upstream({ [QUEUE]: queue({ '1': ready }) });
      expect(run(['fast-forward'], a).status).toBe(0);
      upstream({ [QUEUE]: queue({ '1': ready, '2': ready }) });
      write(a, QUEUE, queue({ '1': flying }));

      const result = run(['fast-forward'], a);
      expect(result.stdout).toContain(`Merged local and incoming state: ${QUEUE}`);
      expect(JSON.parse(read(a, QUEUE)).issues).toEqual({ '1': flying, '2': ready });
    });
  });

  test('a target branch this clone does not track is named as the cause, not reported as diverged', () => {
    withTempDir('state-ff-untracked-', (dir) => {
      const { a, upstream } = fixture(dir);
      upstream({ 'code.txt': 'c2\n' });
      // What `git clone --single-branch --branch other` leaves: fetching `trunk` writes no `origin/trunk`.
      runGit(a, ['config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other']);
      runGit(a, ['update-ref', '-d', 'refs/remotes/origin/trunk']);
      const before = head(a);

      const result = run(['fast-forward'], a);
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain('diverged');
      expect(result.stderr).toMatch(/fatal: .*origin\/trunk/);
      expect(head(a)).toBe(before);
    });
  });

  test('a local commit the target branch does not have is still reported as diverged', () => {
    withTempDir('state-ff-diverged-', (dir) => {
      const { a, upstream } = fixture(dir);
      upstream({ 'code.txt': 'c2\n' });
      write(a, 'mine.txt', 'mine\n');
      commitAll(a, 'local only');

      const result = run(['fast-forward'], a);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('HEAD and origin/trunk have diverged');
    });
  });

  test('a dirty code file upstream also changed fails closed with HEAD and state untouched', () => {
    withTempDir('state-ff-code-', (dir) => {
      const { a, upstream } = fixture(dir);
      upstream({ [QUEUE]: 'checkpoint\n', 'code.txt': 'c2\n' });
      write(a, QUEUE, 'local newer\n');
      write(a, 'code.txt', 'my edit\n');
      const before = head(a);

      const result = run(['fast-forward'], a);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('code.txt');
      expect(head(a)).toBe(before);
      expect(read(a, QUEUE)).toBe('local newer\n');
      expect(read(a, 'code.txt')).toBe('my edit\n');
    });
  });

  const LEDGER = '.blackhole/findings-ledger.json';
  const entry = (status: string, extra: Record<string, unknown> = {}) => ({ status, phase: 'plan', ...extra });
  const queueAt = (refreshed_at: string | undefined, issues: Record<string, unknown>) =>
    `${JSON.stringify({ refreshed_at, issues }, null, 2)}\n`;
  const finding = (id: string, summary: string, status = 'open') => ({ id, issue_ref: 1, vcode: 'V-KISS-01', file: 'x.ts', line: 1, summary, status });
  const ledgerAt = (refreshed_at: string | undefined, findings: unknown[]) => `${JSON.stringify({ refreshed_at, next_id: 9, findings }, null, 2)}\n`;
  const T = (day: number) => `2026-01-0${day}T00:00:00.000Z`;

  /** `a` has `base` committed; upstream then commits `checkpoint`, and `a` holds `local` uncommitted. */
  const diverged = (dir: string, files: { base: Record<string, string>; checkpoint: Record<string, string>; local: Record<string, string> }) => {
    const { a, upstream } = fixture(dir);
    upstream(files.base);
    expect(run(['fast-forward'], a).status).toBe(0);
    upstream(files.checkpoint);
    for (const [rel, body] of Object.entries(files.local)) write(a, rel, body);
    return a;
  };

  test('a checkpoint older than the local copy undoes no local revert or removal', () => {
    withTempDir('state-ff-revert-', (dir) => {
      const a = diverged(dir, {
        base: {
          [QUEUE]: queueAt(T(1), { '1': entry('ready'), '2': entry('ready') }),
          [LEDGER]: ledgerAt(T(1), [finding('F-00001', 'row')]),
        },
        checkpoint: {
          [QUEUE]: queueAt(T(2), { '1': entry('blocked'), '2': entry('ready', { blocked_reason: 'waiting' }), '3': entry('ready') }),
          [LEDGER]: ledgerAt(T(2), [finding('F-00001', 'row', 'resolved'), finding('F-00002', 'upstream only')]),
        },
        local: {
          [QUEUE]: queueAt(T(3), { '1': entry('ready'), '2': entry('ready') }),
          [LEDGER]: ledgerAt(T(3), [finding('F-00001', 'row')]),
        },
      });

      expect(run(['fast-forward'], a).status).toBe(0);
      expect(JSON.parse(read(a, QUEUE)).issues).toEqual({ '1': entry('ready'), '2': entry('ready'), '3': entry('ready') });
      expect(JSON.parse(read(a, LEDGER)).findings).toEqual([finding('F-00001', 'row'), finding('F-00002', 'upstream only')]);
    });
  });

  test.each([
    ['newer', T(4)],
    ['older', T(2)],
    ['unstamped', undefined],
  ])('a %s incoming copy never brings back an entry deleted against the base', (_name, stamp) => {
    withTempDir('state-ff-base-', (dir) => {
      const a = diverged(dir, {
        base: {
          [QUEUE]: queueAt(T(1), { '1': entry('ready'), '2': entry('ready') }),
          [LEDGER]: ledgerAt(T(1), [finding('F-00001', 'kept'), finding('F-00002', 'deleted')]),
        },
        checkpoint: {
          [QUEUE]: queueAt(stamp, { '1': entry('ready'), '2': entry('ready'), '3': entry('ready') }),
          [LEDGER]: ledgerAt(stamp, [finding('F-00001', 'kept'), finding('F-00002', 'deleted'), finding('F-00003', 'upstream only')]),
        },
        local: {
          [QUEUE]: queueAt(T(3), { '1': entry('ready') }),
          [LEDGER]: ledgerAt(T(3), [finding('F-00001', 'kept')]),
        },
      });

      expect(run(['fast-forward'], a).status).toBe(0);
      expect(Object.keys(JSON.parse(read(a, QUEUE)).issues)).toEqual(['1', '3']);
      expect(JSON.parse(read(a, LEDGER)).findings.map((f: { id: string }) => f.id)).toEqual(['F-00001', 'F-00003']);
    });
  });

  test("an incoming copy newer than the local one (another clone's checkpoint) wins what only it changed", () => {
    withTempDir('state-ff-newer-', (dir) => {
      const a = diverged(dir, {
        base: { [QUEUE]: queueAt(T(1), { '1': entry('ready'), '2': entry('ready') }) },
        checkpoint: { [QUEUE]: queueAt(T(4), { '1': entry('blocked'), '2': entry('ready') }) },
        local: { [QUEUE]: queueAt(T(3), { '1': entry('ready'), '2': entry('blocked') }) },
      });

      expect(run(['fast-forward'], a).status).toBe(0);
      expect(JSON.parse(read(a, QUEUE)).issues).toEqual({ '1': entry('blocked'), '2': entry('blocked') });
    });
  });

  describe('the two decision files', () => {
    const OWNER = '.blackhole/owner-decisions.json';
    const PENDING = '.blackhole/pending-decisions.json';
    const file = (body: Record<string, unknown>) => `${JSON.stringify(body, null, 2)}\n`;
    const parked = (id: string, question: string, blocks: number[]) => ({ id, question, options: [{ label: 'Approve' }, { label: 'Hold' }], recommended: 1, blocks, created_at: T(1) });
    const answered = (id: string, question: string, answer: string, refs: number[]) => ({ date: '2026-01-02', text: `${question} → ${answer}`, refs, id, answer });
    const files = (next_id: number, pending: unknown[], owner: unknown[]) => ({ [PENDING]: file({ next_id, decisions: pending }), [OWNER]: file({ decisions: owner }) });
    const rowsOf = (repo: string, rel: string) => JSON.parse(read(repo, rel)).decisions;
    const recordIn = (repo: string, ...args: string[]) => runRecord([...args, '--campaign-dir', path.join(repo, '.blackhole')], undefined, undefined, undefined, undefined, () => ({ status: 'skipped' }) as never);

    test('a Hold another slot published stays in force, and one id minted for two questions is renumbered in both files', () => {
      withTempDir('state-ff-hold-', (dir) => {
        const a = diverged(dir, {
          base: files(1, [], []),
          checkpoint: files(2, [], [answered('PD-1', 'merge PR 7?', 'Hold', [7])]),
          local: files(3, [parked('PD-2', 'merge PR 11?', [11])], [answered('PD-1', 'merge PR 9?', 'Approve', [9])]),
        });

        const result = run(['fast-forward'], a);
        expect(result.status).toBe(0);
        const rulings = rowsOf(a, OWNER);
        expect(holdInForce(rulings, [7])?.id).toBe('PD-1');
        expect(rulings.find((d: { refs: number[] }) => d.refs.includes(9))).toMatchObject({ id: 'PD-3', renumbered_from: ['PD-1'] });
        expect(JSON.parse(read(a, PENDING))).toMatchObject({ next_id: 4, decisions: [{ id: 'PD-2' }] });
        for (const rel of [OWNER, PENDING]) expect(result.stdout).toContain(`Merged local and incoming state: ${rel}`);
        expect(result.stdout).not.toContain('Kept local state');
        expect(fs.existsSync(path.join(a, '.blackhole/.tmp/decisions.lock'))).toBe(false);
      });
    });

    test('a question parked here under an id the incoming copy answered is renumbered, and the answer it never touched stays as published', () => {
      withTempDir('state-ff-parked-', (dir) => {
        const checkpoint = files(2, [], [answered('PD-1', 'merge PR 7?', 'Hold', [7])]);
        const a = diverged(dir, { base: files(1, [], []), checkpoint, local: { [PENDING]: files(2, [parked('PD-1', 'merge PR 9?', [9])], [])[PENDING] } });

        expect(run(['fast-forward'], a).status).toBe(0);
        expect(read(a, OWNER)).toBe(checkpoint[OWNER]);
        expect(rowsOf(a, PENDING)).toMatchObject([{ id: 'PD-2', question: 'merge PR 9?', renumbered_from: ['PD-1'] }]);
      });
    });

    test('a local file only its partner is incoming for is backed up and merged with it', () => {
      withTempDir('state-ff-partner-', (dir) => {
        const local = files(2, [parked('PD-1', 'merge PR 9?', [9])], [{ date: '2026-01-02', text: 'ship on Friday' }]);
        const hold = answered('PD-1', 'merge PR 7?', 'Hold', [7]);
        const a = diverged(dir, { base: files(1, [], []), checkpoint: { [OWNER]: files(1, [], [hold])[OWNER] }, local });

        const result = run(['fast-forward'], a);
        expect(result.status).toBe(0);
        expect(rowsOf(a, PENDING)).toMatchObject([{ id: 'PD-2', question: 'merge PR 9?' }]);
        expect(rowsOf(a, OWNER)).toContainEqual(hold);
        expect(result.stdout).toContain(`Merged local and incoming state: ${PENDING}`);
        const [backup] = fs.readdirSync(path.join(a, '.blackhole/.tmp')).filter((name) => name.startsWith('ff-backup-'));
        expect(read(a, `.blackhole/.tmp/${backup}/${PENDING}`)).toBe(local[PENDING]);
      });
    });

    test('a question answered here after the checkpoint that still parks it stays answered', () => {
      withTempDir('state-ff-answered-', (dir) => {
        const a = diverged(dir, {
          base: files(1, [], []),
          checkpoint: files(2, [parked('PD-1', 'merge PR 7?', [7])], []),
          local: files(2, [], [answered('PD-1', 'merge PR 7?', 'Approve', [7])]),
        });

        expect(run(['fast-forward'], a).status).toBe(0);
        expect(rowsOf(a, PENDING)).toEqual([]);
        expect(rowsOf(a, OWNER)).toEqual([answered('PD-1', 'merge PR 7?', 'Approve', [7])]);
      });
    });

    test('an answer to an id the owner was told is refused once the fast-forward gave that id to another question', () => {
      withTempDir('state-ff-told-', (dir) => {
        const a = diverged(dir, { base: files(1, [], []), checkpoint: files(2, [parked('PD-1', 'merge PR 7?', [7])], []), local: {} });
        const record = (...args: string[]) => recordIn(a, ...args);
        expect(record('park', '--question', 'merge PR 9?', '--options', 'Approve|Hold', '--recommended', 'Hold', '--refs', '9')).toContain('Parked PD-1');

        const result = run(['fast-forward'], a);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Renumbered PD-1 "merge PR 9?": it is now PD-2');
        expect(() => record('resolve', '--id', 'PD-1', '--answer', 'Approve')).toThrow('that question is now PD-2');
        expect(rowsOf(a, OWNER)).toEqual([]);
        record('resolve', '--id', 'PD-2', '--answer', 'Approve');
        expect(rowsOf(a, OWNER)).toMatchObject([{ text: 'merge PR 9? → Approve', refs: [9] }]);
      });
    });

    test('an id a fast-forward gave a question is refused once the next one gave it to another, also for a question nothing had printed', () => {
      withTempDir('state-ff-twice-', (dir) => {
        const { a, upstream } = fixture(dir);
        const resolve = (id: string) => recordIn(a, 'resolve', '--id', id, '--answer', 'Approve');
        upstream(files(1, [], []));
        expect(run(['fast-forward'], a).status).toBe(0);
        write(a, PENDING, files(2, [parked('PD-1', 'merge PR 9?', [9])], [])[PENDING]!);

        upstream(files(2, [parked('PD-1', 'merge PR 7?', [7])], []));
        expect(run(['fast-forward'], a).stdout).toContain('it is now PD-2');
        expect(() => resolve('PD-1')).toThrow('that question is now PD-2');

        upstream(files(3, [parked('PD-1', 'merge PR 7?', [7]), parked('PD-2', 'merge PR 11?', [11])], []));
        expect(run(['fast-forward'], a).stdout).toContain('it is now PD-3');
        for (const id of ['PD-1', 'PD-2']) expect(() => resolve(id)).toThrow('that question is now PD-3');
        expect(rowsOf(a, OWNER)).toEqual([]);
        resolve('PD-3');
        expect(rowsOf(a, OWNER)).toMatchObject([{ text: 'merge PR 9? → Approve', refs: [9] }]);
      });
    });

    test('a renumbered question the incoming copy parks too is reported under the id it is left with', () => {
      withTempDir('state-ff-fold-', (dir) => {
        const a = diverged(dir, {
          base: files(1, [], []),
          checkpoint: files(3, [parked('PD-1', 'merge PR 7?', [7]), parked('PD-2', 'merge PR 9?', [9])], []),
          local: { [PENDING]: files(2, [parked('PD-1', 'merge PR 9?', [9])], [])[PENDING]! },
        });

        expect(run(['fast-forward'], a).stdout).toContain('Renumbered PD-1 "merge PR 9?": it is now PD-2');
        expect(rowsOf(a, PENDING)).toMatchObject([{ id: 'PD-1' }, { id: 'PD-2', question: 'merge PR 9?' }]);
      });
    });

    test('a question both copies park under different ids is reported and noted under the id it is left with', () => {
      withTempDir('state-ff-twin-', (dir) => {
        const a = diverged(dir, {
          base: files(1, [], []),
          checkpoint: files(5, [parked('PD-4', 'merge PR 9?', [9])], []),
          local: { [PENDING]: files(2, [parked('PD-1', 'merge PR 9?', [9])], [])[PENDING]! },
        });

        const { stdout } = run(['fast-forward'], a);
        const [{ id }, ...others] = rowsOf(a, PENDING);
        expect(others).toEqual([]);
        expect(id).toBe('PD-4');
        expect(stdout).toContain('Renumbered PD-1 "merge PR 9?": it is now PD-4, the id that question is parked under after the merge');
        expect(() => recordIn(a, 'resolve', '--id', 'PD-1', '--answer', 'Approve')).toThrow('that question is now PD-4');
      });
    });

    test('a fold into an id told here for another question keeps that note, so an answer to it is not recorded on the folded one', () => {
      withTempDir('state-ff-fold-told-', (dir) => {
        const a = diverged(dir, {
          base: files(1, [], []),
          checkpoint: files(2, [parked('PD-1', 'merge PR 9?', [9])], []),
          local: { [PENDING]: files(4, [parked('PD-3', 'merge PR 9?', [9])], [])[PENDING]! },
        });
        write(a, '.blackhole/.tmp/pd-shown.json', JSON.stringify({ 'PD-1': 'resume initiative X?' }));

        expect(run(['fast-forward'], a).stdout).toContain('it is now PD-1, the id that question is parked under after the merge (PD-1 was last told for "resume initiative X?"');
        expect(rowsOf(a, PENDING)).toMatchObject([{ id: 'PD-1', question: 'merge PR 9?' }]);
        expect(() => recordIn(a, 'resolve', '--id', 'PD-1', '--answer', 'Approve')).toThrow('PD-1 names "merge PR 9?"');
        expect(rowsOf(a, OWNER)).toEqual([]);
        write(a, QUEUE, queueAt(T(1), {}));
        recordIn(a, 'decide');
        recordIn(a, 'resolve', '--id', 'PD-1', '--answer', 'Approve');
        expect(rowsOf(a, OWNER)).toMatchObject([{ text: 'merge PR 9? → Approve', refs: [9] }]);
      });
    });

    test('an id that is the former one of a question and the new one of another is refused until `decide` lists the ids', () => {
      withTempDir('state-ff-chain-', (dir) => {
        const a = diverged(dir, {
          base: files(1, [], []),
          checkpoint: files(3, [parked('PD-1', 'merge PR 7?', [7]), parked('PD-2', 'merge PR 9?', [9])], []),
          local: { [PENDING]: files(3, [parked('PD-1', 'merge PR 9?', [9]), parked('PD-2', 'merge PR 11?', [11])], [])[PENDING]! },
        });

        const { stdout } = run(['fast-forward'], a);
        expect(stdout).toContain('Renumbered PD-1 "merge PR 9?": it is now PD-2');
        expect(stdout).toContain('Renumbered PD-2 "merge PR 11?": it is now PD-4');
        expect(() => recordIn(a, 'resolve', '--id', 'PD-2', '--answer', 'Approve')).toThrow('that question is now PD-4');
        expect(rowsOf(a, OWNER)).toEqual([]);
      });
    });

    test('parking a question again does not take over an id the owner was told for another one', () => {
      withTempDir('state-ff-again-', (dir) => {
        const a = diverged(dir, { base: files(1, [], []), checkpoint: files(2, [parked('PD-1', 'merge PR 7?', [7])], []), local: {} });
        const park = (pr: string) => recordIn(a, 'park', '--question', `merge PR ${pr}?`, '--options', 'Approve|Hold', '--recommended', 'Hold', '--refs', pr);
        expect(park('9')).toContain('Parked PD-1');
        expect(run(['fast-forward'], a).stdout).toContain('it is now PD-2');

        expect(park('7')).toContain('PD-1 was last told for "merge PR 9?"');
        expect(() => recordIn(a, 'resolve', '--id', 'PD-1', '--answer', 'Approve')).toThrow('that question is now PD-2');
        expect(rowsOf(a, OWNER)).toEqual([]);

        write(a, QUEUE, queueAt(T(1), {}));
        recordIn(a, 'decide');
        expect(park('7')).not.toContain('was last told for');
        recordIn(a, 'resolve', '--id', 'PD-1', '--answer', 'Approve');
        expect(rowsOf(a, OWNER)).toMatchObject([{ text: 'merge PR 7? → Approve', refs: [7] }]);
      });
    });

    test.each([
      ['a corrected ruling', [answered('PD-1', 'merge PR 7?', 'Approve', [7])]],
      ['a removed ruling', []],
    ])('an owner file with no local change stays the incoming copy: %s', (_name, owner) => {
      withTempDir('state-ff-clean-', (dir) => {
        const checkpoint = files(2, [], owner);
        const a = diverged(dir, {
          base: files(2, [], [answered('PD-1', 'merge PR 7?', 'Hold', [7])]),
          checkpoint,
          local: { [PENDING]: files(3, [parked('PD-2', 'merge PR 9?', [9])], [])[PENDING] },
        });

        expect(run(['fast-forward'], a).status).toBe(0);
        expect(read(a, OWNER)).toBe(checkpoint[OWNER]);
        expect(rowsOf(a, PENDING)).toMatchObject([{ id: 'PD-2' }]);
      });
    });

    test('a parked list with no local change is written, and named, only when an answer recorded here empties it', () => {
      withTempDir('state-ff-list-', (dir) => {
        const checkpoint = files(3, [parked('PD-1', 'merge PR 7?', [7]), parked('PD-2', 'merge PR 9?', [9])], []);
        const local = { [OWNER]: files(1, [], [answered('PD-1', 'merge PR 7?', 'Hold', [7])])[OWNER] };
        const a = diverged(dir, { base: files(2, [parked('PD-1', 'merge PR 7?', [7])], []), checkpoint, local });

        const result = run(['fast-forward'], a);
        expect(result.status).toBe(0);
        expect(rowsOf(a, PENDING)).toMatchObject([{ id: 'PD-2' }]);
        expect(result.stdout).toContain(`Merged local and incoming state: ${PENDING}`);
      });
      withTempDir('state-ff-gone-', (dir) => {
        const { a, upstream } = fixture(dir);
        upstream(files(1, [], []));
        expect(run(['fast-forward'], a).status).toBe(0);
        const b = path.join(dir, 'b');
        runGit(b, ['rm', '--quiet', PENDING]);
        commitAll(b, 'drop');
        runGit(b, ['push', '--quiet', 'origin', 'trunk']);
        write(a, OWNER, file({ decisions: [{ date: '2026-01-02', text: 'ship on Friday' }] }));

        expect(run(['fast-forward'], a).status).toBe(0);
        expect(fs.existsSync(path.join(a, PENDING))).toBe(false);
      });
    });

    test('a copy that does not parse keeps both local files and names the cause', () => {
      withTempDir('state-ff-unparsable-', (dir) => {
        const local = { ...files(2, [parked('PD-1', 'merge PR 9?', [9])], []), [OWNER]: '{cut' };
        const a = diverged(dir, { base: files(1, [], []), checkpoint: files(2, [], [answered('PD-1', 'merge PR 7?', 'Hold', [7])]), local });

        const result = run(['fast-forward'], a);
        expect(result.status).toBe(0);
        for (const rel of [OWNER, PENDING]) {
          expect(read(a, rel)).toBe(local[rel]);
          expect(result.stdout).toContain(`Kept local state over the incoming version: ${rel} (`);
        }
      });
    });
  });

  test('a run killed mid fast-forward names its backup, and the next run refuses until it is restored', () => {
    withTempDir('state-ff-killed-', (dir) => {
      const a = diverged(dir, {
        base: { [QUEUE]: 'base\n' },
        checkpoint: { [QUEUE]: 'checkpoint\n' },
        local: { [QUEUE]: 'local newer\n' },
      });
      const hook = path.join(a, '.git/hooks/post-merge');
      fs.writeFileSync(hook, '#!/bin/sh\nkill -9 $(ps -o ppid= -p $PPID)\n', { mode: 0o755 });

      const killed = run(['fast-forward'], a);
      expect(killed.status).not.toBe(0);
      expect(read(a, QUEUE)).toBe('checkpoint\n');
      const backup = path.join(a, '.blackhole/.tmp', fs.readdirSync(path.join(a, '.blackhole/.tmp'))[0]);
      expect(killed.stdout).toContain(backup);
      fs.rmSync(hook);

      const rerun = run(['fast-forward'], a);
      expect(rerun.status).toBe(1);
      expect(rerun.stderr).toContain(backup);
      expect(fs.readFileSync(path.join(backup, QUEUE), 'utf-8')).toBe('local newer\n');

      fs.copyFileSync(path.join(backup, QUEUE), path.join(a, QUEUE));
      fs.rmSync(path.join(backup, 'PENDING'));
      expect(run(['fast-forward'], a).status).toBe(0);
      expect(read(a, QUEUE)).toBe('local newer\n');
    });
  });

  test('a state file whose staged and unstaged versions differ is refused untouched', () => {
    withTempDir('state-ff-staged-', (dir) => {
      const a = diverged(dir, {
        base: { [QUEUE]: 'base\n' },
        checkpoint: { [QUEUE]: 'checkpoint\n' },
        local: { [QUEUE]: 'staged\n' },
      });
      runGit(a, ['add', QUEUE]);
      write(a, QUEUE, 'unstaged\n');
      const before = head(a);

      const result = run(['fast-forward'], a);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(QUEUE);
      expect(head(a)).toBe(before);
      expect(read(a, QUEUE)).toBe('unstaged\n');
      expect(spawnSync('git', ['show', `:${QUEUE}`], { cwd: a, encoding: 'utf-8' }).stdout).toBe('staged\n');
    });
  });

  test('a diverged branch is refused before any file is touched', () => {
    withTempDir('state-ff-diverged-', (dir) => {
      const { a, upstream } = fixture(dir);
      upstream({ [QUEUE]: 'checkpoint\n' });
      write(a, 'own.txt', 'x\n');
      commitAll(a, 'local commit');
      write(a, QUEUE, 'local newer\n');

      const result = run(['fast-forward'], a);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('not a fast-forward');
      expect(read(a, QUEUE)).toBe('local newer\n');
    });
  });

  test('a gitignored (local kind) state directory is left alone', () => {
    withTempDir('state-ff-local-', (dir) => {
      const { a, upstream } = fixture(dir);
      runGit(a, ['rm', '-r', '--quiet', '.blackhole']);
      write(a, '.gitignore', '.blackhole/\n');
      commitAll(a, 'untrack state');
      runGit(a, ['push', '--quiet', 'origin', 'trunk']);
      runGit(path.join(dir, 'b'), ['pull', '--quiet', 'origin', 'trunk']);
      upstream({ 'code.txt': 'c2\n' });
      write(a, QUEUE, 'local newer\n');

      expect(run(['fast-forward', '--repo', 'o/r', '--target-branch', 'trunk'], a).status).toBe(0);
      expect(read(a, QUEUE)).toBe('local newer\n');
    });
  });
});
