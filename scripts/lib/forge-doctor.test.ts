import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as cli from './forge-adapter/cli.ts';
import * as glabCli from './forge-adapter/glab-cli.ts';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { checkForgeAuthSync } from './forge-doctor.ts';

describe('checkForgeAuthSync github', () => {
  let runGhSpy: ReturnType<typeof spyOn<typeof cli, 'runGh'>>;

  afterEach(() => {
    runGhSpy?.mockRestore();
  });

  test('reports ok with github.com host when logged in', () => {
    runGhSpy = spyOn(cli, 'runGh').mockReturnValue({
      status: 0,
      stdout: 'Logged in to github.com as octocat\n',
      stderr: '',
      error: null,
    });
    expect(checkForgeAuthSync('github')).toEqual({ ok: true, host: 'github.com', channel: 'gh' });
  });

  test('reports missing gh binary on ENOENT', () => {
    runGhSpy = spyOn(cli, 'runGh').mockReturnValue({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
    });
    const result = checkForgeAuthSync('github');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('GitHub CLI not found');
  });

  test('reports a non-zero gh auth status exit', () => {
    runGhSpy = spyOn(cli, 'runGh').mockReturnValue({
      status: 1,
      stdout: '',
      stderr: 'not logged in',
      error: null,
    });
    expect(checkForgeAuthSync('github')).toEqual({ ok: false, detail: 'not logged in' });
  });

  // ADR-048: a token that `gh auth status` rejects can still reach REST, which is all scripts use.
  test('reports the rest channel when gh auth status fails but gh api works', () => {
    runGhSpy = spyOn(cli, 'runGh').mockImplementation((args) => ({
      status: args[0] === 'api' ? 0 : 1,
      stdout: args[0] === 'api' ? '{}' : '',
      stderr: args[0] === 'api' ? '' : 'X Failed to log in to github.com using token (GH_TOKEN)',
      error: null,
    }));
    const result = checkForgeAuthSync('github');
    expect(result).toMatchObject({ ok: true, channel: 'rest' });
    expect(result.detail).toContain('REST only');
  });
});

describe('checkForgeAuthSync gitea', () => {
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawnSync'>>;
  const fixture = (name: string): string => fs.readFileSync(path.join(import.meta.dir, '../../fixtures/gt', name), 'utf-8');

  afterEach(() => {
    spawnSpy?.mockRestore();
  });

  const stub = (version: string, auth: string, authStatus = 0) => {
    spawnSpy = spyOn(childProcess, 'spawnSync').mockImplementation(((_t: string, args: string[]) => ({
      status: args[0] === '--version' ? 0 : authStatus,
      stdout: args[0] === '--version' ? version : auth,
      stderr: '',
      pid: 1,
      output: [],
      signal: null,
    })) as never);
  };

  test('reports ok when gt is Gitea\'s and holds an active credential', () => {
    stub(fixture('version-gitea.txt'), fixture('auth-status.json'));
    expect(checkForgeAuthSync('gitea')).toEqual({ ok: true });
  });

  test('reports a missing gt binary on ENOENT', () => {
    spawnSpy = spyOn(childProcess, 'spawnSync').mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
      error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
      pid: 0,
      output: [],
      signal: null,
    } as never);
    const result = checkForgeAuthSync('gitea');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('Gitea CLI (gt) not found');
  });

  test('names the Graphite clash when gt is not Gitea\'s', () => {
    stub(fixture('version-graphite.synthetic.txt'), fixture('auth-status.json'));
    const result = checkForgeAuthSync('gitea');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('Graphite');
  });

  test('reports no login on an empty account list', () => {
    stub(fixture('version-gitea.txt'), fixture('auth-status-empty.json'));
    const result = checkForgeAuthSync('gitea');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('gt auth login --host URL');
  });

  test('reports no login on a non-zero gt auth status exit', () => {
    stub(fixture('version-gitea.txt'), '', 4);
    const result = checkForgeAuthSync('gitea');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('gt auth login --host URL');
  });
});

describe('checkForgeAuthSync gitlab', () => {
  let runGlabSpy: ReturnType<typeof spyOn<typeof glabCli, 'runGlab'>>;

  afterEach(() => {
    runGlabSpy?.mockRestore();
  });

  test('reports ok with the GitLab host when logged in', () => {
    runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: 0,
      stdout: 'GitLab: gitlab.com as user (glab)\n',
      stderr: '',
      error: null,
    });
    expect(checkForgeAuthSync('gitlab')).toEqual({ ok: true, host: 'gitlab.com' });
  });

  test('reports missing glab binary on ENOENT', () => {
    runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
    });
    const result = checkForgeAuthSync('gitlab');
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('GitLab CLI (glab) not found');
  });

  test('reports a non-zero glab auth status exit', () => {
    runGlabSpy = spyOn(glabCli, 'runGlab').mockReturnValue({
      status: 1,
      stdout: '',
      stderr: 'no token found',
      error: null,
    });
    expect(checkForgeAuthSync('gitlab')).toEqual({ ok: false, detail: 'no token found' });
  });
});
