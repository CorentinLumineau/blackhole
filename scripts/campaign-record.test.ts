import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { runRecord } from './campaign-record.ts';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(import.meta.dir, 'campaign-record.ts');

const withCampaign = (fn: (campaignDir: string) => void) => {
  const dir = makeTempDir('campaign-record-cli');
  const campaignDir = path.join(dir, '.blackhole');
  try {
    fs.mkdirSync(campaignDir, { recursive: true });
    fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
    fn(campaignDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('campaign-record CLI', () => {
  test('records scope, decision, park, and resolve via runRecord', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const scopeOut = runRecord(['scope', '--kind', 'in', '--text', 'Only auth issues', '--campaign-dir', campaignDir], now);
      expect(scopeOut).toContain('Scope: in — Only auth issues (1 entries)');

      const decOut = runRecord(['decision', '--text', 'Keep squash merge', '--refs', '12', '--campaign-dir', campaignDir], now);
      expect(decOut).toContain('Decision 2026-06-01: Keep squash merge (1 recorded)');

      const parkOut = runRecord(
        ['park', '--question', 'Ship v2?', '--options', 'Yes: ships now|No', '--recommended', 'Yes', '--refs', '12', '--campaign-dir', campaignDir],
        now,
      );
      expect(parkOut).toContain('Parked PD-1: Ship v2?');

      const resolveOut = runRecord(['resolve', '--id', 'PD-1', '--answer', 'Yes', '--campaign-dir', campaignDir], now);
      expect(resolveOut).toContain('Resolved PD-1 → Yes');
    });
  });

  test('CLI exits 1 on unknown or retired subcommand', () => {
    withCampaign((campaignDir) => {
      const retired = spawnSync('bun', ['run', script, 'sleep', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(retired.status).toBe(1);
      expect(retired.stderr).toContain('retired');

      const unknown = spawnSync('bun', ['run', script, 'bogus', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain('Unknown subcommand');
    });
  });

  test('CLI ask subcommand exits 0 and prints a valid routing mode', () => {
    withCampaign((campaignDir) => {
      const r = spawnSync('bun', ['run', script, 'ask', '--campaign-dir', campaignDir], { encoding: 'utf-8' });
      expect(r.status).toBe(0);
      expect(['ask', 'park', 'recommended']).toContain(r.stdout.trim());
    });
  });
});
