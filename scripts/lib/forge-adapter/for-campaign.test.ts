import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { adapterForCampaign } from './for-campaign.ts';

const withGitOrigin = (originUrl: string | null, fn: (campaignDir: string) => void) => {
  const dir = makeTempDir('for-campaign');
  const campaignDir = path.join(dir, '.blackhole');
  try {
    fs.mkdirSync(campaignDir, { recursive: true });
    if (originUrl !== null) {
      spawnSync('git', ['init', '--quiet'], { cwd: dir });
      spawnSync('git', ['remote', 'add', 'origin', originUrl], { cwd: dir });
    }
    fn(campaignDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('adapterForCampaign', () => {
  test('detects GitHub adapter from github.com origin', () => {
    withGitOrigin('https://github.com/acme/widgets.git', (campaignDir) => {
      const adapter = adapterForCampaign(campaignDir, { repo: 'acme/widgets' });
      expect(adapter.forge).toBe('github');
      expect(adapter.repo).toBe('acme/widgets');
    });
  });

  test('detects GitLab adapter from gitlab.com origin', () => {
    withGitOrigin('git@gitlab.com:acme/widgets.git', (campaignDir) => {
      const adapter = adapterForCampaign(campaignDir, { repo: 'acme/widgets' });
      expect(adapter.forge).toBe('gitlab');
    });
  });

  test('falls back to valid config.forge when origin is absent', () => {
    withGitOrigin(null, (campaignDir) => {
      const adapter = adapterForCampaign(campaignDir, { repo: 'codeberg.org/acme/widgets', forge: 'gitea' });
      expect(adapter.forge).toBe('gitea');
    });
  });

  test('falls back to github when origin is absent and config.forge is invalid or omitted', () => {
    withGitOrigin(null, (campaignDir) => {
      expect(adapterForCampaign(campaignDir, { repo: 'acme/widgets' }).forge).toBe('github');
      expect(adapterForCampaign(campaignDir, { repo: 'acme/widgets', forge: 'unknown-forge' }).forge).toBe('github');
    });
  });
});
