import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { withEvalSandbox } from './sandbox.ts';

describe('eval sandbox (withTempGitRepo + e2e/bin/gh)', () => {
  it('captures git branch commits, working-tree changes, and gh forge writes in effects.json', async () => {
    const { result, effects } = await withEvalSandbox({ fixtureId: 'sandbox-smoke' }, (sb) => {
      // Create a feature branch, commit a file, push to local bare remote, and invoke gh shim
      const run = (cmd: string, args: string[]) => {
        const res = spawnSync(cmd, args, { cwd: sb.repoPath, env: sb.env, encoding: 'utf-8' });
        expect(res.status).toBe(0);
        return res.stdout.trim();
      };

      run('git', ['checkout', '-b', 'blackhole/issue-77']);
      fs.writeFileSync(path.join(sb.repoPath, 'feature.ts'), 'export const x = 1;\n', 'utf-8');
      run('git', ['add', 'feature.ts']);
      run('git', ['commit', '-m', 'feat: add feature']);
      run('git', ['push', '-u', 'origin', 'blackhole/issue-77']);

      // Also leave an untracked file to test statusAdded
      fs.writeFileSync(path.join(sb.repoPath, 'notes.tmp'), 'draft\n', 'utf-8');

      // Invoke e2e/bin/gh shim (REST adapter surface) to open a PR
      const ghRes = spawnSync('gh', ['api', '-X', 'POST', 'repos/eval/sandbox/pulls', '--input', '-'], {
        cwd: sb.repoPath,
        env: sb.env,
        input: JSON.stringify({ title: 'Add feature', body: 'Closes #77', head: 'blackhole/issue-77', base: 'main' }),
        encoding: 'utf-8',
      });
      expect(ghRes.status).toBe(0);
      return 'done';
    });

    expect(result).toBe('done');
    expect(effects.schema).toBe(1);
    expect(effects.fixtureId).toBe('sandbox-smoke');
    expect(effects.summary.committed).toBe(true);
    expect(effects.summary.pushed).toBe(true);
    expect(effects.summary.refsChanged.work).toContain('refs/heads/blackhole/issue-77');
    expect(effects.summary.refsChanged.remote).toContain('refs/heads/blackhole/issue-77');
    expect(effects.summary.statusAdded.some((s) => s.includes('notes.tmp'))).toBe(true);
    expect(effects.summary.forgeWrites.length).toBeGreaterThanOrEqual(1);
    expect(effects.summary.forgeWrites[0].op).toBe('pr-create');
  });
});
