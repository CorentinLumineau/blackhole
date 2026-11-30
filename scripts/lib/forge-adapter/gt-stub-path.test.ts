import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { resetGtIdentityCache } from './gt-cli.ts';
import { createForgeAdapter } from './index.ts';

// Offline proof that the Gitea backend needs only `gt`: PATH holds one stub directory, so a spawn
// of `tea` (or any other binary) would fail the test. The stub uses only shell builtins because
// nothing else is on PATH.

const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dir, '../../../fixtures/gt', name), 'utf-8');

const PR_ROW = JSON.stringify({
  number: 41,
  title: 't',
  body: 'b',
  state: 'open',
  head: { ref: 'blackhole/issue-1', sha: 'abc', repo: { full_name: 'owner/repo' } },
  base: { ref: 'main', repo: { full_name: 'owner/repo' } },
});

const stubScript = (dir: string, version: string): string => `#!/bin/sh
LOG='${dir}/calls.log'
case "$1" in
  --version)
    printf '%s\\n' '${version.trim()}'
    exit 0 ;;
  auth)
    printf '%s\\n' '${fixture('auth-status.json').trim()}'
    exit 0 ;;
  api)
    printf 'ARGV:%s\\n' "$*" >> "$LOG"
    case "$*" in
      *'--input -'*) IFS= read -r body; printf 'BODY:%s\\n' "$body" >> "$LOG" ;;
    esac
    printf 'HTTP/1.1 201 Created\\n' >&2
    case "$*" in
      *pulls*) printf '%s\\n' '${PR_ROW}' ;;
      *) printf '%s\\n' '{"id":1}' ;;
    esac
    exit 0 ;;
esac
exit 2
`;

describe('Gitea backend with only a stub gt on PATH', () => {
  let dir: string;
  let originalPath: string | undefined;

  const install = (version: string) => {
    fs.writeFileSync(path.join(dir, 'gt'), stubScript(dir, version), { mode: 0o755 });
    process.env.PATH = dir;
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
