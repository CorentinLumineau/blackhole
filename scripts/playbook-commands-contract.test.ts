import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Commands and field names the playbooks hand to a session, checked for what they answer.

const SRC = join(import.meta.dir, '..', 'src');
const docs = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.md'))
  .map((file) => ({ file, text: readFileSync(join(SRC, file), 'utf8') }));
const doc = (name: string) => docs.find((d) => d.file.replaceAll('\\', '/') === name)!.text;

describe.skipIf(process.platform === 'win32')('branch tracking sweep', () => {
  const repo = mkdtempSync(join(tmpdir(), 'sweep-'));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
    expect(r.stderr + r.status).toEndWith('0');
  };

  test('names each worker branch, of any lane, that tracks a protected branch', () => {
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    git('remote', 'add', 'origin', repo);
    for (const ref of ['main', 'claude/issue-3']) git('update-ref', `refs/remotes/origin/${ref}`, 'main');
    for (const branch of ['blackhole/issue-1', 'claude/issue-2', 'cursor/issue-4-slug', 'feature/other']) git('branch', '--track', branch, 'origin/main');
    git('branch', '--track', 'claude/issue-3', 'origin/claude/issue-3');
    const command = /```bash\n(git for-each-ref[\s\S]*?)```/.exec(doc('references/orchestrator-dispatch.md'))![1].replace('<target_branch>', 'main');
    const swept = spawnSync('bash', ['-c', command], { cwd: repo, encoding: 'utf8' });
    expect(swept.stdout.trim().split('\n')).toEqual(['blackhole/issue-1', 'claude/issue-2', 'cursor/issue-4-slug']);
  });
});

test('no playbook asks the remote for a fixed-prefix worker branch', () => {
  expect(docs.filter((d) => d.text.includes('refs/heads/blackhole/')).map((d) => d.file)).toEqual([]);
});

test('every label list reads past the default page of 30', () => {
  const reads = docs.flatMap((d) => [...d.text.matchAll(/gh label list --json[^\n|`]*/g)].map((m) => m[0]));
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) expect(read).toContain('--limit 1000');
});

test('CONFLICTING is compared with `mergeable`, the field that has it', () => {
  expect(docs.filter((d) => /mergeStateStatus\s*(?::|[!=]=)\s*"?CONFLICTING/.test(d.text)).map((d) => d.file)).toEqual([]);
});
