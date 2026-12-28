import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import {
  classifyResumeReason,
  evaluateResumeHook,
  loadCheckpoint,
  loadQueue,
} from './evaluate.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const fixturesDir = path.join(root, 'fixtures/resume-signal');
const transcriptFixturesDir = path.join(root, 'fixtures/worker-json/transcripts');

const readJsonFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf-8'));

const readTextFixture = (name: string) =>
  fs.readFileSync(path.join(fixturesDir, name), 'utf-8');

describe('loadQueue and loadCheckpoint', () => {
  test('returns null for missing or corrupt queue.json and logs on corrupt', () => {
    withTempDir('resume-eval-queue-', (dir) => {
      expect(loadQueue(dir)).toBeNull();

      fs.writeFileSync(path.join(dir, 'queue.json'), '{not json');
      const spy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(loadQueue(dir)).toBeNull();
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toMatch(/queue\.json unreadable/i);
      } finally {
        spy.mockRestore();
      }
    });
  });

  test('loads checkpoint frontmatter turn id and defaults cleanly when missing', () => {
    withTempDir('resume-eval-checkpoint-', (dir) => {
      expect(loadCheckpoint(dir)).toEqual({ body: '', orchestratorTurnId: null });

      fs.writeFileSync(
        path.join(dir, 'campaign-checkpoint.md'),
        readTextFixture('checkpoint-with-work.md'),
      );
      const loaded = loadCheckpoint(dir);
      expect(loaded.orchestratorTurnId).toBe(12);
      expect(loaded.body).toContain('## Ready set');
    });
  });
});

describe('classifyResumeReason', () => {
  test('classifies orchestrator turn complete vs worker stale barrier vs none', () => {
    const workQueue = readJsonFixture('queue-work-remaining.json');
    const blockedQueue = readJsonFixture('queue-user-blocked.json');
    const staleCheckpoint = readTextFixture('checkpoint-stale-barrier.md');
    const workerInput = readJsonFixture('hook-worker-stop.json');

    expect(classifyResumeReason({}, 'orchestrator', workQueue, '')).toBe(
      'orchestrator_turn_complete',
    );
    expect(classifyResumeReason({}, 'orchestrator', blockedQueue, '')).toBeNull();
    expect(classifyResumeReason(workerInput, 'router', workQueue, staleCheckpoint)).toBe(
      'stale_barrier',
    );
    expect(classifyResumeReason(workerInput, 'router', workQueue, '')).toBeNull();
  });
});

describe('evaluateResumeHook', () => {
  test('returns file_and_doorbell for orchestrator with remaining work and file_only for worker stale barrier', () => {
    withTempDir('resume-eval-hook-', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'queue.json'),
        JSON.stringify(readJsonFixture('queue-work-remaining.json')),
      );
      fs.writeFileSync(
        path.join(dir, 'campaign-checkpoint.md'),
        readTextFixture('checkpoint-with-work.md'),
      );

      const now = new Date('2026-07-09T12:00:00.000Z');
      const orchResult = evaluateResumeHook(readJsonFixture('hook-orchestrator-stop.json'), dir, now);
      expect(orchResult.action).toBe('file_and_doorbell');
      expect(orchResult.resumeRequest?.reason).toBe('orchestrator_turn_complete');

      fs.writeFileSync(
        path.join(dir, 'campaign-checkpoint.md'),
        readTextFixture('checkpoint-stale-barrier.md'),
      );
      const workerResult = evaluateResumeHook(readJsonFixture('hook-worker-stop.json'), dir, now);
      expect(workerResult.action).toBe('file_only');
      expect(workerResult.resumeRequest?.reason).toBe('stale_barrier');
    });
  });

  test('returns none for aborted or error status', () => {
    withTempDir('resume-eval-abort-', (dir) => {
      expect(evaluateResumeHook({ subagent_type: 'orchestrator', status: 'error' }, dir)).toEqual({
        action: 'none',
      });
      expect(evaluateResumeHook({ subagent_type: 'orchestrator', status: 'aborted' }, dir)).toEqual(
        { action: 'none' },
      );
    });
  });

  test('emits stale_barrier for transcript-only worker stop and none when transcript lacks valid JSON', () => {
    withTempDir('resume-eval-transcript-', (dir) => {
      fs.writeFileSync(
        path.join(dir, 'queue.json'),
        JSON.stringify(readJsonFixture('queue-work-remaining.json')),
      );
      fs.writeFileSync(
        path.join(dir, 'campaign-checkpoint.md'),
        readTextFixture('checkpoint-stale-barrier.md'),
      );

      const now = new Date('2026-07-09T12:00:00.000Z');
      const noJsonPath = path.join(dir, 'no-json.jsonl');
      fs.writeFileSync(
        noJsonPath,
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'No handback JSON here.' }] },
        }),
      );
      const spy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        const invalidResult = evaluateResumeHook(
          {
            subagent_type: 'router',
            status: 'completed',
            summary: '',
            agent_transcript_path: noJsonPath,
          },
          dir,
          now,
        );
        expect(invalidResult).toEqual({ action: 'none' });
        expect(fs.existsSync(path.join(dir, 'resume-request.json'))).toBe(false);
      } finally {
        spy.mockRestore();
      }

      const validResult = evaluateResumeHook(
        {
          subagent_type: 'router',
          status: 'completed',
          summary: '',
          agent_transcript_path: path.join(transcriptFixturesDir, 'desktop-subagent-handback.jsonl'),
        },
        dir,
        now,
      );
      expect(validResult.action).toBe('file_only');
      expect(validResult.resumeRequest?.reason).toBe('stale_barrier');
      expect(validResult.resumeRequest?.stopping_agent).toBe('router');
      expect(fs.existsSync(path.join(dir, 'resume-request.json'))).toBe(true);
    });
  });
});
