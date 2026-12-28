import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { waiverLintTargets } from '../dispatch-waiver-lint.ts';
import { withTempDir } from '../test-fixtures.ts';
import { assembleCampaignChains, CAMPAIGN_CHAINS_PARTS, CAMPAIGN_CHAINS_SRC_SUBDIR, syncCampaignChains } from './campaign-chains.ts';
import { root } from './paths.ts';
import { copyWorkflows } from './trees.ts';

const WORKFLOWS_DIR = path.join(root, 'workflows');
const PARTS_DIR = path.join(WORKFLOWS_DIR, CAMPAIGN_CHAINS_SRC_SUBDIR);
const committed = fs.readFileSync(path.join(WORKFLOWS_DIR, 'campaign-chains.js'), 'utf-8');

describe('campaign-chains parts', () => {
  test('the assembled parts equal the committed workflow, one script that starts with export const meta', () => {
    expect(assembleCampaignChains()).toBe(committed);
    expect(committed.startsWith('export const meta = {')).toBe(true);
    expect(committed.match(/^export /gm)).toHaveLength(1);
    expect(committed).not.toMatch(/^import /m);
  });

  test('every file of the parts directory is on the list, so none is left out of the workflow', () => {
    expect(fs.readdirSync(PARTS_DIR).sort()).toEqual([...CAMPAIGN_CHAINS_PARTS].sort());
  });

  test('no part is longer than 300 lines', () => {
    const lines = CAMPAIGN_CHAINS_PARTS.map((file) => [file, fs.readFileSync(path.join(PARTS_DIR, file), 'utf-8').trimEnd().split('\n').length] as const);
    expect(lines.filter(([, count]) => count > 300)).toEqual([]);
  });

  test('a missing part is an error that names it', () => {
    for (const missing of CAMPAIGN_CHAINS_PARTS) {
      withTempDir('campaign-chains-missing-', (dir) => {
        for (const part of CAMPAIGN_CHAINS_PARTS) if (part !== missing) fs.writeFileSync(path.join(dir, part), `// ${part}\n`);
        expect(() => assembleCampaignChains(dir)).toThrow(`assembleCampaignChains: missing source part ${path.join(dir, missing)}`);
      });
    }
  });

  test('the sync overwrites a hand edit, reads CRLF parts as LF and is idempotent', () => {
    withTempDir('campaign-chains-sync-', (dir) => {
      const parts = path.join(dir, CAMPAIGN_CHAINS_SRC_SUBDIR);
      fs.mkdirSync(parts, { recursive: true });
      for (const part of CAMPAIGN_CHAINS_PARTS) {
        fs.writeFileSync(path.join(parts, part), fs.readFileSync(path.join(PARTS_DIR, part), 'utf-8').replace(/\r?\n/g, '\r\n'));
      }
      const target = path.join(dir, 'campaign-chains.js');
      fs.writeFileSync(target, `${committed}// a hand edit\n`);
      expect(syncCampaignChains(dir)).toBe(committed);
      expect(syncCampaignChains(dir)).toBe(committed);
      expect(fs.readFileSync(target, 'utf-8')).toBe(committed);
    });
  });

  test('the shipped copy and the waiver lint see the assembled file and no part', () => {
    withTempDir('campaign-chains-ship-', (dest) => {
      copyWorkflows(dest);
      expect(fs.readdirSync(path.join(dest, 'workflows'))).toContain('campaign-chains.js');
      expect(fs.readdirSync(path.join(dest, 'workflows'))).not.toContain('src');
    });
    const linted = waiverLintTargets(root).map((file) => path.relative(WORKFLOWS_DIR, path.resolve(root, file)));
    expect(linted).toContain('campaign-chains.js');
    expect(linted.filter((file) => file.startsWith('src'))).toEqual([]);
  });
});
