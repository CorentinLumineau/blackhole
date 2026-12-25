import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_DRIFT_EXIT_CODE,
  DEFAULT_STUCK_AFTER_MINUTES,
  DEFAULT_TARGET_BRANCH,
  GATE_TIMEOUT_EXIT_CODE,
  parseQueue,
} from './merge-train-schema.ts';

const NOW = '2026-12-03T12:00:00.000Z';
const baseQueue = (over: Record<string, unknown> = {}) => ({
  version: 1,
  repo: 'owner/repo',
  merge_command: ['bash', 'merge.sh', '{pr}', '{head}'],
  prs: [{ pr: 1 }],
  ...over,
});

describe('merge-train-schema parseQueue', () => {
  test('defaults optional header, exit code, and PR fields and preserves valid ISO timestamps', () => {
    const firstSeen = '2026-12-01T00:00:00.000Z';
    const mergedAt = '2026-12-02T00:00:00.000Z';
    const refreshedAt = '2026-12-03T11:59:00.000Z';
    const q = parseQueue(
      baseQueue({
        refreshed_at: refreshedAt,
        prs: [
          { pr: 1, first_seen_at: firstSeen, merged_at: mergedAt, last_class: 'ready', last_reason: 'gate passed', merging_head: 'a'.repeat(40) },
          { pr: 2, first_seen_at: 'not-a-date', merged_at: 'not-a-date' },
        ],
      }),
      NOW,
    );
    expect(q.stuck_after_minutes).toBe(DEFAULT_STUCK_AFTER_MINUTES);
    expect(q.drift_exit_code).toBe(DEFAULT_DRIFT_EXIT_CODE);
    expect(q.transient_exit_code).toBeNull();
    expect(q.target_branch).toBe(DEFAULT_TARGET_BRANCH);
    expect(q.refreshed_at).toBe(refreshedAt);
    expect(q.prs[0]).toMatchObject({ first_seen_at: firstSeen, merged_at: mergedAt, last_class: 'ready', last_reason: 'gate passed', merging_head: 'a'.repeat(40) });
    expect(q.prs[1]).toMatchObject({ first_seen_at: NOW, merged_at: null, unconfirmed_attempts: 0, expiring_block_since: null });
  });

  test('rejects invalid header fields and non-object inputs', () => {
    expect(() => parseQueue(null, NOW)).toThrow('version must be 1');
    expect(() => parseQueue(baseQueue({ stuck_after_minutes: 0 }), NOW)).toThrow('stuck_after_minutes');
    expect(() => parseQueue(baseQueue({ stuck_after_minutes: Number.NaN }), NOW)).toThrow('stuck_after_minutes');
    expect(() => parseQueue(baseQueue({ stuck_after_minutes: '20' }), NOW)).toThrow('stuck_after_minutes');
    expect(() => parseQueue(baseQueue({ merge_command: [123] }), NOW)).toThrow('merge_command');
    expect(() => parseQueue(baseQueue({ prs: 'not-an-array' }), NOW)).toThrow('prs must be an array');
  });

  test('validates drift_exit_code and transient_exit_code bounds and collisions', () => {
    expect(() => parseQueue(baseQueue({ drift_exit_code: 0 }), NOW)).toThrow('drift_exit_code');
    expect(() => parseQueue(baseQueue({ drift_exit_code: 256 }), NOW)).toThrow('drift_exit_code');
    expect(() => parseQueue(baseQueue({ drift_exit_code: 1.5 }), NOW)).toThrow('drift_exit_code');
    expect(() => parseQueue(baseQueue({ transient_exit_code: GATE_TIMEOUT_EXIT_CODE }), NOW)).toThrow('collide');
    expect(parseQueue(baseQueue({ drift_exit_code: 5, transient_exit_code: 6 }), NOW)).toMatchObject({ drift_exit_code: 5, transient_exit_code: 6 });
  });

  test('validates PR counters, timestamps, last_class, and stacked_into', () => {
    for (const key of ['gate_timeout_reruns', 'rebases', 'transient_reruns', 'unconfirmed_attempts']) {
      expect(() => parseQueue(baseQueue({ prs: [{ pr: 1, [key]: -1 }] }), NOW)).toThrow(`prs[0].${key}`);
      expect(() => parseQueue(baseQueue({ prs: [{ pr: 1, [key]: 1.5 }] }), NOW)).toThrow(`prs[0].${key}`);
    }
    for (const key of ['gate_absent_since', 'expiring_block_since']) {
      expect(() => parseQueue(baseQueue({ prs: [{ pr: 1, [key]: 'not-iso' }] }), NOW)).toThrow(`prs[0].${key}`);
      expect(parseQueue(baseQueue({ prs: [{ pr: 1, [key]: NOW }] }), NOW).prs[0][key as 'gate_absent_since']).toBe(NOW);
    }
    expect(() => parseQueue(baseQueue({ prs: [{ pr: 1, last_class: 'unknown' }] }), NOW)).toThrow('prs[0].last_class');
    expect(() => parseQueue(baseQueue({ prs: [{ pr: 1, stacked_into: '' }] }), NOW)).toThrow('prs[0].stacked_into');
  });
});
