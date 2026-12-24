import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { validateStateWrite } from '../state-write-guard.ts';
import { buildPartialFlushNotes, partialFlushStatus } from './partial-ingest.ts';
import { planWave, type WaveInput } from '../pareto-order.ts';
import { waitReason } from '../campaign-status/blocked-classes.ts';
import { validateWorker } from './validate.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const fixturePath = path.join(root, 'fixtures/worker-json/implementer-partial.json');

describe('buildPartialFlushNotes', () => {
  test('formats the partial-flush notes string', () => {
    expect(buildPartialFlushNotes('implement', 'blackhole/issue-492', 'pushed', 'Parser done.', 'Open PR.')).toBe(
      'partial-flush:implement:branch=blackhole/issue-492:disposition=pushed:done=Parser done.:remaining=Open PR.',
    );
  });

  test('renders branch: null as branch=none', () => {
    expect(buildPartialFlushNotes('plan', null, 'clean', 'Read the code.', 'Finish the plan.')).toBe(
      'partial-flush:plan:branch=none:disposition=clean:done=Read the code.:remaining=Finish the plan.',
    );
  });

  test('strips newlines from both texts', () => {
    const withNewlines = 'Open PR.\nRun lint.\r\nWrite description.';
    const notes = buildPartialFlushNotes('implement', 'blackhole/issue-492', 'pushed', 'One.\nTwo.', withNewlines);
    expect(notes).toBe(
      'partial-flush:implement:branch=blackhole/issue-492:disposition=pushed:done=One. Two.:remaining=Open PR. Run lint. Write description.',
    );
    expect(notes).not.toContain('\n');
    expect(notes).not.toContain('\r');
  });
});

describe('partialFlushStatus: a stopped worker\'s issue is offered again', () => {
  const entry = (disposition: string) => ({
    title: 't', phase: 'implement', route: {}, pareto: { gain: 8, effort: 4, priority: 56 }, touch_paths: ['src/a.ts'], pr: null,
    status: partialFlushStatus(disposition),
    notes: buildPartialFlushNotes('implement', 'blackhole/issue-7', disposition, 'Parser done.', 'Open PR.'),
  });
  const plan = (disposition: string) => planWave({ campaigns: [{ repo: 'r', issues: { '7': entry(disposition) } }], parallelMax: 1 } as unknown as WaveInput);

  test.each(['pushed', 'clean'])('a %s flush is the next wave\'s implement unit', (disposition) => {
    expect(plan(disposition).units.map((u) => [u.issue, u.step])).toEqual([[7, 'implement']]);
  });

  test('uncommitted work is not: it waits for the owner, who is shown it', () => {
    expect(plan('dirty-uncommitted').units).toEqual([]);
    expect(entry('dirty-uncommitted').notes).toStartWith('awaiting-recovery-approval: partial-flush:implement:');
    expect(waitReason(entry('dirty-uncommitted'), {}).owner).toBe(true);
  });
});

describe('partial-result end-to-end: validation into queue mutation (issue #492)', () => {
  test('a valid implementer partial return validates, builds notes, and is a valid queue write', () => {
    const data = JSON.parse(fs.readFileSync(fixturePath, 'utf-8'));

    // Step 1: the return validates cleanly against the schema built in this issue.
    expect(validateWorker('implementer', data)).toEqual([]);

    // Step 2: build the `notes` string the orchestrator's ingest procedure records
    // (`orchestrator-runtime.md` § Partial-result ingest step 2).
    const notes = buildPartialFlushNotes(
      data.phase_reached,
      data.partial_result.branch,
      data.partial_result.worktree_disposition,
      data.partial_result.work_done,
      data.partial_result.work_remaining,
    );
    expect(notes).toBe(
      'partial-flush:implement:branch=blackhole/issue-492:disposition=pushed:' +
        'done=Implemented the endpoint and its unit tests; PR not yet opened.:remaining=Open PR, run lint, write PR description.',
    );

    // Step 3: apply the ingest procedure's step 1/2 by hand to a minimal in-memory
    // queue.json-shaped object — phase stays at phase_reached, status becomes ready again,
    // notes carries the built string.
    const liveQueue = { issues: { '492': { phase: 'plan', status: 'in-flight', notes: null } } };
    const mutatedQueue = {
      issues: {
        '492': {
          phase: data.phase_reached,
          status: partialFlushStatus(data.partial_result.worktree_disposition),
          notes,
        },
      },
    };
    expect(mutatedQueue.issues['492'].phase).toBe('implement');
    expect(mutatedQueue.issues['492'].status).toBe('ready');

    // Step 4: run the mutated queue through the write-guard's shape checks
    // (`blackhole-state.md` § Write protocol) — entity count unchanged, `issues` key present.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-ingest-test-'));
    try {
      const livePath = path.join(tmpDir, 'queue.json');
      const tmpPath = path.join(tmpDir, 'queue.json.tmp');
      fs.writeFileSync(livePath, JSON.stringify(liveQueue), 'utf-8');
      fs.writeFileSync(tmpPath, JSON.stringify(mutatedQueue), 'utf-8');

      const result = validateStateWrite({ tmpPath, livePath, entityKey: 'issues' });
      expect(result.ok).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('a malformed partial return (empty work_done) fails validation before any queue mutation is attempted', () => {
    const invalidPath = path.join(root, 'fixtures/worker-json/implementer-partial-missing-work-done.json');
    const data = JSON.parse(fs.readFileSync(invalidPath, 'utf-8'));

    const errors = validateWorker('implementer', data);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('work_done'))).toBe(true);
  });
});
