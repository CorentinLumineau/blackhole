import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

// CLI contract for scripts/record-route.ts against a tmp campaign dir.
const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'record-route.ts');
const gate = path.join(root, 'route-artifacts.ts');

let dir: string;
beforeEach(() => {
  dir = makeTempDir('record-route');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ docs_governance: { enabled: false } }));
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'ready', phase: 'handle' } } }));
  fs.writeFileSync(
    path.join(dir, 'findings-ledger.json'),
    JSON.stringify({ refreshed_at: 'x', next_id: 1, findings: [], next_routing_id: 1, routing_decisions: [] }),
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const route = () => ({
  needs_split: false, needs_clarification: false, needs_research: false, needs_investigation: false,
  needs_design: false, needs_brainstorm: false, needs_analysis: false,
  task_type: 'feature', plan_mode: 'quick', security_review_required: false, docs_impact: false, ui: false,
  confidence: { split: 90, design: 90, plan_mode: 90, security: 90, docs: 90, brainstorm: 90, analysis: 90, ui: 90 },
  body_hash: 'a'.repeat(64), computed_at_phase: 'handle', revision: 1,
});
const routeFile = (data: unknown): string => {
  const p = path.join(dir, 'route-return.json');
  fs.writeFileSync(p, JSON.stringify(data));
  return p;
};
const good = () => routeFile({ status: 'routed', trigger: 'initial', route: route() });
const read = (name: string): string => fs.readFileSync(path.join(dir, name), 'utf-8');

const run = async (bin: string, args: string[]) => {
  const proc = Bun.spawn(['bun', 'run', bin, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};
const record = (file: string, issue = '7') => run(script, ['--campaign-dir', dir, '--issue', issue, '--route-file', file]);

describe('record-route CLI', () => {
  test('records both stores and the dispatch gate then sees the route', async () => {
    const before = await run(gate, ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch']);
    expect(before.code).toBe(1);
    expect(before.stderr).toContain('no route recorded');

    const r = await record(good());
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ recorded: true, id: 'R-00001', issue: 7 });
    expect(JSON.parse(read('queue.json')).issues['7'].route).toEqual(route());
    expect(JSON.parse(read('findings-ledger.json')).routing_decisions).toHaveLength(1);

    const after = await run(gate, ['--issue', '7', '--campaign-dir', dir, '--phase', 'dispatch']);
    expect(after.stderr).not.toContain('no route recorded');
    expect(after.code).toBe(0);
  });

  test('records a router adoption-trigger route', async () => {
    const r = await record(routeFile({ status: 'routed', trigger: 'adoption', route: { ...route(), revision: 2 } }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ recorded: true, id: 'R-00001', issue: 7 });
    expect(JSON.parse(read('findings-ledger.json')).routing_decisions[0].trigger).toBe('adoption');
  });

  test('a second identical run leaves both files byte-identical and exits 0', async () => {
    const file = good();
    await record(file);
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(file);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ recorded: false, id: null, issue: 7 });
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  test.each([
    ['an invalid route', () => routeFile({ status: 'routed', trigger: 'initial', route: { ...route(), needs_split: undefined } }), '7'],
    ['a status other than routed', () => routeFile({ status: 'error', error: 'boom' }), '7'],
    ['an issue absent from the queue', () => good(), '99'],
  ])('%s exits 1 and leaves both files byte-identical', async (_n, make, issue) => {
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(make(), issue);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('record-route:');
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  test('a refused queue install restores the ledger byte-identical', async () => {
    // A queue entry with an out-of-enum status makes the write guard refuse the queue candidate
    // after the ledger has already been installed.
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'ready', phase: 'handle' }, '8': { status: 'bogus', phase: 'handle' } } }),
    );
    const q = read('queue.json');
    const l = read('findings-ledger.json');
    const r = await record(good());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('queue write refused (ledger restored)');
    expect(read('queue.json')).toBe(q);
    expect(read('findings-ledger.json')).toBe(l);
  });

  test('an absent ledger is created on record, and removed again when the queue install is refused', async () => {
    fs.rmSync(path.join(dir, 'findings-ledger.json'));
    const ok = await record(good());
    expect(ok.code).toBe(0);
    const created = JSON.parse(read('findings-ledger.json'));
    expect(created.routing_decisions).toHaveLength(1);
    expect(created.routing_decisions[0].id).toBe('R-00001');

    fs.rmSync(path.join(dir, 'findings-ledger.json'));
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ refreshed_at: 'x', issues: { '7': { status: 'ready', phase: 'handle' }, '8': { status: 'bogus', phase: 'handle' } } }),
    );
    const refused = await record(good());
    expect(refused.code).toBe(1);
    expect(fs.existsSync(path.join(dir, 'findings-ledger.json'))).toBe(false);
  });

  test.each([[['--nope', 'x']], [['--issue', 'abc', '--route-file', 'f']], [[]]])('bad usage %p exits 2', async (extra) => {
    const r = await run(script, ['--campaign-dir', dir, ...extra]);
    expect(r.code).toBe(2);
  });

  test('attempt mode counts spawns, parks at limit, and refuses once a route is recorded', async () => {
    const first = await run(script, ['attempt', '--campaign-dir', dir, '--issue', '7']);
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({ recorded: true, issue: 7, router_attempts: 1 });
    expect(JSON.parse(read('queue.json')).issues['7'].router_attempts).toBe(1);

    const second = await run(script, ['attempt', '--campaign-dir', dir, '--issue', '7']);
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout)).toEqual({ recorded: true, issue: 7, router_attempts: 2 });
    expect(JSON.parse(read('queue.json')).issues['7'].notes).toBe('awaiting-user: router never recorded a route');

    const recorded = await record(good());
    expect(recorded.code).toBe(0);

    const after = await run(script, ['attempt', '--campaign-dir', dir, '--issue', '7']);
    expect(after.code).toBe(1);
    expect(after.stderr).toContain('already has a recorded route');
  });

  test('misspelled subcommand, stray positionals, --, and attempt --route-file exit 2 without touching state files', async () => {
    const file = good();
    const q = read('queue.json');
    const l = read('findings-ledger.json');

    const cases: Array<[string, string[]]> = [
      ['misspelled subcommand atempt', ['atempt', '--campaign-dir', dir, '--issue', '7', '--route-file', file]],
      ['stray positional before flags', ['extra', '--campaign-dir', dir, '--issue', '7', '--route-file', file]],
      ['stray positional between flags', ['--campaign-dir', dir, 'extra', '--issue', '7', '--route-file', file]],
      ['stray positional after flags', ['--campaign-dir', dir, '--issue', '7', '--route-file', file, 'extra']],
      ['single-dash stray flag', ['--campaign-dir', dir, '--issue', '7', '--route-file', file, '-f']],
      ['end-of-options marker', ['--campaign-dir', dir, '--issue', '7', '--route-file', file, '--']],
      ['end-of-options with trailing token', ['--campaign-dir', dir, '--issue', '7', '--route-file', file, '--', 'extra']],
      ['duplicate attempt positional', ['attempt', 'attempt', '--campaign-dir', dir, '--issue', '7']],
      ['attempt with stray positional', ['attempt', '--campaign-dir', dir, '--issue', '7', 'extra']],
      ['attempt with --', ['attempt', '--campaign-dir', dir, '--issue', '7', '--']],
      ['attempt with --route-file', ['attempt', '--campaign-dir', dir, '--issue', '7', '--route-file', file]],
      ['attempt with valueless --route-file', ['attempt', '--campaign-dir', dir, '--issue', '7', '--route-file']],
      ['prototype flag --__proto__', ['--campaign-dir', dir, '--issue', '7', '--route-file', file, '--__proto__', '1']],
    ];

    for (const [label, args] of cases) {
      const r = await run(script, args);
      expect(r.code, label).toBe(2);
      expect(r.stderr, label).toContain('record-route:');
      expect(r.stderr, label).toContain('usage:');
      expect(read('queue.json'), label).toBe(q);
      expect(read('findings-ledger.json'), label).toBe(l);
    }
  });

  test('empty, whitespace, valueless, or shadowed flags exit 2 before reading files', async () => {
    const file = good();
    fs.writeFileSync(path.join(dir, 'queue.json'), '{not valid json');

    const cases: Array<[string, string[]]> = [
      ['empty --route-file', ['--campaign-dir', dir, '--issue', '7', '--route-file', '']],
      ['whitespace --route-file', ['--campaign-dir', dir, '--issue', '7', '--route-file', '   ']],
      ['valueless --route-file at end', ['--campaign-dir', dir, '--issue', '7', '--route-file']],
      ['valueless --route-file before another flag', ['--route-file', '--campaign-dir', dir, '--issue', '7']],
      ['shadowed empty --route-file', ['--route-file', '', '--campaign-dir', dir, '--issue', '7', '--route-file', file]],
      ['empty --campaign-dir', ['--campaign-dir', '', '--issue', '7', '--route-file', file]],
      ['whitespace --campaign-dir', ['--campaign-dir', '   ', '--issue', '7', '--route-file', file]],
      ['relative --campaign-dir', ['--campaign-dir', 'rel/.blackhole', '--issue', '7', '--route-file', file]],
      ['valueless --campaign-dir', ['--campaign-dir', '--issue', '7', '--route-file', file]],
      ['empty --issue', ['--campaign-dir', dir, '--issue', '', '--route-file', file]],
      ['whitespace --issue', ['--campaign-dir', dir, '--issue', '   ', '--route-file', file]],
      ['valueless --issue', ['--campaign-dir', dir, '--issue', '--route-file', file]],
      ['overflow --issue', ['--campaign-dir', dir, '--issue', '999999999999999999999999', '--route-file', file]],
      ['attempt empty --campaign-dir', ['attempt', '--campaign-dir', '   ', '--issue', '7']],
      ['attempt valueless --issue', ['attempt', '--campaign-dir', dir, '--issue']],
    ];

    for (const [label, args] of cases) {
      const r = await run(script, args);
      expect(r.code, label).toBe(2);
      expect(r.stderr, label).toContain('record-route:');
      expect(r.stderr, label).toContain('usage:');
    }
  });
});

describe('record-route module import safety and parseCliArgs', () => {
  test('importing scripts/record-route.ts does not exit and exports main and parseCliArgs', async () => {
    const mod = await import('./record-route.ts');
    expect(typeof mod.main).toBe('function');
    expect(typeof mod.parseCliArgs).toBe('function');
  });

  test('parseCliArgs parses valid record and attempt invocations', async () => {
    const { parseCliArgs } = await import('./record-route.ts');
    expect(parseCliArgs(['--campaign-dir', '/abs/.blackhole', '--issue', '7', '--route-file', 'route.json'])).toEqual({
      mode: 'record',
      campaignDir: '/abs/.blackhole',
      issue: 7,
      routeFile: 'route.json',
    });
    expect(parseCliArgs(['attempt', '--campaign-dir', '/abs/.blackhole', '--issue', '7'])).toEqual({
      mode: 'attempt',
      campaignDir: '/abs/.blackhole',
      issue: 7,
    });
  });

  test('parseCliArgs rejects bad invocations via onUsage without exiting', async () => {
    const { parseCliArgs } = await import('./record-route.ts');
    const onUsage = (message: string): never => {
      throw new Error(message);
    };
    expect(() => parseCliArgs(['atempt', '--campaign-dir', '/abs/.blackhole', '--issue', '7', '--route-file', 'r.json'], onUsage)).toThrow(
      'unexpected argument: atempt',
    );
    expect(() => parseCliArgs(['--campaign-dir', '/abs/.blackhole', '--issue', '7', '--route-file', ''], onUsage)).toThrow(
      '--route-file requires a non-empty value',
    );
    expect(() => parseCliArgs(['--campaign-dir', '/abs/.blackhole', '--issue', '7', '--route-file', '   '], onUsage)).toThrow(
      '--route-file requires a non-empty value',
    );
    expect(() => parseCliArgs(['attempt', '--campaign-dir', '/abs/.blackhole', '--issue', '7', '--route-file', 'r.json'], onUsage)).toThrow(
      'unknown flag(s): --route-file',
    );
  });
});
