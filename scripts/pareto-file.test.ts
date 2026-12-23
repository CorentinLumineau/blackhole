import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.join(import.meta.dir, 'pareto-file.ts');
const ROOT = path.join(import.meta.dir, '..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const run = (...args: string[]) => {
  const r = Bun.spawnSync(['bun', SCRIPT, ...args], { stderr: 'pipe', stdout: 'pipe' });
  return { code: r.exitCode, out: r.stdout.toString().trim(), raw: r.stdout.toString(), err: r.stderr.toString() };
};

describe('pareto-file CLI', () => {
  test('line prints the formatter line', () => {
    expect(run('line', '--gain', '7', '--effort', '5')).toMatchObject({ code: 0, out: 'Pareto: gain=7 effort=5 priority=42' });
  });
  test('label prints the bucket label', () => {
    expect(run('label', '--gain', '7', '--effort', '5').out).toBe('pareto:P3');
    expect(run('label', '--gain', '10', '--effort', '1').out).toBe('pareto:P1');
    expect(run('label', '--gain', '2', '--effort', '9').out).toBe('pareto:P4');
  });
  test('edit-args swaps a stale label', () => {
    expect(run('edit-args', '--gain', '8', '--effort', '4', '--labels', 'ready,pareto:P3').out).toBe('--add-label pareto:P2 --remove-label pareto:P3');
  });
  test('edit-args is empty when already correct', () => {
    expect(run('edit-args', '--gain', '8', '--effort', '4', '--labels', 'pareto:P2')).toMatchObject({ code: 0, out: '' });
  });
  test('body upserts the line into the file content', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-file-'));
    dirs.push(dir);
    const f = path.join(dir, 'body.md');
    fs.writeFileSync(f, 'hello');
    expect(run('body', '--gain', '7', '--effort', '5', '--body-file', f).out).toBe('hello\n\nPareto: gain=7 effort=5 priority=42');
  });
  test('body adds no trailing newline and is stable when re-run on its own output', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-file-'));
    dirs.push(dir);
    const f = path.join(dir, 'body.md');
    fs.writeFileSync(f, 'hello');
    const first = run('body', '--gain', '7', '--effort', '5', '--body-file', f).raw;
    expect(first).toBe('hello\n\nPareto: gain=7 effort=5 priority=42');
    fs.writeFileSync(f, first);
    expect(run('body', '--gain', '7', '--effort', '5', '--body-file', f).raw).toBe(first);
  });
  test('a valueless --gain exits 2 instead of reading as 1', () => {
    const r = run('line', '--gain', '--effort', '5');
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
  });
  test.each([
    [['nope', '--gain', '7', '--effort', '5']],
    [['line', '--effort', '5']],
    [['line', '--gain', '0', '--effort', '5']],
    [['line', '--gain', '7', '--effort', '11']],
    [['line', '--gain', '1.5', '--effort', '5']],
    [['line', '--gain', '7', '--effort', '5', '--bogus', 'x']],
    [['body', '--gain', '7', '--effort', '5', '--body-file', '/nonexistent/body.md']],
  ])('exits 2 with usage for %j', (args) => {
    const r = run(...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain('Usage:');
  });
});

describe('prose coverage', () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  test.each([
    'src/references/forge-sync.md', 'src/references/phase-loop.md', 'src/references/hunt/filing.md',
    'src/references/blackhole-protocol.md', 'src/references/orchestrator-dispatch.md', 'src/references/phase-implement.md',
    'src/agents/orchestrator.md', 'src/agents/coordinator.md',
  ])('%s cites scripts/pareto-file.ts', (rel) => {
    expect(read(rel)).toContain('scripts/pareto-file.ts');
  });
  test.each(['src/references/queue-dag.md', 'src/references/phase-loop.md'])('%s cites scripts/wave-plan.ts', (rel) => {
    expect(read(rel)).toContain('scripts/wave-plan.ts');
  });
});

describe('forge-sync.md applies edit-args under bash and zsh (#2905)', () => {
  const line = fs
    .readFileSync(path.join(ROOT, 'src/references/forge-sync.md'), 'utf8')
    .split('\n')
    .find((l) => l.startsWith('if [ -n "$edit_args" ]'))!;

  test.skipIf(process.platform === 'win32').each(['bash', 'zsh'].filter((shell) => Bun.which(shell) !== null))(
    '%s passes each flag and label as its own argument',
    (shell) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pareto-edit-args-'));
      dirs.push(dir);
      fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@"\n`, { mode: 0o755 });
      const script = `edit_args='--add-label pareto:P2 --remove-label pareto:P3'\n${line}`;
      const r = Bun.spawnSync([shell, '-c', script], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
      expect(r.stdout.toString().trim().split('\n')).toEqual(['issue', 'edit', 'N', '--add-label', 'pareto:P2', '--remove-label', 'pareto:P3']);
    },
  );
});
