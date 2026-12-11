import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './lib/test-fixtures.ts';
import {
  acknowledgeFreshSessionResume,
  buildComparisonRows,
  evaluateFreshSessionHandoff,
  emptyFreshSessionState,
  readFreshSessionEveryTurns,
  recordFreshSessionTurnEnd,
  renderComparisonMarkdown,
  FRESH_SESSION_STATE_FILE,
} from './lib/fresh-session-experiment.ts';

describe('readFreshSessionEveryTurns', () => {
  it('returns null when experiment block is absent', () => {
    expect(readFreshSessionEveryTurns({})).toBeNull();
  });

  it('accepts integers in [100, 150]', () => {
    expect(readFreshSessionEveryTurns({ experiment: { fresh_session_every_turns: 125 } })).toBe(125);
  });

  it('rejects out-of-range values', () => {
    expect(() => readFreshSessionEveryTurns({ experiment: { fresh_session_every_turns: 99 } })).toThrow();
    expect(() => readFreshSessionEveryTurns({ experiment: { fresh_session_every_turns: 151 } })).toThrow();
  });
});

describe('recordFreshSessionTurnEnd', () => {
  it('is inert without config', () => {
    withTempDir('bh-fresh-', (dir) => {
      const result = recordFreshSessionTurnEnd(dir, {}, 5);
      expect(result.verdict.active).toBe(false);
      expect(result.verdict.handoff).toBe(false);
      expect(fs.existsSync(path.join(dir, FRESH_SESSION_STATE_FILE))).toBe(false);
    });
  });

  it('requests handoff at the configured threshold', () => {
    withTempDir('bh-fresh-', (dir) => {
      const config = { experiment: { fresh_session_every_turns: 100 } };
      fs.writeFileSync(path.join(dir, 'queue.json'), `${JSON.stringify({ issues: { '1916': { status: 'merged' } } })}\n`);
      let last: ReturnType<typeof recordFreshSessionTurnEnd> | null = null;
      for (let t = 1; t <= 100; t++) {
        last = recordFreshSessionTurnEnd(dir, config, t);
      }
      expect(last?.verdict.handoff).toBe(true);
      expect(last?.segment?.session_turns).toBe(100);
      const state = JSON.parse(fs.readFileSync(path.join(dir, FRESH_SESSION_STATE_FILE), 'utf8'));
      expect(state.pending_handoff).toBe(true);
    });
  });

  it('clears pending handoff on session-resumed', () => {
    withTempDir('bh-fresh-', (dir) => {
      const config = { experiment: { fresh_session_every_turns: 100 } };
      for (let t = 1; t <= 100; t++) recordFreshSessionTurnEnd(dir, config, t);
      const resumed = acknowledgeFreshSessionResume(dir, 101);
      expect(resumed.pending_handoff).toBe(false);
      expect(resumed.session_turns).toBe(0);
      expect(resumed.session_epoch).toBe(2);
      const verdict = evaluateFreshSessionHandoff(config, resumed, 101);
      expect(verdict.handoff).toBe(false);
    });
  });
});

describe('comparison table', () => {
  it('renders baseline and experiment rows', () => {
    withTempDir('bh-fresh-', (dir) => {
      const md = renderComparisonMarkdown(buildComparisonRows(dir, null));
      expect(md).toContain('Baseline (long orchestrator session)');
      expect(md).toContain('Fresh session every 100–150 turns');
      expect(md).toContain('insufficient_data');
    });
  });

  it('uses recorded segments for median session turns', () => {
    withTempDir('bh-fresh-', (dir) => {
      const state = {
        ...emptyFreshSessionState(),
        segments: [
          {
            session_epoch: 1,
            orchestrator_turn_start: 1,
            orchestrator_turn_end: 120,
            session_turns: 120,
            merged_issues_at_end: 3,
            recorded_at: '2026-12-03T00:00:00.000Z',
          },
        ],
      };
      fs.writeFileSync(path.join(dir, FRESH_SESSION_STATE_FILE), `${JSON.stringify(state)}\n`);
      const rows = buildComparisonRows(dir, null);
      expect(rows[1].median_session_turns).toBe('120');
    });
  });
});