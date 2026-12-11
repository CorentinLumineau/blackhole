import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { listScenarios, loadScenario, runScenario, SCENARIOS_DIR } from './runner.ts';
import { makeTempDir } from '../fs.ts';

const withScenarioCopy = async (id: string, edit: (dir: string) => void, fn: (dir: string) => Promise<void>) => {
  const root = makeTempDir('e2e-runner');
  try {
    const dir = path.join(root, id);
    fs.cpSync(path.join(SCENARIOS_DIR, id), dir, { recursive: true });
    edit(dir);
    await fn(dir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

describe('runScenario', () => {
  test('ingest-new-issue yields one ready queue entry, no forge writes and a one-step trace', async () => {
    const out = await runScenario(path.join(SCENARIOS_DIR, 'ingest-new-issue'));
    expect(Object.keys((out['queue.json'] as { issues: object }).issues)).toEqual(['7']);
    expect((out['queue.json'] as { issues: Record<string, { status: string }> }).issues['7'].status).toBe('ready');
    expect(out['forge-writes.jsonl']).toEqual([]);
    expect(out['trace.json']).toMatchObject([{ step: 1, name: 'forge-sync', exit: 0 }]);
  });

  test('two runs of one scenario are byte-identical', async () => {
    const dir = path.join(SCENARIOS_DIR, 'singleton-dispatch');
    expect(JSON.stringify(await runScenario(dir))).toBe(JSON.stringify(await runScenario(dir)));
  });

  test('refuses to start when gh would not resolve to the shim', async () => {
    const empty = makeTempDir('e2e-no-shim');
    try {
      await expect(runScenario(path.join(SCENARIOS_DIR, 'ingest-new-issue'), { shimDir: empty })).rejects.toThrow(/gh resolves to .*not .*\/gh; refusing to run against a real forge/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  test('an unscripted argv ends the scenario and names the argv', async () => {
    await withScenarioCopy(
      'ingest-new-issue',
      (dir) => {
        const forge = path.join(dir, 'seed', 'forge.json');
        fs.writeFileSync(forge, fs.readFileSync(forge, 'utf8').replace('"repo": "acme/widgets"', '"repo": "other/repo"'));
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 1: unscripted argv: api -X GET repos\/acme\/widgets\/issues\?state=open/);
      },
    );
  });

  test('executes review, check-run, merge-pr, rebase, and edit-pr lifecycle events', async () => {
    await withScenarioCopy(
      'singleton-dispatch',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'lifecycle-smoke',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [
              { run: 'forge-sync' },
              { forge_event: 'open-pr', issue: 11, branch: 'blackhole/issue-11', body: 'Closes #11' },
              { forge_event: 'open-pr', issue: 12, branch: 'blackhole/issue-12', base: 'blackhole/issue-11', body: 'Closes #12' },
              { forge_event: 'check-run', pr: 14, name: 'ci', conclusion: 'success' },
              { forge_event: 'review', pr: 14, event: 'APPROVE', body: 'LGTM' },
              { forge_event: 'merge-pr', pr: 14, merge_method: 'squash' },
              { forge_event: 'rebase', pr: 15, base: 'main' },
              { forge_event: 'edit-pr', pr: 15, body: 'Closes #12\n\nRebased' },
              { run: 'forge-sync' },
            ],
          }),
        );
      },
      async (dir) => {
        const out = await runScenario(dir);
        const writes = out['forge-writes.jsonl'] as Array<{ op: string }>;
        expect(writes.map((w) => w.op)).toEqual([
          'pr-create',
          'pr-create',
          'check-run',
          'pr-review',
          'pr-merge',
          'pr-edit',
          'pr-update-branch',
          'pr-edit',
        ]);
        const issues = (out['queue.json'] as { issues: Record<string, { status: string; pr: number | null }> }).issues;
        expect(issues['11'].status).toBe('merged');
        expect(issues['12'].pr).toBe(15);
      },
    );
  });

  test('supports expect_exit on run steps', async () => {
    await withScenarioCopy(
      'ingest-new-issue',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'expect-exit-smoke',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [{ run: 'group-check', args: [], expect_exit: 2 }],
          }),
        );
      },
      async (dir) => {
        const out = await runScenario(dir);
        expect(out['trace.json']).toMatchObject([{ step: 1, name: 'group-check', exit: 2 }]);
      },
    );
  });

  test('open-pr creates the local branch in the throwaway repo and fails on an invalid ref name', async () => {
    await withScenarioCopy(
      'singleton-dispatch',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'scenario.json'),
          JSON.stringify({
            id: 'open-pr-invalid-branch',
            forge: 'github',
            repo: 'acme/widgets',
            steps: [
              { run: 'forge-sync' },
              { forge_event: 'open-pr', issue: 11, branch: 'bad..branch', body: 'Closes #11' },
            ],
          }),
        );
      },
      async (dir) => {
        await expect(runScenario(dir)).rejects.toThrow(/step 2 exited .*not a valid branch name/);
      },
    );
  });
});

describe('loadScenario', () => {
  test('rejects a forge the shim does not cover', async () => {
    await withScenarioCopy(
      'ingest-new-issue',
      (dir) => fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ id: 'x', forge: 'gitea', repo: 'a/b', steps: [{ run: 'forge-sync' }] })),
      async (dir) => {
        expect(() => loadScenario(dir)).toThrow(/forge must be "github"/);
      },
    );
  });

  test('listScenarios finds the committed scenarios', () => {
    expect(listScenarios()).toEqual(expect.arrayContaining(['ingest-new-issue', 'singleton-dispatch']));
  });
});
