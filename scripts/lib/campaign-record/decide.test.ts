import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { DECIDE_BASELINE_FILE } from '../campaign-status/decide-round.ts';
import { type OwnerGateReader } from '../campaign-status/owner-gate.ts';
import { parseFlags } from './flags.ts';
import { type Publisher } from './publish.ts';
import { handleDecide, handleRearm } from './decide.ts';

const noopPublish: Publisher = () => ({ status: 'none', target: null });
const emptyGate: OwnerGateReader = () => ({ status: 'ok', prs: [] });

const NOW = new Date('2026-06-01T12:00:00Z');
const NOW_S = NOW.getTime() / 1000;

function withCampaign(fn: (campaignDir: string) => void): void {
  const dir = makeTempDir('cr-decide');
  const campaignDir = path.join(dir, '.blackhole');
  try {
    fs.mkdirSync(campaignDir, { recursive: true });
    const cache = path.join(campaignDir, 'rate-limits.json');
    fs.writeFileSync(cache, JSON.stringify({
      rate_limits: {
        five_hour: { used_percentage: 20, resets_at: NOW_S + 7200 },
        seven_day: { used_percentage: 35, resets_at: NOW_S + 86400 },
      },
    }));
    fs.utimesSync(cache, NOW, NOW);
    fs.writeFileSync(
      path.join(campaignDir, 'config.json'),
      JSON.stringify({ repo: 'acme/widgets', forge: 'github', resource_policy: { pace: { cache_path: cache } } }),
    );
    fs.writeFileSync(path.join(campaignDir, 'run-context.json'), JSON.stringify({ host: 'claude-code', route: { schedule: 'turn' } }));
    fn(campaignDir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('campaign-record/decide', () => {
  test('handleDecide prints report JSON and writes decide-baseline.json', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const out = handleDecide(parseFlags(['--campaign-dir', campaignDir]), now, emptyGate, noopPublish);
      const parsed = JSON.parse(out) as { report: string; total: number; cards: unknown[] };
      expect(typeof parsed.report).toBe('string');
      expect(parsed.total).toBe(0);
      expect(Array.isArray(parsed.cards)).toBe(true);
      expect(fs.existsSync(path.join(campaignDir, DECIDE_BASELINE_FILE))).toBe(true);
    });
  });

  test('handleDecide warns when decide-baseline.json is malformed and rewrites it', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      fs.writeFileSync(path.join(campaignDir, DECIDE_BASELINE_FILE), '{ broken');
      const out = handleDecide(parseFlags(['--campaign-dir', campaignDir]), now, emptyGate, noopPublish);
      const parsed = JSON.parse(out) as { warning?: string };
      expect(parsed.warning).toContain(DECIDE_BASELINE_FILE);
    });
  });

  test('handleRearm returns turn or routine schedule and wake_ups array', () => {
    withCampaign((campaignDir) => {
      const now = new Date('2026-06-01T12:00:00Z');
      const turn = JSON.parse(handleRearm(parseFlags(['--campaign-dir', campaignDir]), now)) as { schedule: string; wake_ups: unknown[] };
      expect(turn.schedule).toBe('turn');
      expect(Array.isArray(turn.wake_ups)).toBe(true);

      fs.writeFileSync(path.join(campaignDir, 'run-context.json'), JSON.stringify({ host: 'claude-code', route: { schedule: 'routine' } }));
      const routine = JSON.parse(handleRearm(parseFlags(['--campaign-dir', campaignDir]), now)) as { schedule: string };
      expect(routine.schedule).toBe('routine');
    });
  });
});
