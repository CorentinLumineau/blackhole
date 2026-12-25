import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  checkpointInFlightWorkersNonEmpty,
  checkpointReadySetNonEmpty,
  detectStaleBarrier,
  hasWorkRemaining,
  isWorkerAgent,
  resolveCampaignAgent,
  workerArtifactsSatisfyGate,
} from './barrier.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const fixturesDir = path.join(root, 'fixtures/resume-signal');

const readJsonFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf-8'));

const readTextFixture = (name: string) =>
  fs.readFileSync(path.join(fixturesDir, name), 'utf-8');

describe('isWorkerAgent', () => {
  test('returns false for orchestrator and true for worker roles', () => {
    expect(isWorkerAgent('orchestrator')).toBe(false);
    expect(isWorkerAgent('router')).toBe(true);
    expect(isWorkerAgent('implementer')).toBe(true);
    expect(isWorkerAgent('hunter')).toBe(true);
    expect(isWorkerAgent('auditor')).toBe(true);
  });
});

describe('resolveCampaignAgent', () => {
  test('resolves exact and namespaced subagent_type values', () => {
    expect(resolveCampaignAgent({ subagent_type: 'orchestrator' })).toBe('orchestrator');
    expect(resolveCampaignAgent({ subagent_type: 'blackhole:auditor' })).toBe('auditor');
  });

  test('falls back to description and task text', () => {
    expect(resolveCampaignAgent({ description: 'blackhole:planner for #42' })).toBe('planner');
    expect(resolveCampaignAgent({ task: 'Run reviewer pass on PR #99' })).toBe('reviewer');
  });

  test('returns null for unknown agent', () => {
    expect(resolveCampaignAgent({ subagent_type: 'generalPurpose', description: 'misc' })).toBeNull();
  });
});

describe('checkpoint section predicates and hasWorkRemaining', () => {
  test('detects ready set and in-flight workers in checkpoint markdown', () => {
    expect(checkpointReadySetNonEmpty(readTextFixture('checkpoint-with-work.md'))).toBe(true);
    expect(checkpointReadySetNonEmpty('## Ready set\n\n- none\n')).toBe(false);
    expect(checkpointInFlightWorkersNonEmpty(readTextFixture('checkpoint-stale-barrier.md'))).toBe(
      true,
    );
    expect(checkpointInFlightWorkersNonEmpty('## In-flight workers\n\n- none\n')).toBe(false);
  });

  test('evaluates queue and checkpoint fallback', () => {
    expect(hasWorkRemaining(readJsonFixture('queue-work-remaining.json'))).toBe(true);
    expect(hasWorkRemaining(readJsonFixture('queue-user-blocked.json'))).toBe(false);
    expect(hasWorkRemaining({ issues: {} }, readTextFixture('checkpoint-with-work.md'))).toBe(true);
    expect(
      hasWorkRemaining({ issues: {} }, readTextFixture('checkpoint-stale-barrier.md')),
    ).toBe(true);
    expect(hasWorkRemaining({ issues: {} }, '')).toBe(false);
  });
});

describe('workerArtifactsSatisfyGate and detectStaleBarrier', () => {
  test('detects stale barrier for valid worker output with in-flight checkpoint', () => {
    const input = readJsonFixture('hook-worker-stop.json');
    const checkpoint = readTextFixture('checkpoint-stale-barrier.md');
    expect(detectStaleBarrier(input, 'router', checkpoint)).toBe(true);
    expect(detectStaleBarrier(input, 'orchestrator', checkpoint)).toBe(false);
    expect(detectStaleBarrier(input, 'router', '## In-flight workers\n\n- none\n')).toBe(false);
  });

  test('logs and returns false when worker summary cannot be parsed', () => {
    const spy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ok = workerArtifactsSatisfyGate(
        { subagent_type: 'router', summary: 'unparseable summary' },
        'router',
      );
      expect(ok).toBe(false);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toMatch(/worker artifact gate check failed/i);
    } finally {
      spy.mockRestore();
    }
  });
});
