import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as cli from './cli.ts';
import * as gtCli from './gt-cli.ts';
import { readRepoMergeSettings } from './merge-settings.ts';

describe('readRepoMergeSettings', () => {
  const spies: Array<{ mockRestore(): void }> = [];

  afterEach(() => {
    while (spies.length) spies.pop()!.mockRestore();
  });

  test('reads GitHub merge settings via runGhApiRestJson', () => {
    const spy = spyOn(cli, 'runGhApiRestJson').mockReturnValue({
      allow_squash_merge: true,
      allow_merge_commit: false,
      allow_rebase_merge: true,
    });
    spies.push(spy);
    const settings = readRepoMergeSettings('github', 'acme/widgets');
    expect(settings).toEqual({ allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: true });
    expect(spy).toHaveBeenCalledWith('GET', 'repos/acme/widgets');
  });

  test('reads Gitea merge settings via runGtApiJson stripping host prefix', () => {
    const spy = spyOn(gtCli, 'runGtApiJson').mockReturnValue({
      status: 200,
      data: { allow_squash_merge: true, allow_merge_commits: true, allow_rebase: false },
    });
    spies.push(spy);
    const settings = readRepoMergeSettings('gitea', 'codeberg.org/acme/widgets', '/work');
    expect(settings).toEqual({ allow_squash_merge: true, allow_merge_commits: true, allow_rebase: false });
    expect(spy).toHaveBeenCalledWith('GET', 'repos/acme/widgets', undefined, { repo: 'codeberg.org/acme/widgets', checkout: '/work' });
  });

  test('returns null for unsupported forge (gitlab)', () => {
    expect(readRepoMergeSettings('gitlab', 'acme/widgets')).toBeNull();
  });

  test('returns null when REST call throws, and names the error on stderr', () => {
    const stderr = spyOn(console, 'error').mockImplementation(() => {});
    spies.push(stderr);
    const spy = spyOn(cli, 'runGhApiRestJson').mockImplementation(() => {
      throw new Error('HTTP 500');
    });
    spies.push(spy);
    expect(readRepoMergeSettings('github', 'acme/widgets')).toBeNull();
    expect(stderr.mock.calls).toEqual([['merge settings of acme/widgets not read: HTTP 500']]);
  });
});
