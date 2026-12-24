import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import * as forgeCli from './lib/forge-adapter/cli.ts';
import { makeTempDir } from './lib/fs.ts';
import { githubLookup, readAdrFile } from './prior-verdict.ts';

const root = path.resolve(import.meta.dirname);
const script = path.join(root, 'prior-verdict.ts');

let dir: string;
beforeEach(() => {
  dir = makeTempDir('prior-verdict');
  fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'documentation', 'decisions', 'ADR-080-board.md'),
    '---\ntype: adr\nstatus: accepted\nreview_trigger: "on Board leaving experimental, on release"\n---\n# ADR-080\n',
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = async (args: string[]) => {
  const proc = Bun.spawn(['bun', 'run', script, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code, stdout, stderr };
};
const issueFile = (body: string): string => {
  const p = path.join(dir, 'issue.json');
  fs.writeFileSync(p, JSON.stringify({ number: 1534, title: 't', body }));
  return p;
};

describe('readAdrFile', () => {
  test('reads status and review_trigger from the ADR frontmatter', () => {
    expect(readAdrFile(dir, 'ADR-080')).toEqual({ status: 'accepted', reviewTrigger: '"on Board leaving experimental, on release"' });
  });
  test('an absent ADR or decisions dir resolves to null', () => {
    expect(readAdrFile(dir, 'ADR-999')).toBeNull();
    expect(readAdrFile(path.join(dir, 'nope'), 'ADR-080')).toBeNull();
  });
});

describe('githubLookup', () => {
  test('a cited issue that cannot be read resolves to null and names the cause', () => {
    const get = spyOn(forgeCli, 'runGhApiRestJson').mockReturnValue({ number: 7, state: 'closed', title: 'T', body: '', labels: [] } as never);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(githubLookup('o/r', 7)).toEqual({ state: 'CLOSED' });
      expect(error).not.toHaveBeenCalled();
      get.mockImplementation(() => {
        throw new Error('HTTP 403: rate limited');
      });
      expect(githubLookup('o/r', 7)).toBeNull();
      expect(error.mock.calls).toEqual([['prior-verdict: o/r#7 not read: HTTP 403: rate limited']]);
    } finally {
      get.mockRestore();
      error.mockRestore();
    }
  });
});

describe('prior-verdict CLI', () => {
  test('a body citing an accepted ADR with a verdict phrase prints a close suggestion and park payload', async () => {
    const r = await run(['--issue-file', issueFile('Try Board. ADR-080 says not adopted.'), '--repo', 'Owner/plugin', '--repo-root', dir, '--forge', 'gitea']);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.suggest_close).toBe(true);
    expect(out.park.refs).toEqual([1534]);
    expect(out.candidates[0]).toMatchObject({ ref: 'ADR-080', triggers: 'unverifiable' });
  });

  test('a body with no verdict citation prints no candidates', async () => {
    const r = await run(['--issue-file', issueFile('Please add a feature.'), '--repo', 'Owner/plugin', '--repo-root', dir, '--forge', 'gitea']);
    expect(JSON.parse(r.stdout)).toEqual({ candidates: [], suggest_close: false, park: null });
  });

  test('a missing flag exits 2 with usage', async () => {
    const r = await run(['--repo', 'Owner/plugin']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('usage:');
  });
});
