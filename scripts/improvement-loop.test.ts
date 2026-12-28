import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { commit, debt, git, METRIC, write } from './lib/improvement-loop/fixture-repo.ts';
import { entryOf, manifestOf } from './lib/improvement-loop/fixture.ts';
import type { LoopManifest } from './lib/improvement-loop/manifest.ts';
import { runGit, withTempGitRepo } from './lib/test-fixtures.ts';

const cli = (script: string, repo: string, ...args: string[]) => {
  const r = spawnSync('bun', ['run', path.resolve(import.meta.dir, script), ...args, '--repo-root', repo], { encoding: 'utf8' });
  return { code: r.status, err: r.stderr, out: r.stdout ? JSON.parse(r.stdout) : null };
};
const LEDGER = '.blackhole/metrics/debt.jsonl';
const ledgerOf = (repo: string) => (fs.existsSync(path.join(repo, LEDGER)) ? fs.readFileSync(path.join(repo, LEDGER), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

const withLoop = (over: Partial<LoopManifest>, fn: (repo: string, base: string) => void) =>
  withTempGitRepo('improvement-loop-', async (repo) => {
    write(repo, 'metric.sh', METRIC);
    write(repo, 'debt.txt', debt(10));
    write(repo, 'a.test.ts', 'expect(1).toBe(1);\n');
    write(repo, '.blackhole/loops/debt.json', JSON.stringify(manifestOf(over)));
    fn(repo, commit(repo, 'base'));
  });
/** One iteration as the protocol states it: commit, attempt, revert when discarded, commit the ledger. */
const iterate = (repo: string, change: () => void) => {
  change();
  commit(repo, 'attempt');
  const result = cli('improvement-loop.ts', repo, 'attempt', '--loop', 'debt', '--base', 'HEAD^');
  if (result.code === 1) runGit(repo, ['revert', '--no-edit', 'HEAD']);
  commit(repo, 'record');
  return result;
};

describe('improvement-loop attempt', () => {
  test('kept and discarded attempts of one loop ship as one pull request the verifier accepts', () =>
    withLoop({ guard_cmds: ['test ! -f broken'] }, (repo, base) => {
      const first = iterate(repo, () => write(repo, 'debt.txt', debt(7)));
      expect(first).toMatchObject({ code: 0, out: { verdict: 'kept', before: 10, after: 7, delta: -3, reasons: [], body_row: '| debt | 10 | 7 | -3 | kept |' } });
      const small = iterate(repo, () => write(repo, 'debt.txt', debt(6)));
      expect(small).toMatchObject({ code: 1, out: { verdict: 'discarded', reasons: ['re-measured gain 1 is below min_delta 2'], body_row: null } });
      const red = iterate(repo, () => { write(repo, 'debt.txt', debt(3)); write(repo, 'broken', ''); });
      expect(red.out.reasons).toEqual(['guard `test ! -f broken` exited 1']);
      const last = iterate(repo, () => write(repo, 'debt.txt', debt(4)));
      expect(last).toMatchObject({ code: 0, out: { before: 7, after: 4 } });

      expect(ledgerOf(repo).map((e) => e.verdict)).toEqual(['kept', 'discarded', 'discarded', 'kept']);
      const body = path.join(repo, '..', `${path.basename(repo)}-body.md`);
      fs.writeFileSync(body, ['| metric | before | after | delta | verdict |', '|---|---|---|---|---|', first.out.body_row, last.out.body_row].join('\n'));
      const verified = cli('improvement-loop-verify.ts', repo, '--base', base, '--head', 'HEAD', '--body-file', body);
      fs.rmSync(body);
      expect(verified.out).toMatchObject({ ok: true, rows: [{ before: 10, after: 4 }] });
      expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    }));

  test('withdraws the last kept attempt, so a refused branch can ship what is left', () =>
    withLoop({}, (repo, base) => {
      iterate(repo, () => write(repo, 'debt.txt', debt(7)));
      iterate(repo, () => write(repo, 'debt.txt', debt(4)));
      iterate(repo, () => write(repo, 'debt.txt', debt(5)));
      const { code, out } = cli('improvement-loop.ts', repo, 'withdraw', '--loop', 'debt', '--base', base);
      expect({ code, row: out.body_row }).toEqual({ code: 0, row: '| debt | 7 | 4 | -3 | kept |' });
      const again = cli('improvement-loop.ts', repo, 'withdraw', '--loop', 'debt', '--base', base);
      expect(again).toMatchObject({ code: 2, err: expect.stringContaining('uncommitted lines') });
      runGit(repo, ['revert', '--no-edit', out.withdrawn]);
      commit(repo, 'withdraw');
      expect(ledgerOf(repo).map((e) => e.verdict)).toEqual(['kept', 'discarded', 'discarded']);
      const body = path.join(repo, 'body.md');
      const verify = (rows: string) => {
        fs.writeFileSync(body, rows);
        return cli('improvement-loop-verify.ts', repo, '--base', base, '--head', 'HEAD', '--body-file', body).out;
      };
      const kept = '| metric | before | after | delta | verdict |\n|---|---|---|---|---|\n| debt | 10 | 7 | -3 | kept |\n';
      expect(verify(kept)).toMatchObject({ ok: true, rows: [{ before: 10, after: 7 }] });
      expect(verify(kept + out.body_row)).toMatchObject({ ok: false });
      expect(cli('improvement-loop.ts', repo, 'withdraw', '--loop', 'debt', '--base', 'HEAD').err).toContain('this branch added no kept attempt');
    }));

  test('discards a gain that comes with a lost assertion', () =>
    withLoop({}, (repo) => {
      const r = iterate(repo, () => { write(repo, 'debt.txt', debt(5)); write(repo, 'a.test.ts', '\n'); });
      expect(r).toMatchObject({ code: 1, out: { verdict: 'discarded', reasons: ['assertion-removed in a.test.ts: 1 assertion line(s) removed'] } });
    }));

  test('reads a lost assertion even when the change marks the file as binary', () =>
    withLoop({}, (repo) => {
      const r = iterate(repo, () => { write(repo, 'debt.txt', debt(5)); write(repo, 'a.test.ts', '\n'); write(repo, '.gitattributes', '*.ts -diff\n'); });
      expect(r).toMatchObject({ code: 1, out: { verdict: 'discarded', reasons: ['assertion-removed in a.test.ts: 1 assertion line(s) removed'] } });
    }));

  test('records a change that breaks the metric, and a run with nothing left to try, as discarded', () =>
    withLoop({}, (repo) => {
      const broken = iterate(repo, () => fs.rmSync(path.join(repo, 'debt.txt')));
      expect(broken).toMatchObject({ code: 1, out: { verdict: 'discarded', before: 10, after: null, delta: null } });
      const nothing = cli('improvement-loop.ts', repo, 'attempt', '--loop', 'debt', '--base', 'HEAD');
      expect(nothing).toMatchObject({ code: 1, out: { verdict: 'discarded', before: 10, after: 10, delta: 0, reasons: expect.arrayContaining(['no change since base']) } });
      expect(ledgerOf(repo).map((e) => e.after)).toEqual([null, 10]);
      commit(repo, 'record');
      expect(cli('improvement-loop-verify.ts', repo, '--base', 'HEAD~4', '--head', 'HEAD').out).toEqual({ ok: true, errors: [], gamed: [], rows: [] });
    }));

  test('records nothing when the metric fails before the change, the loop is unknown or an argument is wrong', () =>
    withLoop({ metric_cmd: 'exit 3' }, (repo) => {
      const attempt = (...args: string[]) => cli('improvement-loop.ts', repo, 'attempt', ...args);
      expect(attempt('--loop', 'debt', '--base', 'HEAD')).toMatchObject({ code: 2, out: null });
      expect(attempt('--loop', 'nope', '--base', 'HEAD').err).toContain('nope: no manifest on base');
      expect(attempt('--loop', 'debt', '--base', 'HEAD', '--pr', 'x').code).toBe(2);
      expect(ledgerOf(repo)).toEqual([]);
    }));
});

describe('improvement-loop next', () => {
  test('names the loop, then nothing while its issue is open', () =>
    withLoop({}, (repo) => {
      expect(cli('improvement-loop.ts', repo, 'next')).toMatchObject({ code: 0, out: { loop: { id: 'debt', title: '[Kaizen] loop debt', attempts: 3 } } });
      const queue = (status: string) => write(repo, '.blackhole/queue.json', JSON.stringify({ issues: { '9': { title: '[Kaizen] loop debt', status } } }));
      queue('in-flight');
      expect(cli('improvement-loop.ts', repo, 'next').out).toEqual({ loop: null, skipped: [{ id: 'debt', reason: 'has an open issue' }] });
      queue('merged');
      expect(cli('improvement-loop.ts', repo, 'next').out.loop.id).toBe('debt');
    }));

  test('skips the loop of a paused initiative, and of one that broke its rule since the last sync', () =>
    withLoop({}, (repo) => {
      const ini = { topic: 't', milestones: [{ id: 'M1', issues: [1], status: 'pending' }] };
      const queue = (own: object) => write(repo, '.blackhole/queue.json', JSON.stringify({ issues: {}, initiatives: { [manifestOf().initiative.id]: { ...ini, ...own } } }));
      const skipped = { loop: null, skipped: [{ id: 'debt', reason: expect.stringContaining('paused') }] };
      queue({ status: 'paused', pause_reason: 'r' });
      expect(cli('improvement-loop.ts', repo, 'next').out).toEqual(skipped);
      queue({ status: 'active', stop_rules: { max_consecutive_failures: 1 }, failed_prs: [{ pr: 9, at: '2099-01-01T00:00:00Z' }] });
      expect(cli('improvement-loop.ts', repo, 'next').out).toEqual(skipped);
    }));

  test('is silent without loops, and a broken loop does not hide the others', () =>
    withLoop({}, (repo) => {
      write(repo, LEDGER, `${JSON.stringify(entryOf({ loop: 'other' }))}\n`);
      write(repo, '.blackhole/loops/bad.json', '{');
      write(repo, '.blackhole/loops/size.json', JSON.stringify(manifestOf({ id: 'size' })));
      expect(cli('improvement-loop.ts', repo, 'next').out).toEqual({
        loop: expect.objectContaining({ id: 'size' }),
        skipped: [{ id: 'bad', reason: 'invalid: bad: not a JSON object' }, { id: 'debt', reason: 'invalid: debt:1: loop other belongs in its own ledger' }],
      });
      fs.rmSync(path.join(repo, '.blackhole'), { recursive: true });
      expect(cli('improvement-loop.ts', repo, 'next')).toMatchObject({ code: 0, out: { loop: null, skipped: [] } });
    }));
});

describe('improvement-loop optional string flag validation (#3668)', () => {
  const rawCli = (cwd: string, ...args: string[]) => {
    const r = spawnSync('bun', ['run', path.resolve(import.meta.dir, 'improvement-loop.ts'), ...args], { cwd, encoding: 'utf8' });
    return { code: r.status, err: r.stderr, out: r.stdout ? JSON.parse(r.stdout) : null };
  };

  test('rejects valueless or empty --repo-root across next, attempt, and withdraw without falling back to cwd', () =>
    withLoop({}, (repo) => {
      write(repo, 'debt.txt', debt(7));
      commit(repo, 'improve');
      for (const argv of [
        ['next', '--repo-root'],
        ['next', '--repo-root', ''],
        ['next', '--repo-root', '   '],
        ['next', '--repo-root', '--campaign-dir', path.join(repo, '.blackhole')],
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--repo-root'],
        ['attempt', '--repo-root', '--loop', 'debt', '--base', 'HEAD^'],
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--repo-root', ''],
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--repo-root', '   '],
        ['withdraw', '--loop', 'debt', '--base', 'HEAD^', '--repo-root'],
        ['withdraw', '--repo-root', '--loop', 'debt', '--base', 'HEAD^'],
        ['withdraw', '--loop', 'debt', '--base', 'HEAD^', '--repo-root', ''],
      ]) {
        const res = rawCli(repo, ...argv);
        expect(res).toMatchObject({ code: 2, out: null, err: expect.stringContaining('--repo-root') });
      }
      expect(ledgerOf(repo)).toEqual([]);
    }));

  test('rejects valueless or empty --head on attempt without falling back to HEAD, and accepts explicit --head', () =>
    withLoop({}, (repo) => {
      write(repo, 'debt.txt', debt(7));
      const headSha = commit(repo, 'improve');
      for (const argv of [
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--repo-root', repo, '--head'],
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--head', '--pr', '12', '--repo-root', repo],
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--head', '', '--repo-root', repo],
        ['attempt', '--loop', 'debt', '--base', 'HEAD^', '--head', '   ', '--repo-root', repo],
      ]) {
        const res = rawCli(repo, ...argv);
        expect(res).toMatchObject({ code: 2, out: null, err: expect.stringContaining('--head') });
      }
      expect(ledgerOf(repo)).toEqual([]);

      const ok = rawCli(repo, 'attempt', '--loop', 'debt', '--base', 'HEAD^', '--head', headSha, '--repo-root', repo);
      expect(ok).toMatchObject({ code: 0, out: { verdict: 'kept', before: 10, after: 7, delta: -3 } });
    }));

  test('rejects valueless or empty --campaign-dir on next without falling back to <root>/.blackhole, and accepts explicit --campaign-dir', () =>
    withLoop({}, (repo) => {
      for (const argv of [
        ['next', '--repo-root', repo, '--campaign-dir'],
        ['next', '--campaign-dir', '--repo-root', repo],
        ['next', '--repo-root', repo, '--campaign-dir', ''],
        ['next', '--repo-root', repo, '--campaign-dir', '   '],
      ]) {
        const res = rawCli(repo, ...argv);
        expect(res).toMatchObject({ code: 2, out: null, err: expect.stringContaining('--campaign-dir') });
      }

      const customCampaignDir = path.join(repo, 'custom-campaign');
      write(repo, 'custom-campaign/queue.json', JSON.stringify({ issues: { '9': { title: '[Kaizen] loop debt', status: 'in-flight' } } }));
      const ok = rawCli(repo, 'next', '--repo-root', repo, '--campaign-dir', customCampaignDir);
      expect(ok).toMatchObject({ code: 0, out: { loop: null, skipped: [{ id: 'debt', reason: 'has an open issue' }] } });
    }));
});
