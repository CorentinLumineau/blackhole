import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from './lib/doc-contract.ts';
import { makeTempDir } from './lib/fs.ts';

const scriptPath = path.resolve(import.meta.dirname, 'doc-curate.ts');
const run = (args: string[]) =>
  Bun.spawn(['bun', 'run', scriptPath, ...args], {
    cwd: path.resolve(import.meta.dirname, '..'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
const out = async (proc: ReturnType<typeof run>) =>
  Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);

const dirs: string[] = [];
const makeRepo = (): string => {
  const dir = makeTempDir('doc-curate-cli');
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

const write = (rootDir: string, relPath: string, content: string): void => {
  const abs = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
};

const staleDate = (): string =>
  new Date(Date.now() - (BUNDLED_DOC_CONTRACT.thresholds.deprecation_window_days + 5) * 86_400_000)
    .toISOString()
    .slice(0, 10);

const docWithStatus = (status: string, lastUpdated: string): string =>
  `---\ntype: analysis\nsummary: "Test"\nstatus: ${status}\nreview_trigger: "on release"\ncreated: 2025-01-01\nlast_updated: ${lastUpdated}\n---\n\n# Test\n`;

describe('doc-curate CLI', () => {
  test('dry run exits 0 with JSON archivable/skipped and leaves tree untouched', async () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/old.md', docWithStatus('deprecated', staleDate()));

    const [code, stdout] = await out(run(['--repo-root', repo]));
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.archivable).toEqual([
      {
        path: 'notes/old.md',
        from: 'documentation/notes/old.md',
        to: 'documentation/_archive/notes/old.md',
      },
    ]);
    expect(parsed.skipped).toEqual([]);
    expect(fs.existsSync(path.join(repo, 'documentation/notes/old.md'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'documentation/_archive/notes/old.md'))).toBe(false);
  });

  test('--check exits 1 when candidates exist', async () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/old.md', docWithStatus('deprecated', staleDate()));

    const [code, stdout] = await out(run(['--repo-root', repo, '--check']));
    expect(code).toBe(1);
    const parsed = JSON.parse(stdout);
    expect(parsed.archivable).toHaveLength(1);
  });

  test('--check exits 0 on a clean tree', async () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/live.md', docWithStatus('current', staleDate()));

    const [code, stdout] = await out(run(['--repo-root', repo, '--check']));
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.archivable).toEqual([]);
  });

  test('--apply moves archivable docs and exits 0', async () => {
    const repo = makeRepo();
    write(repo, 'documentation/notes/old.md', docWithStatus('deprecated', staleDate()));

    const [code, stdout] = await out(run(['--repo-root', repo, '--apply']));
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.moved).toEqual(['notes/old.md']);
    expect(fs.existsSync(path.join(repo, 'documentation/notes/old.md'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'documentation/_archive/notes/old.md'))).toBe(true);
  });

  test('--apply and --check together exit 2 (usage)', async () => {
    const repo = makeRepo();
    const [code, , stderr] = await out(run(['--repo-root', repo, '--apply', '--check']));
    expect(code).toBe(2);
    expect(stderr).toContain('Usage');
  });

  test('missing --repo-root exits 2 (usage)', async () => {
    const [code, , stderr] = await out(run(['--check']));
    expect(code).toBe(2);
    expect(stderr).toContain('doc-curate: missing required flag --repo-root');
    expect(stderr).toContain('Usage');
  });

  test('unknown flag exits 2 (usage)', async () => {
    const repo = makeRepo();
    const [code, , stderr] = await out(run(['--repo-root', repo, '--bogus']));
    expect(code).toBe(2);
    expect(stderr).toContain('Usage');
  });

  test('nonexistent --repo-root exits 1 (refused)', async () => {
    const missing = path.join(makeRepo(), 'does-not-exist');
    const [code, , stderr] = await out(run(['--repo-root', missing]));
    expect(code).toBe(1);
    expect(stderr).toContain('does-not-exist');
  });
});
