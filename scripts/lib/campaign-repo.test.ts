import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { campaignRepo } from './campaign-repo.ts';
import { withTempDir } from './test-fixtures.ts';
import { campaignRepo as reexportedCampaignRepo } from './wave-receipt.ts';

describe('campaignRepo', () => {
  test('reads non-empty repo string from config.json', () => {
    withTempDir('bh-campaign-repo-', (root) => {
      const campaignDir = path.join(root, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets' }));
      expect(campaignRepo(campaignDir)).toBe('acme/widgets');
      expect(reexportedCampaignRepo(campaignDir)).toBe('acme/widgets');
    });
  });

  test('falls back to parent folder name when config.json is absent or repo is missing/empty', () => {
    withTempDir('bh-campaign-repo-fb-', (root) => {
      const repoDir = path.join(root, 'my-project');
      const campaignDir = path.join(repoDir, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      expect(campaignRepo(campaignDir)).toBe('my-project');

      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: '' }));
      expect(campaignRepo(campaignDir)).toBe('my-project');

      fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 42 }));
      expect(campaignRepo(campaignDir)).toBe('my-project');
    });
  });

  test('resolves relative campaignDir before taking parent folder name when config.json is absent or omits repo', () => {
    withTempDir('bh-campaign-repo-rel-', (root) => {
      const campaignDir = path.join(root, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      const subCampaignDir = path.join(root, 'subdir', '.blackhole');
      fs.mkdirSync(subCampaignDir, { recursive: true });

      const expected = path.basename(root);
      const origCwd = process.cwd();
      try {
        process.chdir(root);
        expect(campaignRepo('.blackhole')).toBe(expected);
        expect(campaignRepo('./.blackhole')).toBe(expected);

        fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({}));
        expect(campaignRepo('.blackhole')).toBe(expected);
        expect(campaignRepo('./.blackhole')).toBe(expected);

        fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: '' }));
        expect(campaignRepo('.blackhole')).toBe(expected);
        expect(campaignRepo('./.blackhole')).toBe(expected);

        expect(campaignRepo('subdir/.blackhole')).toBe('subdir');
      } finally {
        process.chdir(origCwd);
      }
    });
  });

  test('throws on unreadable or malformed config.json rather than falling back silently', () => {
    withTempDir('bh-campaign-repo-bad-', (root) => {
      const campaignDir = path.join(root, '.blackhole');
      fs.mkdirSync(campaignDir, { recursive: true });
      fs.writeFileSync(path.join(campaignDir, 'config.json'), '{not-json');
      expect(() => campaignRepo(campaignDir)).toThrow();
    });
  });

  test('forge-adapter/pr-landing.ts does not import upward from wave-receipt.ts', () => {
    const prLandingSrc = fs.readFileSync(path.join(import.meta.dirname, 'forge-adapter', 'pr-landing.ts'), 'utf-8');
    expect(prLandingSrc).not.toContain('wave-receipt');
    expect(prLandingSrc).toContain("from '../campaign-repo.ts'");
  });
});
