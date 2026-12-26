import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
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
const transcriptFixturesDir = path.join(root, 'fixtures/worker-json/transcripts');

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

  test('satisfies gate from agent_transcript_path when summary is empty', () => {
    const checkpoint = readTextFixture('checkpoint-stale-barrier.md');
    const handbackTranscript = path.join(transcriptFixturesDir, 'desktop-subagent-handback.jsonl');
    const textTranscript = path.join(transcriptFixturesDir, 'cli-subagent-text-return.jsonl');

    const handbackInput = {
      subagent_type: 'router',
      status: 'completed',
      summary: '',
      agent_transcript_path: handbackTranscript,
    };
    const textInput = {
      subagent_type: 'router',
      status: 'completed',
      summary: '',
      agent_transcript_path: textTranscript,
    };

    expect(workerArtifactsSatisfyGate(handbackInput, 'router')).toBe(true);
    expect(detectStaleBarrier(handbackInput, 'router', checkpoint)).toBe(true);
    expect(workerArtifactsSatisfyGate(textInput, 'router')).toBe(true);
    expect(detectStaleBarrier(textInput, 'router', checkpoint)).toBe(true);
  });

  test('returns false for transcript-only stops with invalid or missing worker JSON', () => {
    withTempDir('resume-barrier-transcript-', (dir) => {
      const invalidSchemaPath = path.join(dir, 'invalid-schema.jsonl');
      fs.writeFileSync(
        invalidSchemaPath,
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: '```json\n{"status":"routed"}\n```' }] },
        }),
      );
      expect(
        workerArtifactsSatisfyGate(
          { subagent_type: 'router', summary: '', agent_transcript_path: invalidSchemaPath },
          'router',
        ),
      ).toBe(false);

      const noJsonPath = path.join(dir, 'no-json.jsonl');
      fs.writeFileSync(
        noJsonPath,
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Finished without structured output.' }] },
        }),
      );
      const spy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(
          workerArtifactsSatisfyGate(
            { subagent_type: 'router', summary: '', agent_transcript_path: noJsonPath },
            'router',
          ),
        ).toBe(false);
        expect(
          workerArtifactsSatisfyGate(
            {
              subagent_type: 'router',
              summary: '',
              agent_transcript_path: path.join(dir, 'missing.jsonl'),
            },
            'router',
          ),
        ).toBe(false);
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
