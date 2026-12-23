import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { root } from './lib/build/paths.ts';
import { readComposedAgentDoc } from './lib/check-common.ts';
import { IS_WINDOWS, runGit, withTempDir } from './lib/test-fixtures.ts';

const carry = readComposedAgentDoc('src/agents/implementer.md').split('## Carry Staged Artifacts')[1]?.split('\n## ')[0] ?? '';
const step = fs.readFileSync(path.join(root, 'src/references/phase-implement.md'), 'utf-8').split('\n## Carry check\n')[1]?.split('\n## ')[0] ?? '';
const block = step.match(/```bash\n([\s\S]*?)```/)?.[1] ?? '';

describe.skipIf(IS_WINDOWS)('the last check of the carry', () => {
  test('comes after the carried files are committed and refuses the hand-back', () => {
    const order = ['*   **Commit**', '*   **Last check** (`V-AUTO-03`): `phase-implement.md` § Carry check, before every hand-back.', '*   **PR-body record**'].map((anchor) => carry.indexOf(anchor));
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(step.replace(/\s+/g, ' ')).toMatch(/before every hand-back.*carry again, commit and repeat the check\..*With any other reason left, return `status: blocked` with the output, never a hand-back/);
  });

  test('run as written, refuses a document that was not carried and passes once it is', () => {
    withTempDir('carry-check', (dir) => {
      const write = (rel: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), content);
      };
      const target = 'documentation/plans/plan-x.md';
      const at = '2026-01-01T00:00:00.000Z';
      write('.gitignore', '.blackhole/\n');
      write('.blackhole/config.json', '{}');
      write('.blackhole/queue.json', JSON.stringify({ issues: { 7: { route: { needs_design: false } } } }));
      write('.blackhole/staged/7/manifest.json', JSON.stringify({ issue: 7, entries: [{ route: 'plan', sub_mode: null, produced_by: 'planner', declared_at: at, staged_path: '.blackhole/staged/7/plan-x.md', target_path: target, target_kind: 'new_file' }] }));
      const commit = (message: string): void => {
        runGit(dir, ['add', '-A']);
        runGit(dir, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', message]);
      };
      runGit(dir, ['init', '--quiet', '-b', 'main']);
      commit('base');
      runGit(dir, ['checkout', '--quiet', '-b', 'work']);
      write('src/x.ts', 'export {};\n');
      commit('code');

      const script = path.join(import.meta.dirname, 'route-artifacts.ts');
      const commands = block.replaceAll('<base>', 'main').replaceAll('<N>', '7').replaceAll('{repo_root}', dir).replaceAll('<this worktree>', dir).replace('bun run scripts/route-artifacts.ts', `"${process.execPath}" run "${script}"`);
      const check = () => {
        const p = Bun.spawnSync(['bash', '-c', commands], { cwd: os.tmpdir(), stdout: 'pipe', stderr: 'pipe' });
        return { code: p.exitCode, err: p.stderr.toString().trim() };
      };
      expect(check()).toEqual({ code: 1, err: `route-artifacts: issue #7 (V-AUTO-03): staged target ${target} is not in the PR diff, and main does not hold the staged text` });
      write(target, '# Plan\n');
      commit('plan');
      expect(check()).toEqual({ code: 0, err: '' });
    });
  });
});
