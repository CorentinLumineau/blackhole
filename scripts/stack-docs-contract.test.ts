import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanGitEnv, runGit, withTempDir } from './lib/test-fixtures.ts';
import { issuesOf } from './lib/worktree-removal.ts';

const ref = (name: string) => readFileSync(join(import.meta.dir, '..', 'src', 'references', name), 'utf8');

const section = (doc: string, heading: string) => {
  const start = doc.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/\n#{2,3} /);
  return next === -1 ? rest : rest.slice(0, next);
};

describe('stacked-child conflict recovery doc', () => {
  const body = section(ref('merge-conflict-protocol.md'), '## Stacked child after its parent merges');

  test('names the manual merge a worker must start, since the replay leaves no merge in progress', () => {
    expect(body).toContain('git fetch origin');
    expect(body).toMatch(/git merge origin\/<target_branch>/);
  });
});

describe('a stacked child that conflicts while its parent is open', () => {
  const protocol = ref('merge-conflict-protocol.md');
  const heading = 'Stacked child while its parent is open';
  const body = section(protocol, `## ${heading}`);

  test('merges the parent branch in and pushes normally, after restack was tried', () => {
    expect(body).toMatch(/stack-repair\.ts restack --apply[\s\S]*git merge origin\/<parent_branch>/);
    expect(body).toMatch(/normal push/);
    expect(body).toMatch(/never[^.]*rebase[^.]*force-push/i);
  });

  test('is the first test of Attempt 1, ahead of the rebase onto the target branch', () => {
    const attempt = section(protocol, '## Attempt strategy');
    expect(attempt).toContain(`§ ${heading}`);
    expect(attempt.indexOf(`§ ${heading}`)).toBeLessThan(attempt.indexOf('git rebase origin/<target_branch>'));
  });

  test('is named by the trigger, the worker contract, the edge cases, Step 0.5 and the conflict gate', () => {
    for (const part of ['## Trigger', '## Worker delegation', '## Edge cases']) expect(section(protocol, part)).toContain(`§ ${heading}`);
    expect(section(ref('phase-loop.md'), '**Step 0.5').split('**Step 0.6')[0]).toContain(`§ ${heading}`);
    expect(ref('gate-modules/05-conflict-resolution-gate.md')).toContain(`§ ${heading}`);
  });

  test('the restack row says a rejected push restores the base and asks for a local update first', () => {
    const row = ref('phase-loop.md').split('\n').find((l) => l.startsWith('| `restack` |')) ?? '';
    expect(row).not.toContain('the base has already moved');
    expect(row).toMatch(/`push-rejected`[^;]*base[^;]*back[^;]*local child branch/);
  });
});

describe('queue-dag Step 3 conflict filter', () => {
  const body = section(ref('queue-dag.md'), '### Step 3 — Conflict filter');

  test('does not promise a dispatch-time depth deferral that pickStackParent never makes', () => {
    expect(body).not.toMatch(/stack depth cap\s+is reached/);
    expect(body).toMatch(/stack-check\.ts/);
  });

  test('drops REGENERATED_PATHS members from touch_paths before comparing', () => {
    expect(body).toContain('REGENERATED_PATHS');
  });
});

describe('merge-conflict-protocol class 1 root index step', () => {
  const body = section(ref('merge-conflict-protocol.md'), '## Classification rule');

  test('scopes the generate-doc-index regenerate to Scope-1 and sends consumer repos to class 3', () => {
    expect(body).toContain('Scope-1');
    expect(body).toContain('class 3');
  });
});

describe('stack commands on a forge other than GitHub', () => {
  const dir = join(import.meta.dir, '..', 'src', 'references');
  const commands = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/stack-(?:check|parent|repair)\.ts[^`]*--repo-slug[^`]*/g)].map((m) => `${f}: ${m[0].replace(/\s+/g, ' ')}`));

  test('every command that names the repo names its forge, since the scripts default to github', () => {
    expect(commands.length).toBeGreaterThan(5);
    // An optional `[...]` part does not count: whoever leaves it out gets the default.
    expect(commands.filter((c) => !c.replace(/\[[^\]]*\]/g, '').includes('--forge <config.forge>'))).toEqual([]);
  });

  test('parent-landed names the checkout, whose origin picks the instance', () => {
    const landed = commands.filter((c) => c.includes(' parent-landed '));
    expect(landed.length).toBeGreaterThan(0);
    expect(landed.filter((c) => !c.includes('--repo-root'))).toEqual([]);
  });
});

describe('parent-landed doc rule', () => {
  test('merge-gate § 7 names parent-landed and forbids deciding landing by ancestry', () => {
    const body = section(ref('merge-gate.md'), '## 7. Stacked-child tip capture and post-merge repair');
    expect(body).toContain('parent-landed');
    expect(body).toMatch(/never[^\n]*--is-ancestor/i);
  });

  test('the only --is-ancestor mentions under src/references are the allowlisted ones', () => {
    const dir = join(import.meta.dir, '..', 'src', 'references');
    const hits = readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .filter((f) => readFileSync(join(dir, f), 'utf8').includes('--is-ancestor'))
      .sort();
    expect(hits).toEqual(['merge-gate.md']);
    const prohibitions = ref('merge-gate.md').split('\n').filter((l) => l.includes('--is-ancestor'));
    expect(prohibitions).toHaveLength(1);
    expect(prohibitions[0]).toMatch(/never/i);
  });
});

describe('per-PR merge after review-artifact promotion (#2903)', () => {
  const body = section(ref('phase-loop.md'), '## Merge protocol');

  test('waits on CI again and pins both merge transports to the green SHA', () => {
    expect(body).toMatch(/2\.7\.[^\n]*second wait[^\n]*repeat it/);
    expect(body).toContain('--sha <green sha>');
    expect(body).toContain('--match-head-commit <green sha>');
    expect(body).not.toContain('head sha from step 0.8');
  });

  test('the independence check is given the reviewed head, and phase-loop routes to that invocation', () => {
    expect(body).toMatch(/check-review-independence\.ts` as `merge-gate\.md` § Review independence/);
    expect(section(ref('merge-gate.md'), '## Review independence (unconditional)')).toMatch(
      /check-review-independence\.ts[^`]*--reviewed-head <sha>[^`]*--repo-root/,
    );
  });

  test('the second wait, the independence rerun and a refused pin are spelled out', () => {
    expect(body).toMatch(/2\.7\.[^\n]*skip[^\n]*`headRefOid`/i);
    expect(body).toMatch(/check-review-independence[^\n]*--head <green sha>/);
    expect(body).toMatch(/--match-head-commit` refuses[^\n]*\*\*STOP\*\*/);
    expect(body).toMatch(/batch[^\n]*`settle`[^\n]*§ 9/);
  });

  test('the dry run of land is logged beside the protocol', () => {
    expect(body).toMatch(/run `bun run scripts\/land-shadow\.ts record --pr <n> --at <merge or step> --campaign-dir /);
  });

  test('a Gitea or GitLab run finds a merge command pinned to the reviewed head', () => {
    expect(body).toContain('`forge-channels.md` § Gitea and GitLab');
    const merge = section(ref('forge-channels.md'), '## Gitea and GitLab').split('\n').find((l) => l.startsWith('| Merge PR'));
    expect(merge).toContain('"head_commit_id": "<green sha>"');
    expect(merge).toContain('"delete_branch_after_merge": false');
    expect(merge).toContain('--sha <green sha> --auto-merge=false --yes');
  });
});

describe('conflict worker delegation', () => {
  const [open, push] = [...section(ref('merge-conflict-protocol.md'), '## Worker delegation').matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);

  test('its commands start at the PR head and push there, and refuse a head that moved', () => {
    withTempDir('conflict-worker-', (dir) => {
      const [origin, repo, other] = ['origin', 'repo', 'other'].map((d) => join(dir, d));
      const out = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() }).stdout.trim();
      const commit = (cwd: string, message: string) =>
        runGit(cwd, ['-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '--quiet', '--allow-empty', '-m', message]);
      runGit(dir, ['init', '--quiet', '--bare', '-b', 'main', origin]);
      runGit(dir, ['clone', '--quiet', origin, repo]);
      runGit(repo, ['switch', '--quiet', '-C', 'main']);
      commit(repo, 'base');
      runGit(repo, ['push', '--quiet', 'origin', 'main:main']);
      // The head has another name than `<lane>/issue-9`, as an adopted or reopened PR does, and no local branch.
      runGit(dir, ['clone', '--quiet', origin, other]);
      runGit(other, ['switch', '--quiet', '-c', 'claude/issue-9-2']);
      commit(other, 'the work of the PR');
      runGit(other, ['push', '--quiet', 'origin', 'claude/issue-9-2:claude/issue-9-2']);

      const oid = out(other, 'rev-parse', 'HEAD');
      const wt = join(dir, `wt-9-conflict-${oid}`);
      const run = (command: string) => {
        const filled = Object.entries({
          'abs repo-root': repo, 'repo-root': repo, 'abs scratchpad': dir, issue: '9', worktree: wt, headRefName: 'claude/issue-9-2', headRefOid: oid,
        }).reduce((c, [name, value]) => c.replaceAll(`<${name}>`, value), command);
        expect(filled).not.toMatch(/<\w[\w -]*>/);
        return spawnSync('bash', ['-ec', filled], { cwd: dir, encoding: 'utf8', env: { ...cleanGitEnv(), BLACKHOLE_PLUGIN_ROOT: join(import.meta.dir, '..') } }).status;
      };
      expect(run(open)).toBe(0);
      expect(issuesOf({ path: wt, branch: null })).toEqual(['9']);
      commit(wt, 'resolved');
      expect(run(push)).toBe(0);
      expect(out(origin, 'log', '--format=%s', 'claude/issue-9-2').split('\n')).toEqual(['resolved', 'the work of the PR', 'base']);

      commit(wt, 'pushed over a head that moved');
      expect(run(push)).not.toBe(0);
    });
  });

  test('the worktree is never opened from the target branch, and an adopted PR is merged into, not rebased', () => {
    const protocol = ref('merge-conflict-protocol.md');
    expect(section(protocol, '## Worker delegation')).not.toContain('git worktree add ... origin/<target_branch>');
    expect(section(protocol, '## Attempt strategy')).toMatch(/adopted PR[^.]*\s+never rebased or force-pushed/);
    expect(ref('gate-modules/05-conflict-resolution-gate.md')).toContain('`git rev-parse HEAD` must print the `headRefOid`');
  });
});
