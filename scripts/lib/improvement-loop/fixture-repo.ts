import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runGit } from '../test-fixtures.ts';

// The metric is the line count of debt.txt; in a noisy repo the first run in a worktree reads 100 too
// high and the third 5 too low, so only the median is right.
export const METRIC = [
  '[ -f debt.txt ] || exit 1',
  'n=$(cat .runs 2>/dev/null || echo 0); echo $((n + 1)) > .runs',
  'v=$(($(wc -l < debt.txt)))',
  '[ -f noisy ] && [ "$n" = 0 ] && v=$((v + 100))',
  '[ -f noisy ] && [ "$n" = 2 ] && v=$((v - 5))',
  `printf '{"metric_id":"debt","commit_sha":"%s","method_version":"1.0.0","value":%d}' "$(git rev-parse HEAD)" "$v"`,
].join('\n');

export const git = (repo: string, ...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).stdout.trim();
export const write = (repo: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};
export const commit = (repo: string, message: string): string => {
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '--quiet', '-m', message]);
  return git(repo, 'rev-parse', 'HEAD');
};
export const debt = (n: number) => 'x\n'.repeat(n);
