import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

// CLI contract for scripts/record-adoption.ts against a tmp campaign dir.
const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'record-adoption.ts');

let dir: string;
const queueFile = () => path.join(dir, 'queue.json');
const readQueue = () => JSON.parse(fs.readFileSync(queueFile(), 'utf-8'));
const write = (name: string, data: unknown): string => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
  return p;
};
beforeEach(() => {
  dir = makeTempDir('record-adoption');
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  write('queue.json', { refreshed_at: 'x', issues: { '7': { status: 'blocked', phase: 'review', notes: 'another lane: stitch', route: { needs_design: false } } } });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = async (args: string[]) => {
  const proc = Bun.spawn(['bun', 'run', script, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};
const prFile = (over: Record<string, unknown> = {}) => write('pr.json', { number: 70, state: 'OPEN', headRefName: 'stitch/x', isCrossRepository: false, ...over });
const adoptArgs = (file: string) => ['adopt', '--campaign-dir', dir, '--issue', '7', '--pr', '70', '--head-ref', 'stitch/x', '--pr-file', file];
const manifestFile = () =>
  write('manifest.json', {
    issue: 7, updated_at: 'x',
    entries: [{ route: 'plan', sub_mode: null, produced_by: 'planner', declared_at: 'x', staged_path: '.blackhole/staged/7/p.md', target_path: 'documentation/plans/p.md', target_kind: 'new_file' }],
  });

describe('adopt', () => {
  test('writes the marker, links the PR, clears the lane note and keeps status and phase', async () => {
    const r = await run(adoptArgs(prFile()));
    expect(r.code).toBe(0);
    const entry = readQueue().issues['7'];
    expect(entry.adopted).toMatchObject({ pr: 70, head_ref: 'stitch/x', stage: 'plan' });
    expect(entry).toMatchObject({ pr: 70, notes: null, status: 'blocked', phase: 'review' });
  });

  test('a second run records nothing and exits 0', async () => {
    await run(adoptArgs(prFile()));
    const before = fs.readFileSync(queueFile(), 'utf-8');
    const r = await run(adoptArgs(prFile()));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ recorded: false });
    expect(fs.readFileSync(queueFile(), 'utf-8')).toBe(before);
  });

  test.each([
    ['cross-repository PR', { isCrossRepository: true }],
    ['closed PR', { state: 'CLOSED' }],
    ['other head branch', { headRefName: 'other/y' }],
    ['other PR number', { number: 71 }],
  ])('refuses a %s with exit 1 and the queue byte-identical', async (_name, over) => {
    const before = fs.readFileSync(queueFile(), 'utf-8');
    const r = await run(adoptArgs(prFile(over)));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('record-adoption');
    expect(fs.readFileSync(queueFile(), 'utf-8')).toBe(before);
  });

  test('refuses an issue the queue does not hold and a live another-session hold', async () => {
    expect((await run([...adoptArgs(prFile()).map((a) => (a === '7' ? '8' : a))])).code).toBe(1);
    write('queue.json', { issues: { '7': { status: 'blocked', notes: 'another session: abc' } } });
    expect((await run(adoptArgs(prFile()))).code).toBe(1);
    expect(readQueue().issues['7'].adopted).toBeUndefined();
  });
});

describe('module import safety', () => {
  test('importing scripts/record-adoption.ts has no CLI side effects and exports main', async () => {
    const mod = await import('./record-adoption.ts');
    expect(typeof mod.main).toBe('function');
    expect(typeof mod.parseCliArgs).toBe('function');
  });
});

describe('usage', () => {
  test.each([
    ['no subcommand', []],
    ['unknown subcommand', ['nope', '--campaign-dir', '/x', '--issue', '7']],
    ['prototype subcommand toString', ['toString']],
    ['prototype subcommand constructor', ['constructor', '--campaign-dir', '/x', '--issue', '7']],
    ['prototype subcommand __proto__', ['__proto__']],
    ['prototype subcommand valueOf', ['valueOf']],
    ['relative campaign dir', ['attempt', '--campaign-dir', 'rel', '--issue', '7', '--outcome', 'failed']],
    ['empty campaign dir', ['attempt', '--campaign-dir', '', '--issue', '7', '--outcome', 'failed']],
    ['whitespace campaign dir', ['attempt', '--campaign-dir', '   ', '--issue', '7', '--outcome', 'failed']],
    ['bad issue', ['attempt', '--campaign-dir', '/x', '--issue', 'abc', '--outcome', 'failed']],
    ['overflow issue', ['attempt', '--campaign-dir', '/x', '--issue', '999999999999999999999999', '--outcome', 'failed']],
    ['valueless repeated issue', ['attempt', '--campaign-dir', '/x', '--issue', '--issue', '7', '--outcome', 'failed']],
    ['bad outcome', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'maybe']],
    ['valueless outcome', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome']],
    ['empty outcome', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', '  ']],
    ['unknown flag', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', '--bogus', '1']],
    ['valueless unknown flag', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', '--bogus']],
    ['prototype flag __proto__', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', '--__proto__', '1']],
    ['stray positional before flags', ['attempt', 'stray', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed']],
    ['stray positional after flags', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', 'stray']],
    ['single-dash stray flag', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', '-f']],
    ['end-of-options marker', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', '--']],
    ['end-of-options with trailing flag', ['attempt', '--campaign-dir', '/x', '--issue', '7', '--outcome', 'failed', '--', '--bogus', '1']],
    ['adopt missing pr', ['adopt', '--campaign-dir', '/x', '--issue', '7', '--head-ref', 'branch', '--pr-file', '/p']],
    ['adopt valueless pr', ['adopt', '--campaign-dir', '/x', '--issue', '7', '--pr', '--head-ref', 'branch', '--pr-file', '/p']],
    ['adopt empty head-ref', ['adopt', '--campaign-dir', '/x', '--issue', '7', '--pr', '70', '--head-ref', '  ', '--pr-file', '/p']],
    ['adopt empty pr-file', ['adopt', '--campaign-dir', '/x', '--issue', '7', '--pr', '70', '--head-ref', 'branch', '--pr-file', '']],
    ['adopt valueless pr-file', ['adopt', '--campaign-dir', '/x', '--issue', '7', '--pr', '70', '--head-ref', 'branch', '--pr-file']],
    ['advance to plan', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'plan', '--manifest', '/m']],
    ['advance empty manifest', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'carry', '--manifest', '   ']],
    ['advance carry with --diff-file value', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'carry', '--manifest', '/m', '--diff-file', '/d']],
    ['advance carry with valueless --diff-file', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'carry', '--manifest', '/m', '--diff-file']],
    ['advance done without diff', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'done', '--manifest', '/m']],
    ['advance done with valueless diff', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'done', '--manifest', '/m', '--diff-file']],
    ['advance done with empty diff', ['advance', '--campaign-dir', '/x', '--issue', '7', '--to', 'done', '--manifest', '/m', '--diff-file', '  ']],
  ])('exits 2 on %s', async (_name, args) => {
    const r = await run(args);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('record-adoption:');
    expect(r.stderr).toContain('usage:');
  });

  test('validates subcommand flags before reading corrupt queue.json or missing/corrupt manifest and pr-file', async () => {
    write('queue.json', '{not valid json');
    const badManifest = write('bad-manifest.json', '{not valid json');
    const missingFile = path.join(dir, 'does-not-exist.json');

    const cases: Array<[string, string[]]> = [
      ['adopt bad --pr before reading queue/pr-file', ['adopt', '--campaign-dir', dir, '--issue', '7', '--pr', '0', '--head-ref', 'branch', '--pr-file', missingFile]],
      ['adopt empty --head-ref before reading queue/pr-file', ['adopt', '--campaign-dir', dir, '--issue', '7', '--pr', '70', '--head-ref', '   ', '--pr-file', missingFile]],
      ['adopt missing --pr-file before reading queue', ['adopt', '--campaign-dir', dir, '--issue', '7', '--pr', '70', '--head-ref', 'branch']],
      ['advance done missing --diff-file before reading queue/manifest', ['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'done', '--manifest', badManifest]],
      ['advance done empty --diff-file before reading missing manifest', ['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'done', '--manifest', missingFile, '--diff-file', '']],
      ['advance carry with --diff-file before reading queue/manifest', ['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'carry', '--manifest', badManifest, '--diff-file', missingFile]],
      ['attempt bad --outcome before reading queue', ['attempt', '--campaign-dir', dir, '--issue', '7', '--outcome', 'unknown']],
    ];

    for (const [label, args] of cases) {
      const r = await run(args);
      expect(r.code, label).toBe(2);
      expect(r.stderr, label).toContain('usage:');
    }
  });
});

describe('advance and attempt', () => {
  test('advance carry then done walks the stages, reading the manifest and diff files', async () => {
    await run(adoptArgs(prFile()));
    const m = manifestFile();
    const toCarry = await run(['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'carry', '--manifest', m]);
    expect(toCarry.code).toBe(0);
    expect(readQueue().issues['7'].adopted.stage).toBe('carry');

    const lacking = write('diff.txt', 'src/a.ts\n');
    const before = fs.readFileSync(queueFile(), 'utf-8');
    const refused = await run(['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'done', '--manifest', m, '--diff-file', lacking]);
    expect(refused.code).toBe(1);
    expect(fs.readFileSync(queueFile(), 'utf-8')).toBe(before);

    const full = write('diff.txt', 'src/a.ts\ndocumentation/plans/p.md\n');
    expect((await run(['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'done', '--manifest', m, '--diff-file', full])).code).toBe(0);
    expect(readQueue().issues['7'].adopted.stage).toBe('done');
  });

  test('advance carry is refused with an absent manifest, queue untouched', async () => {
    await run(adoptArgs(prFile()));
    const before = fs.readFileSync(queueFile(), 'utf-8');
    const r = await run(['advance', '--campaign-dir', dir, '--issue', '7', '--to', 'carry', '--manifest', path.join(dir, 'absent.json')]);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(queueFile(), 'utf-8')).toBe(before);
  });

  test('attempt blocked parks the entry with awaiting-plan-approval', async () => {
    await run(adoptArgs(prFile()));
    const r = await run(['attempt', '--campaign-dir', dir, '--issue', '7', '--outcome', 'blocked']);
    expect(r.code).toBe(0);
    expect(readQueue().issues['7']).toMatchObject({ notes: 'awaiting-plan-approval: adoption plan blocked', adopted: { plan_attempts: 1 } });
  });

  test('attempt on an entry that was never adopted exits 1', async () => {
    expect((await run(['attempt', '--campaign-dir', dir, '--issue', '7', '--outcome', 'failed'])).code).toBe(1);
  });
});
