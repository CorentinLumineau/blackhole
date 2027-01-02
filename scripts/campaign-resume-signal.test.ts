import { describe, expect, test, beforeEach, afterEach, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { STATUS_COMMAND } from './lib/campaign-status/cli.ts';
import { IS_WINDOWS, withTempDir } from './lib/test-fixtures.ts';
import {
  buildDedupeKey,
  checkpointInFlightWorkersNonEmpty,
  checkpointReadySetNonEmpty,
  detectStaleBarrier,
  DOORBELL_MESSAGE,
  evaluateResumeHook,
  hasWorkRemaining,
  mergeResumeRequest,
  readResumeRequest,
  resolveCampaignAgent,
  workerArtifactsSatisfyGate,
  writeResumeRequestAtomic,
  type ResumeRequest,
} from './campaign-resume-signal';

const root = path.resolve(import.meta.dirname, '..');
const fixturesDir = path.join(root, 'fixtures/resume-signal');

const readFixture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf-8'));

const readTextFixture = (name: string) =>
  fs.readFileSync(path.join(fixturesDir, name), 'utf-8');

describe('resolveCampaignAgent', () => {
  test('resolves orchestrator from subagent_type', () => {
    expect(resolveCampaignAgent({ subagent_type: 'orchestrator' })).toBe('orchestrator');
  });

  test('resolves worker from description fallback', () => {
    expect(resolveCampaignAgent({ description: 'blackhole implementer for #154' })).toBe(
      'implementer',
    );
  });

  test('returns null for non-campaign agents', () => {
    expect(resolveCampaignAgent({ subagent_type: 'generalPurpose' })).toBeNull();
  });

  test('resolves hunter from subagent_type', () => {
    expect(resolveCampaignAgent({ subagent_type: 'hunter' })).toBe('hunter');
    expect(resolveCampaignAgent({ subagent_type: 'blackhole:hunter' })).toBe('hunter');
  });

  test('resolves hunter from description fallback', () => {
    expect(resolveCampaignAgent({ description: 'blackhole hunter bug wave' })).toBe('hunter');
  });
});

describe('resume gates', () => {
  test('an owner-gated queue leaves no work', () => {
    expect(hasWorkRemaining(readFixture('queue-user-blocked.json'))).toBe(false);
  });

  test('#2956 one issue waiting on the owner leaves the other startable issue as work', () => {
    const gated = { status: 'blocked', notes: 'awaiting-user-clarification' };
    expect(hasWorkRemaining({ issues: { '1': gated, '2': { status: 'ready' } } })).toBe(true);
    expect(hasWorkRemaining({ issues: { '1': gated, '2': { status: 'in-flight', notes: 'awaiting-plan-approval' } } })).toBe(false);
    expect(hasWorkRemaining({ issues: { '2': { status: 'ready', notes: 'awaiting-owner-on-return' } } })).toBe(false);
  });

  test('work remains from ready issues', () => {
    const queue = readFixture('queue-work-remaining.json');
    expect(hasWorkRemaining(queue)).toBe(true);
  });

  test('work remains from checkpoint ready set', () => {
    const checkpoint = readTextFixture('checkpoint-with-work.md');
    expect(checkpointReadySetNonEmpty(checkpoint)).toBe(true);
    expect(hasWorkRemaining({ issues: {} }, checkpoint)).toBe(true);
  });

  test('detects non-empty in-flight workers section', () => {
    const checkpoint = readTextFixture('checkpoint-stale-barrier.md');
    expect(checkpointInFlightWorkersNonEmpty(checkpoint)).toBe(true);
  });
});

describe('detectStaleBarrier', () => {
  const workerStopInput = (payload: Record<string, unknown>, subagentType = 'blackhole:planner') => ({
    subagent_type: subagentType,
    status: 'completed',
    summary: '```json\n' + JSON.stringify(payload) + '\n```',
  });

  test('true when checkpoint lists workers and router JSON validates', () => {
    const input = readFixture('hook-worker-stop.json');
    const checkpoint = readTextFixture('checkpoint-stale-barrier.md');
    expect(detectStaleBarrier(input, 'router', checkpoint)).toBe(true);
  });

  test.each<[string, Record<string, unknown>]>([
    ['plan critic empty findings', { findings: [] }],
    ['plan critic not_read', { findings: [], not_read: 'issue body unavailable' }],
    ['design critic per_option_scores', { findings: [], per_option_scores: { A: { fit: 4 } } }],
  ])('workerArtifactsSatisfyGate accepts valid planner %s return', (_, payload) => {
    expect(workerArtifactsSatisfyGate(workerStopInput(payload), 'planner')).toBe(true);
  });

  test('true for a blackhole:planner critic stop against a stale-barrier checkpoint', () => {
    const checkpoint = readTextFixture('checkpoint-stale-barrier.md');
    const input = workerStopInput({ findings: [] }, 'blackhole:planner');
    expect(detectStaleBarrier(input, 'planner', checkpoint)).toBe(true);
  });

  test.each<[string, Record<string, unknown>, 'planner' | 'implementer']>([
    ['malformed plan critic finding', { findings: [{ lens: 'style' }] }, 'planner'],
    ['malformed not_read with blank reason', { findings: [], not_read: '   ' }, 'planner'],
    ['critic payload under non-planner role', { findings: [] }, 'implementer'],
  ])('workerArtifactsSatisfyGate rejects %s', (_, payload, role) => {
    const subagentType = role === 'planner' ? 'blackhole:planner' : 'blackhole:implementer';
    expect(workerArtifactsSatisfyGate(workerStopInput(payload, subagentType), role)).toBe(false);
  });
});

describe('mergeResumeRequest', () => {
  test('dedupes within coalesce window for same dedupe_key', () => {
    const now = new Date('2026-07-09T12:00:00.000Z');
    const existing: ResumeRequest = {
      version: 1,
      requested_at: '2026-07-09T11:59:55.000Z',
      reason: 'orchestrator_turn_complete',
      target: 'coordinator',
      dedupe_key: 'turn-12',
      coalesce_until: '2026-07-09T12:00:05.000Z',
      stopping_agent: 'orchestrator',
      queue_refreshed_at: '2026-07-09T11:59:00.000Z',
      orchestrator_turn_id: 12,
    };
    const next: ResumeRequest = {
      ...existing,
      requested_at: '2026-07-09T12:00:00.000Z',
      coalesce_until: '2026-07-09T12:00:05.000Z',
    };
    const merged = mergeResumeRequest(existing, next, now);
    expect(merged.requested_at).toBe('2026-07-09T12:00:00.000Z');
    expect(merged.dedupe_key).toBe('turn-12');
  });
});

describe('buildDedupeKey', () => {
  test('uses turn id for orchestrator complete', () => {
    expect(buildDedupeKey('orchestrator_turn_complete', 12, { issues: {} })).toBe('turn-12');
  });

  test('uses stale-wave hash for stale barrier', () => {
    const key = buildDedupeKey('stale_barrier', 12, { issues: { '301': {}, '275': {} } });
    expect(key).toMatch(/^stale-wave-12-[0-9a-f]{8}$/);
  });
});

describe('evaluateResumeHook integration', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-signal-'));
    fs.writeFileSync(
      path.join(tmpDir, 'queue.json'),
      JSON.stringify(readFixture('queue-work-remaining.json'), null, 2),
    );
    fs.writeFileSync(path.join(tmpDir, 'campaign-checkpoint.md'), readTextFixture('checkpoint-with-work.md'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('orchestrator stop writes file and requests doorbell', () => {
    const input = readFixture('hook-orchestrator-stop.json');
    const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));
    expect(result.action).toBe('file_and_doorbell');
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(true);
    const record = JSON.parse(fs.readFileSync(path.join(tmpDir, 'resume-request.json'), 'utf-8'));
    expect(record.target).toBe('coordinator');
    expect(record.reason).toBe('orchestrator_turn_complete');
    expect(record.dedupe_key).toBe('turn-12');
  });

  test('user-blocked queue produces no resume', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'queue.json'),
      JSON.stringify(readFixture('queue-user-blocked.json'), null, 2),
    );
    fs.rmSync(path.join(tmpDir, 'campaign-checkpoint.md'), { force: true });
    const input = readFixture('hook-orchestrator-stop.json');
    const result = evaluateResumeHook(input, tmpDir);
    expect(result.action).toBe('none');
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(false);
  });

  test('orchestrator stop with empty queue and empty checkpoint produces no resume', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'queue.json'),
      JSON.stringify(
        { refreshed_at: '2026-07-09T11:59:00.000Z', issues: {} },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'campaign-checkpoint.md'),
      `---
refreshed_at: 2026-07-09T11:59:00.000Z
orchestrator_turn_id: 12
---

# Campaign Checkpoint

## In-flight workers

## Ready set

`,
    );
    const input = readFixture('hook-orchestrator-stop.json');
    const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));
    expect(result.action).toBe('none');
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(false);
    expect(result.resumeRequest).toBeUndefined();
  });

  test('worker stale barrier writes file only', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'campaign-checkpoint.md'),
      readTextFixture('checkpoint-stale-barrier.md'),
    );
    const input = readFixture('hook-worker-stop.json');
    const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));
    expect(result.action).toBe('file_only');
    const record = JSON.parse(fs.readFileSync(path.join(tmpDir, 'resume-request.json'), 'utf-8'));
    expect(record.reason).toBe('stale_barrier');
    expect(record.stopping_agent).toBe('router');
  });

  test('hunter stale barrier writes file only', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'campaign-checkpoint.md'),
      readTextFixture('checkpoint-stale-barrier.md'),
    );
    const input = readFixture('hook-hunter-stop.json');
    const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));
    expect(result.action).toBe('file_only');
    const record = JSON.parse(fs.readFileSync(path.join(tmpDir, 'resume-request.json'), 'utf-8'));
    expect(record.reason).toBe('stale_barrier');
    expect(record.stopping_agent).toBe('hunter');
  });

  test('hunter stop with ready work but no in-flight workers produces no resume', () => {
    const input = readFixture('hook-hunter-stop.json');
    const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));
    expect(result.action).toBe('none');
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(false);
  });

  test('worker stop with ready work but no in-flight workers produces no resume', () => {
    const input = readFixture('hook-worker-stop.json');
    const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));
    expect(result.action).toBe('none');
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(false);
  });

  test('error status pass-through', () => {
    const input = { ...readFixture('hook-orchestrator-stop.json'), status: 'error' };
    const result = evaluateResumeHook(input, tmpDir);
    expect(result.action).toBe('none');
  });

  test('atomic write leaves no tmp file', () => {
    const record: ResumeRequest = {
      version: 1,
      requested_at: '2026-07-09T12:00:00.000Z',
      reason: 'orchestrator_turn_complete',
      target: 'coordinator',
      dedupe_key: 'turn-1',
      coalesce_until: '2026-07-09T12:00:05.000Z',
      stopping_agent: 'orchestrator',
      queue_refreshed_at: '2026-07-09T11:59:00.000Z',
      orchestrator_turn_id: 1,
    };
    writeResumeRequestAtomic(tmpDir, record);
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json.tmp'))).toBe(false);
  });

  // Issue #864: a corrupt queue.json used to drop the resume doorbell with no log — the
  // campaign's own documented failure scenario. `action: 'none'` is the right outcome here
  // (there is nothing readable to resume against), but it must be visible, not silent.
  test('corrupt queue.json logs before falling back to action: none', () => {
    fs.writeFileSync(path.join(tmpDir, 'queue.json'), '{ not valid json');
    const consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const input = readFixture('hook-orchestrator-stop.json');
      const result = evaluateResumeHook(input, tmpDir, new Date('2026-07-09T12:00:00.000Z'));

      expect(result.action).toBe('none');
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy.mock.calls[0][0]).toMatch(/queue\.json unreadable/i);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

// Issue #864: these two catches used to swallow silently — a real gate failure (a malformed
// worker summary, a corrupt resume-request.json) read exactly like the routine case ("no
// artifacts yet", "no existing request") with no trail to tell them apart from the outside.
describe('logged-swallow sites (#864)', () => {
  test('workerArtifactsSatisfyGate logs before returning false on unparseable worker summary', () => {
    const consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const input = { ...readFixture('hook-worker-stop.json'), summary: 'no worker JSON in here at all' };
      const satisfied = workerArtifactsSatisfyGate(input, 'router');

      expect(satisfied).toBe(false);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy.mock.calls[0][0]).toMatch(/worker artifact gate check failed/i);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  test('readResumeRequest logs before returning null on a corrupt resume-request.json', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-signal-corrupt-'));
    const filePath = path.join(tmpDir, 'resume-request.json');
    fs.writeFileSync(filePath, '{ not valid json');
    const consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = readResumeRequest(filePath);

      expect(result).toBeNull();
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy.mock.calls[0][0]).toMatch(/resume-request\.json unreadable/i);
    } finally {
      consoleErrorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('DOORBELL_MESSAGE', () => {
  test('mentions resume-request.json and coordinator flow', () => {
    expect(DOORBELL_MESSAGE).toContain('resume-request.json');
    expect(DOORBELL_MESSAGE).not.toContain('bun run status');
    expect(DOORBELL_MESSAGE).toContain(`${STATUS_COMMAND} (full dashboard)`);
  });
});

describe('runHook CLI fail-open', () => {
  const scriptPath = path.join(root, 'scripts/campaign-resume-signal.ts');

  async function runHookCli(stdin: string, campaignDir: string) {
    const proc = Bun.spawn({
      cmd: ['bun', 'run', scriptPath, '--hook', '--campaign-dir', campaignDir],
      stdin: new Blob([stdin]),
      stdout: 'pipe',
      stderr: 'pipe',
      cwd: root,
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
  }

  function assertFailOpen(
    result: { exitCode: number; stdout: string; stderr: string },
    campaignDir: string,
  ) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('');
    expect(result.stdout).not.toContain('followup_message');
    expect(fs.existsSync(path.join(campaignDir, 'resume-request.json'))).toBe(false);
  }

  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-hook-cli-'));
  });

  afterEach(() => {
    fs.chmodSync(tmpDir, 0o700);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('an orchestrator stop with work left prints the doorbell the harness reads', async () => {
    fs.writeFileSync(path.join(tmpDir, 'queue.json'), JSON.stringify(readFixture('queue-work-remaining.json'), null, 2));
    fs.writeFileSync(path.join(tmpDir, 'campaign-checkpoint.md'), readTextFixture('checkpoint-with-work.md'));
    const result = await runHookCli(JSON.stringify(readFixture('hook-orchestrator-stop.json')), tmpDir);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ followup_message: DOORBELL_MESSAGE });
    expect(fs.existsSync(path.join(tmpDir, 'resume-request.json'))).toBe(true);
  });

  test('malformed stdin JSON exits 0 without doorbell or resume-request.json', async () => {
    const result = await runHookCli('{not json', tmpDir);
    assertFailOpen(result, tmpDir);
    expect(result.stderr).toContain('stdin JSON parse failed');
  });

  test('empty stdin exits 0 without doorbell or resume-request.json', async () => {
    const result = await runHookCli('', tmpDir);
    assertFailOpen(result, tmpDir);
  });

  test('top-level catch exits 0 without doorbell or resume-request.json', async () => {
    fs.writeFileSync(
      path.join(tmpDir, 'queue.json'),
      JSON.stringify(readFixture('queue-work-remaining.json'), null, 2),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'campaign-checkpoint.md'),
      readTextFixture('checkpoint-with-work.md'),
    );
    // Pre-create writeResumeRequestAtomic's `.tmp` sibling as a directory so its
    // fs.writeFileSync(tmp, ...) hits EISDIR — a file-type mismatch the kernel enforces
    // unconditionally, unlike the chmod(0o555) permission check below, which uid 0
    // bypasses entirely (issue #866). `resume-request.json` itself is left untouched, so
    // assertFailOpen's existsSync check still holds.
    fs.mkdirSync(path.join(tmpDir, 'resume-request.json.tmp'));

    const hookInput = JSON.stringify(readFixture('hook-orchestrator-stop.json'));
    const result = await runHookCli(hookInput, tmpDir);
    assertFailOpen(result, tmpDir);
    expect(result.stderr).toContain('resume hook error:');
  });

  // Non-root-only companion to the uid-independent test above: chmod(0o555) is a no-op
  // for uid 0, so this variant would silently take the wrong branch under a root runner
  // (issue #866) — kept for its own coverage of the permission-denied path specifically.
  test.skipIf(IS_WINDOWS || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'top-level catch exits 0 without doorbell or resume-request.json (permission-denied, non-root)',
    async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'queue.json'),
        JSON.stringify(readFixture('queue-work-remaining.json'), null, 2),
      );
      fs.writeFileSync(
        path.join(tmpDir, 'campaign-checkpoint.md'),
        readTextFixture('checkpoint-with-work.md'),
      );
      fs.chmodSync(tmpDir, 0o555);

      const hookInput = JSON.stringify(readFixture('hook-orchestrator-stop.json'));
      const result = await runHookCli(hookInput, tmpDir);
      assertFailOpen(result, tmpDir);
      expect(result.stderr).toContain('resume hook error:');
    },
  );
});

describe('checkpoint sections', () => {
  test('a heading named inside a sentence starts no section', () => {
    const body = '## Notes\n\n- The `## Ready set` list is rewritten each turn.\n\n## Ready set\n\n- #12\n';
    expect(checkpointReadySetNonEmpty(body)).toBe(true);
    expect(checkpointReadySetNonEmpty(body.replace('- #12', 'none'))).toBe(false);
  });

  test.each(['none', '- none', '- none (#206 merged)', '- none (barrier cleared turn 12)', ''])('%p under Ready set leaves no work', (line) => {
    expect(hasWorkRemaining({ issues: {} }, `## Ready set\n\n${line}\n\n## Notes\n\n- see #12\n`)).toBe(false);
  });

  test.each(['none', '- none', '- (none)', '- nothing.', '- none (barrier cleared turn 12)', 'No worker is running.', ''])('%p under In-flight workers is no worker', (line) => {
    expect(checkpointInFlightWorkersNonEmpty(`## In-flight workers\n\n${line}\n\n## Ready set\n`)).toBe(false);
  });

  test.each(['- implementer on #12', '* implementer on #12', '- none (barrier cleared)\n- reviewer on #3'])('%p under In-flight workers is a worker', (lines) => {
    expect(checkpointInFlightWorkersNonEmpty(`## In-flight workers\n\n${lines}\n`)).toBe(true);
  });

  test('a mid-line mention with no real section is empty, not the text after it', () => {
    const body = '## Notes\n\nSee `## In-flight workers` below.\n- not a worker line\n';
    expect(checkpointInFlightWorkersNonEmpty(body)).toBe(false);
  });
});

describe('resume hook no-op inputs', () => {
  test('ignores a non-campaign agent and a campaign without a queue', () => {
    withTempDir('resume-noop-', (dir) => {
      expect(evaluateResumeHook({ subagent_type: 'generalPurpose' }, dir)).toEqual({ action: 'none' });
      expect(evaluateResumeHook({ subagent_type: 'orchestrator' }, dir)).toEqual({ action: 'none' });
      expect(fs.readdirSync(dir)).toEqual([]);
    });
  });

  test('reads back a version-1 request and rejects another version', () => {
    withTempDir('resume-read-', (dir) => {
      const file = path.join(dir, 'resume-request.json');
      fs.writeFileSync(file, JSON.stringify({ version: 1, dedupe_key: 'turn-3' }));
      expect(readResumeRequest(file)).toMatchObject({ dedupe_key: 'turn-3' });
      fs.writeFileSync(file, JSON.stringify({ version: 2 }));
      expect(readResumeRequest(file)).toBeNull();
    });
  });
});
