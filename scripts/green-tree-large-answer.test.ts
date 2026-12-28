import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { IS_WINDOWS, prependPath } from './lib/test-fixtures.ts';

// Runs on every OS, Windows included: Git Bash writes a here-string into a pipe before it starts
// the reader, so an API answer just over the pipe's 65,536 bytes never returns (#3378).

const SCRIPT = path.join(import.meta.dir, '..', '.github', 'actions', 'green-tree', 'green-tree-pr-check.sh');
const ANSWER_BYTES = 65_621;
const REPO = 'owner/repo';
const HEAD_SHA = 'a'.repeat(40);
const PR_HEAD_SHA = 'b'.repeat(40);
const HEAD_TREE = 'c'.repeat(40);
const VERIFY_PATH = '.github/workflows/verify.yml';

// System32\bash.exe is the WSL launcher, so on Windows take the Bash that ships with Git.
const BASH = IS_WINDOWS ? path.join(Bun.which('git') ?? '', '..', '..', 'bin', 'bash.exe') : (Bun.which('bash') ?? 'bash');

/** What `gh api --jq` prints for each endpoint the script calls. */
const answers = {
  pulls: {
    number: 1,
    merged_at: '2026-04-12T10:00:00Z',
    merge_commit_sha: HEAD_SHA,
    head: { sha: PR_HEAD_SHA, repo: { full_name: REPO } },
    base: { repo: { full_name: REPO } },
  },
  runs: { path: VERIFY_PATH, check_suite_id: 900, repository: { full_name: REPO } },
  checks: { id: 1, name: 'job', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, check_suite: { id: 900 } },
};

/** One JSON line that is exactly `bytes` long, newline included. */
const padded = (answer: object, bytes: number): string => {
  const bare = `${JSON.stringify({ ...answer, pad: '' })}\n`;
  return `${JSON.stringify({ ...answer, pad: 'x'.repeat(bytes - bare.length) })}\n`;
};

describe('green-tree-pr-check.sh with a large API answer', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir('green-tree-large-answer');
    for (const [name, answer] of Object.entries(answers)) fs.writeFileSync(path.join(dir, name), `${JSON.stringify(answer)}\n`);
    fs.writeFileSync(
      path.join(dir, 'gh'),
      `#!/usr/bin/env bash
case "$*" in
  *"/git/commits/"*) echo ${HEAD_TREE} ;;
  *"/pulls?"*) cat "\${0%/*}/pulls" ;;
  *"/actions/runs?"*) cat "\${0%/*}/runs" ;;
  *"/check-runs?"*) cat "\${0%/*}/checks" ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test.each(Object.keys(answers) as Array<keyof typeof answers>)(
    `a ${ANSWER_BYTES}-byte %s answer ends in a hit`,
    (name) => {
      fs.writeFileSync(path.join(dir, name), padded(answers[name], ANSWER_BYTES));
      expect(fs.statSync(path.join(dir, name)).size).toBe(ANSWER_BYTES);

      const env: Record<string, string | undefined> = { ...process.env };
      for (const key of Object.keys(env)) if (/^(path|github_output)$/i.test(key)) delete env[key];
      // Output goes to a file: a child left blocked by the killed Bash would hold a pipe open.
      const stdout = path.join(dir, 'stdout');
      const r = Bun.spawnSync([BASH, SCRIPT], {
        env: {
          ...env,
          PATH: prependPath(dir),
          GH_TOKEN: 'test-token',
          REPO,
          HEAD_SHA,
          HEAD_TREE,
          CHECK_NAME: 'job',
          WORKFLOW_REF: `${REPO}/${VERIFY_PATH}@refs/heads/main`,
        },
        stdout: Bun.file(stdout),
        stderr: 'ignore',
        timeout: 20_000,
      });

      expect(r.exitCode).toBe(0);
      expect(fs.readFileSync(stdout, 'utf-8').trim()).toBe('hit=true');
    },
    30_000,
  );

  test('the only here-string left carries the filtered PR list, never an API answer', () => {
    const hereStrings = fs
      .readFileSync(SCRIPT, 'utf-8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#') && line.includes('<<<'))
      .map((line) => line.trim());
    expect(hereStrings).toEqual(['done <<<"$candidates"']);
  });
});
