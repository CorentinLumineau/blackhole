import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  buildDedupeKey,
  buildResumeRequest,
  mergeResumeRequest,
  readResumeRequest,
  writeResumeRequestAtomic,
  type ResumeRequest,
} from './request-store.ts';

describe('buildDedupeKey', () => {
  test('uses turn id for orchestrator_turn_complete', () => {
    expect(buildDedupeKey('orchestrator_turn_complete', 7, { issues: {} })).toBe('turn-7');
    expect(buildDedupeKey('orchestrator_turn_complete', null, { issues: {} })).toBe('turn-0');
  });

  test('produces deterministic hash for stale_barrier regardless of issue key order', () => {
    const a = buildDedupeKey('stale_barrier', 4, { issues: { '301': {}, '275': {} } });
    const b = buildDedupeKey('stale_barrier', 4, { issues: { '275': {}, '301': {} } });
    expect(a).toBe(b);
    expect(a).toMatch(/^stale-wave-4-[0-9a-f]{8}$/);
  });
});

describe('buildResumeRequest and mergeResumeRequest', () => {
  test('builds version-1 request with 5s coalesce window', () => {
    const now = new Date('2026-07-09T12:00:00.000Z');
    const req = buildResumeRequest({
      reason: 'orchestrator_turn_complete',
      stoppingAgent: 'orchestrator',
      queue: { refreshed_at: '2026-07-09T11:59:00.000Z', issues: {} },
      orchestratorTurnId: 9,
      now,
    });
    expect(req).toEqual({
      version: 1,
      requested_at: '2026-07-09T12:00:00.000Z',
      reason: 'orchestrator_turn_complete',
      target: 'coordinator',
      dedupe_key: 'turn-9',
      coalesce_until: '2026-07-09T12:00:05.000Z',
      stopping_agent: 'orchestrator',
      queue_refreshed_at: '2026-07-09T11:59:00.000Z',
      orchestrator_turn_id: 9,
    });
  });

  test('coalesces matching dedupe_key inside window and replaces outside window', () => {
    const existing: ResumeRequest = {
      version: 1,
      requested_at: '2026-07-09T12:00:00.000Z',
      reason: 'stale_barrier',
      target: 'coordinator',
      dedupe_key: 'stale-wave-9-abcd1234',
      coalesce_until: '2026-07-09T12:00:05.000Z',
      stopping_agent: 'router',
      queue_refreshed_at: '2026-07-09T11:59:00.000Z',
      orchestrator_turn_id: 9,
    };
    const next: ResumeRequest = {
      ...existing,
      requested_at: '2026-07-09T12:00:03.000Z',
      coalesce_until: '2026-07-09T12:00:08.000Z',
      stopping_agent: 'planner',
    };

    const coalesced = mergeResumeRequest(existing, next, new Date('2026-07-09T12:00:03.000Z'));
    expect(coalesced.stopping_agent).toBe('planner');
    expect(coalesced.coalesce_until).toBe('2026-07-09T12:00:08.000Z');

    const replaced = mergeResumeRequest(existing, next, new Date('2026-07-09T12:00:06.000Z'));
    expect(replaced).toBe(next);
  });
});

describe('readResumeRequest and writeResumeRequestAtomic', () => {
  test('round-trips version-1 record atomically and returns null for missing or wrong version', () => {
    withTempDir('resume-store-', (dir) => {
      const filePath = path.join(dir, 'resume-request.json');
      expect(readResumeRequest(filePath)).toBeNull();

      const record = buildResumeRequest({
        reason: 'orchestrator_turn_complete',
        stoppingAgent: 'orchestrator',
        queue: { issues: {} },
        orchestratorTurnId: 3,
        now: new Date('2026-07-09T12:00:00.000Z'),
      });
      writeResumeRequestAtomic(dir, record);
      expect(fs.existsSync(path.join(dir, 'resume-request.json.tmp'))).toBe(false);
      expect(readResumeRequest(filePath)).toEqual(record);

      fs.writeFileSync(filePath, JSON.stringify({ version: 2 }));
      expect(readResumeRequest(filePath)).toBeNull();
    });
  });

  test('logs and returns null when resume-request.json is corrupt', () => {
    withTempDir('resume-store-corrupt-', (dir) => {
      const filePath = path.join(dir, 'resume-request.json');
      fs.writeFileSync(filePath, '{bad json');
      const spy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(readResumeRequest(filePath)).toBeNull();
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toMatch(/resume-request\.json unreadable/i);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
