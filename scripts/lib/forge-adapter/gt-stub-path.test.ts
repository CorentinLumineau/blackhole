import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { IS_WINDOWS, writeBunCliStub } from '../test-fixtures.ts';
import { resetGtIdentityCache } from './gt-cli.ts';
import { createForgeAdapter } from './index.ts';

// Offline proof that the Gitea backend needs only `gt`: PATH holds one stub directory, so a spawn
// of `tea` (or any other binary) would fail the test. The stub uses Bun directly via writeBunCliStub
// so no POSIX /bin/sh dependency is required.

const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dir, '../../../fixtures/gt', name), 'utf-8');

const PR_ROW = JSON.stringify({
  number: 41,
  title: 't',
  body: 'b',
  state: 'open',
  head: { ref: 'blackhole/issue-1', sha: 'abc', repo: { full_name: 'owner/repo' } },
  base: { ref: 'main', repo: { full_name: 'owner/repo' } },
});

const stubScript = (dir: string, version: string): string => `
const fs = require('fs');
const logPath = ${JSON.stringify(path.join(dir, 'calls.log'))};
const args = process.argv.slice(2);
const cmd = args[0];
if (cmd === '--version') {
  console.log(${JSON.stringify(version.trim())});
  process.exit(0);
}
if (cmd === 'auth') {
  console.log(${JSON.stringify(fixture('auth-status.json').trim())});
  process.exit(0);
}
if (cmd === 'api') {
  fs.appendFileSync(logPath, 'ARGV:' + args.join(' ') + '\\n');
  if (args.join(' ').includes('--input -')) {
    const body = fs.readFileSync(0, 'utf-8').replace(/\\r?\\n$/, '');
    fs.appendFileSync(logPath, 'BODY:' + body + '\\n');
  }
  process.stderr.write('HTTP/1.1 201 Created\\n');
  console.log(args.join(' ').includes('pulls') ? ${JSON.stringify(PR_ROW)} : '{"id":1}');
  process.exit(0);
}
process.exit(2);
`;

describe('Gitea backend with only a stub gt on PATH', () => {
  let dir: string;
  let originalPath: string | undefined;

  const install = (version: string) => {
    writeBunCliStub(dir, 'gt', stubScript(dir, version));
    // Windows needs System32 beside the stub dir so the cmd.exe shim can start; still no tea.
    process.env.PATH = IS_WINDOWS ? [dir, path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')].join(path.delimiter) : dir;
    resetGtIdentityCache();
  };
  const log = (): string[] => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf-8').split('\n').filter(Boolean) : []);

  beforeEach(() => {
    dir = makeTempDir('blackhole-gt-stub');
    originalPath = process.env.PATH;
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    resetGtIdentityCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('prCreate and prComment reach gt api with the JSON body on stdin', async () => {
    install(fixture('version-gitea.txt'));
    const adapter = createForgeAdapter({ forge: 'gitea', repo: 'forge.example.test/owner/repo' });

    const pr = await adapter.prCreate({ title: 't', body: 'b', head: 'blackhole/issue-1', base: 'main' });
    await adapter.prComment(41, 'LGTM');

    expect(pr).toMatchObject({ number: 41, headRefName: 'blackhole/issue-1', baseRefName: 'main', state: 'OPEN' });
    expect(log()).toEqual([
      'ARGV:api -i -X POST repos/owner/repo/pulls --input -',
      'BODY:{"title":"t","body":"b","head":"blackhole/issue-1","base":"main"}',
      'ARGV:api -i -X POST repos/owner/repo/issues/41/comments --input -',
      'BODY:{"body":"LGTM"}',
    ]);
  });

  test('a Graphite gt makes prCreate throw before any api call', async () => {
    install(fixture('version-graphite.synthetic.txt'));
    const adapter = createForgeAdapter({ forge: 'gitea', repo: 'forge.example.test/owner/repo' });

    await expect(adapter.prCreate({ title: 't', body: 'b', head: 'h', base: 'main' })).rejects.toThrow(/Graphite/);

    expect(log()).toEqual([]);
  });
});
