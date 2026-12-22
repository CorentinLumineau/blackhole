import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const root = path.resolve(import.meta.dirname);
const scriptPath = path.join(root, 'stage-manifest.ts');
const run = (args: string[]) => Bun.spawn(['bun', 'run', scriptPath, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
const out = async (proc: ReturnType<typeof run>) =>
  Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);

const entryJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    route: 'plan',
    sub_mode: null,
    produced_by: 'planner',
    declared_at: '2026-11-26T10:00:00.000Z',
    staged_path: '.blackhole/staged/7/p.md',
    target_path: 'documentation/plans/p.md',
    target_kind: 'new_file',
    ...over,
  });

let dir: string;
let manifest: string;
beforeEach(() => {
  dir = makeTempDir('stage-manifest-cli');
  manifest = path.join(dir, 'manifest.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('stage-manifest CLI append', () => {
  test('valid entry: exits 0 and writes the manifest', async () => {
    const [code] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-json', entryJson()]));
    expect(code).toBe(0);
    expect(JSON.parse(fs.readFileSync(manifest, 'utf-8')).entries).toHaveLength(1);
  });

  test('missing flag exits 2 with usage', async () => {
    const [code, , stderr] = await out(run(['append', '--manifest', manifest]));
    expect(code).toBe(2);
    expect(stderr).toContain('stage-manifest: missing required flag --issue');
    expect(stderr).toContain('Usage');
  });

  test('an --entry-file that cannot be read exits 2 and names the file', async () => {
    const absent = path.join(dir, 'absent.json');
    const [code, , stderr] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-file', absent]));
    expect(code).toBe(2);
    expect(stderr).toContain('stage-manifest: ENOENT');
    expect(stderr).toContain(absent);
    expect(fs.existsSync(manifest)).toBe(false);
  });

  test('invalid entry exits 1 naming the manifest path', async () => {
    const [code, , stderr] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-json', entryJson({ target_kind: 'x' })]));
    expect(code).toBe(1);
    expect(stderr).toContain(manifest);
  });

  test('unparseable --entry-json exits 1 naming the manifest path', async () => {
    const [code, , stderr] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-json', '{nope']));
    expect(code).toBe(1);
    expect(stderr).toContain(manifest);
  });

  test('existing zero-byte manifest exits 1 naming the path and stays zero-byte', async () => {
    fs.writeFileSync(manifest, '');
    const [code, , stderr] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-json', entryJson()]));
    expect(code).toBe(1);
    expect(stderr).toContain(manifest);
    expect(fs.statSync(manifest).size).toBe(0);
  });

  test('--entry-file reads the entry from a file, including one with an apostrophe', async () => {
    const file = path.join(dir, 'entry.json');
    fs.writeFileSync(file, entryJson({ summary: "it's a plan" }));
    const [code] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-file', file]));
    expect(code).toBe(0);
    expect(JSON.parse(fs.readFileSync(manifest, 'utf-8')).entries[0].summary).toBe("it's a plan");
  });

  test('both --entry-json and --entry-file, or neither, exits 2', async () => {
    const file = path.join(dir, 'entry.json');
    fs.writeFileSync(file, entryJson());
    const [both] = await out(run(['append', '--manifest', manifest, '--issue', '7', '--entry-json', entryJson(), '--entry-file', file]));
    const [none] = await out(run(['append', '--manifest', manifest, '--issue', '7']));
    expect([both, none]).toEqual([2, 2]);
    expect(fs.existsSync(manifest)).toBe(false);
  });
});

describe('stage-manifest CLI waive', () => {
  const waive = (...args: string[]) => out(run(['waive', '--manifest', manifest, ...args]));
  const stage = (over: Record<string, unknown>[]) => fs.writeFileSync(manifest, JSON.stringify({ issue: 7, updated_at: 'x', entries: over.map((o) => JSON.parse(entryJson(o))) }));
  const reasons = () => JSON.parse(fs.readFileSync(manifest, 'utf-8')).entries.map((e: { waiver_reason?: string }) => e.waiver_reason);

  test('writes the reason on every entry that has none and keeps an earlier one', async () => {
    stage([{}, { waiver_reason: 'superseded by #99' }, { waiver_reason: ' ' }]);
    const [code, stdout] = await waive('--issue', '7', '--reason', 'closed without a pull request');
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ issue: 7, waived: 2, entries: 3 });
    expect(reasons()).toEqual(['closed without a pull request', 'superseded by #99', 'closed without a pull request']);
  });

  test('a missing manifest, another issue and a blank reason are refused and write nothing', async () => {
    const [absent, , message] = await waive('--issue', '7', '--reason', 'r');
    expect(absent).toBe(1);
    expect(message).toContain(manifest);
    expect(fs.existsSync(manifest)).toBe(false);
    stage([{}]);
    const before = fs.readFileSync(manifest, 'utf-8');
    expect((await waive('--issue', '8', '--reason', 'r'))[0]).toBe(1);
    expect((await waive('--issue', '7', '--reason', '  '))[0]).toBe(1);
    expect(fs.readFileSync(manifest, 'utf-8')).toBe(before);
  });

  test('a missing reason and a flag of append are usage errors', async () => {
    stage([{}]);
    expect((await waive('--issue', '7'))[0]).toBe(2);
    expect((await waive('--issue', '7', '--reason', 'r', '--entry-json', '{}'))[0]).toBe(2);
  });
});
