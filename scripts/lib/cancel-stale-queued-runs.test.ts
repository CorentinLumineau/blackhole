import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MIN_AGE_MS,
  classifyQueuedRun,
  parseCreatedAtMs,
  shouldDeleteAfterCancelConflict,
  shouldFetchJobsForRun,
} from './cancel-stale-queued-runs.ts';

const now = Date.parse('2026-12-04T00:00:00Z');
const old = parseCreatedAtMs('2026-12-02T00:00:00Z')!;
const young = parseCreatedAtMs('2026-12-03T12:00:00Z')!;

describe('parseCreatedAtMs', () => {
  test('parses ISO timestamps', () => {
    expect(parseCreatedAtMs('2026-08-07T10:00:00Z')).toBe(Date.parse('2026-08-07T10:00:00Z'));
    expect(parseCreatedAtMs('not-a-date')).toBeNull();
  });
});

describe('shouldFetchJobsForRun', () => {
  test('only inspects queued runs past the age floor', () => {
    expect(shouldFetchJobsForRun({ status: 'queued', createdAtMs: old }, now, DEFAULT_MIN_AGE_MS)).toBe(true);
    expect(shouldFetchJobsForRun({ status: 'queued', createdAtMs: young }, now, DEFAULT_MIN_AGE_MS)).toBe(false);
    expect(shouldFetchJobsForRun({ status: 'in_progress', createdAtMs: old }, now, DEFAULT_MIN_AGE_MS)).toBe(false);
    expect(shouldFetchJobsForRun({ status: 'queued', createdAtMs: null }, now, DEFAULT_MIN_AGE_MS)).toBe(false);
  });
});

describe('classifyQueuedRun', () => {
  test('stuck: queued, zero jobs, older than threshold', () => {
    expect(
      classifyQueuedRun({ status: 'queued', createdAtMs: old, jobCount: 0, nowMs: now, minAgeMs: DEFAULT_MIN_AGE_MS }),
    ).toBe('stuck');
  });

  test('live: queued but still has jobs', () => {
    expect(
      classifyQueuedRun({ status: 'queued', createdAtMs: old, jobCount: 3, nowMs: now, minAgeMs: DEFAULT_MIN_AGE_MS }),
    ).toBe('live');
  });

  test('live: queued but younger than threshold', () => {
    expect(
      classifyQueuedRun({ status: 'queued', createdAtMs: young, jobCount: 0, nowMs: now, minAgeMs: DEFAULT_MIN_AGE_MS }),
    ).toBe('live');
  });

  test('not_queued: other statuses are ignored', () => {
    expect(
      classifyQueuedRun({ status: 'completed', createdAtMs: old, jobCount: 0, nowMs: now, minAgeMs: DEFAULT_MIN_AGE_MS }),
    ).toBe('not_queued');
  });

  test('live when created_at is unparseable (conservative)', () => {
    expect(
      classifyQueuedRun({ status: 'queued', createdAtMs: null, jobCount: 0, nowMs: now, minAgeMs: DEFAULT_MIN_AGE_MS }),
    ).toBe('live');
  });
});

describe('shouldDeleteAfterCancelConflict', () => {
  test('detects HTTP 409 from gh api stderr', () => {
    expect(shouldDeleteAfterCancelConflict('gh: Conflict (HTTP 409)')).toBe(true);
    expect(shouldDeleteAfterCancelConflict('HTTP 500')).toBe(false);
  });
});