import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { classifyMergeRisk } from './lib/merge-gate/merge-risk.ts';

const HEAD = 'a'.repeat(40);
const root = makeTempDir('merge-approval');
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const verdictFile = path.join(root, 'verdict.json');
fs.writeFileSync(verdictFile, JSON.stringify(classifyMergeRisk({ files: [{ path: '.env', status: 'M' }], headRef: 'claude/issue-5', headIsFork: false })));

const run = (script: string, args: string[]) => {
  const r = spawnSync('bun', ['run', path.join(import.meta.dir, script), ...args], { encoding: 'utf-8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const approval = (...args: string[]) => run('merge-approval.ts', args);
const base = ['--pr', '9', '--head', HEAD, '--verdict', verdictFile];
const ask = (dir: string, id = 'PD-1') => approval(...base, '--id', id, '--campaign-dir', dir);

let dirs = 0;
const campaign = (decisions?: string): string => {
  const dir = path.join(root, `campaign-${dirs++}`);
  fs.mkdirSync(dir);
  if (decisions !== undefined) fs.writeFileSync(path.join(dir, 'owner-decisions.json'), decisions);
  return dir;
};

describe('merge-approval CLI', () => {
  test('prints the text for the question, and counts the answer that park and resolve record for it', () => {
    const unasked = approval(...base);
    expect(unasked.status).toBe(1);
    const { approved, question } = JSON.parse(unasked.stdout);
    expect(approved).toBe(false);

    const dir = campaign();
    const parkFile = path.join(root, 'park.json');
    fs.writeFileSync(
      parkFile,
      JSON.stringify({ question, options: [{ label: 'Approve' }, { label: 'Hold' }], recommended: 'Hold', refs: [5] }),
    );
    expect(run('campaign-record.ts', ['park', '--json-in', parkFile, '--campaign-dir', dir])).toMatchObject({ status: 0 });
    expect(run('campaign-record.ts', ['resolve', '--id', 'PD-1', '--answer', 'Approve', '--campaign-dir', dir])).toMatchObject({ status: 0 });

    const before = fs.readdirSync(dir).map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]);
    const yes = ask(dir);
    expect(yes.status).toBe(0);
    expect(JSON.parse(yes.stdout)).toEqual({ approved: true, reason: null, question });
    expect(fs.readdirSync(dir).map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs])).toEqual(before);

    const unknown = ask(dir, 'PD-2');
    expect(unknown.status).toBe(1);
    expect(JSON.parse(unknown.stdout).reason).toContain('PD-2');
  });

  test.each<[string, string | undefined]>([
    ['is missing', undefined],
    ['is no JSON', '{'],
    ['has no decisions', '{}'],
    ['holds a malformed row', '{"decisions":[{"text":"x"}]}'],
  ])('exits 2 when owner-decisions.json %s', (_name, content) => {
    const r = ask(campaign(content));
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
  });

  test('exits 2 when the verdict is missing or malformed', () => {
    const broken = path.join(root, 'broken.json');
    fs.writeFileSync(broken, '{"automerge":false}');
    expect(approval('--pr', '9', '--head', HEAD, '--verdict', broken).status).toBe(2);
    expect(approval('--pr', '9', '--head', HEAD, '--verdict', path.join(root, 'none.json')).status).toBe(2);
  });

  test.each([
    [['--pr', '9', '--head', HEAD]],
    [['--head', HEAD, '--verdict', verdictFile]],
    [['--pr', '#9', '--head', HEAD, '--verdict', verdictFile]],
    [['--pr', '9', '--head', 'abc1234', '--verdict', verdictFile]],
    [[...base, '--id', 'PD-1']],
    [[...base, '--campaign-dir', root]],
    [[...base, '--id', '7', '--campaign-dir', root]],
    [[...base, '--id', '--campaign-dir', root]],
    [[...base, '--force']],
  ])('exits 2 on the arguments %j', (args) => {
    const r = approval(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Usage:');
  });
});
