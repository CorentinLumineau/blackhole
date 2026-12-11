import { describe, expect, test } from 'bun:test';
import { createForgeAdapter, GiteaForgeAdapter, GitHubForgeAdapter, GitLabForgeAdapter } from './index.ts';

describe('createForgeAdapter', () => {
  test('defaults to GitHubForgeAdapter when forge is omitted', () => {
    const adapter = createForgeAdapter({ repo: 'acme/widgets' });
    expect(adapter).toBeInstanceOf(GitHubForgeAdapter);
    expect(adapter.forge).toBe('github');
  });

  test('constructs GiteaForgeAdapter and GitLabForgeAdapter for explicit forges', () => {
    expect(createForgeAdapter({ repo: 'codeberg.org/acme/widgets', forge: 'gitea' })).toBeInstanceOf(GiteaForgeAdapter);
    expect(createForgeAdapter({ repo: 'acme/widgets', forge: 'gitlab' })).toBeInstanceOf(GitLabForgeAdapter);
  });

  test('throws on unsupported forge name', () => {
    expect(() => createForgeAdapter({ repo: 'acme/widgets', forge: 'bitbucket' as never })).toThrow(/unsupported forge "bitbucket"/);
  });
});
