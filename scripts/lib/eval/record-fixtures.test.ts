import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { type ClaudeRunner } from './claude-runner.ts';
import { VCODES_PATH, writeInventory } from './enforcement-inventory.ts';
import { DEFAULT_EVALS_REL, lockPath, readLock } from './fixture-lock.ts';
import {
  recordFixtures,
  recordReviewerFixture,
  recordWorkerFixture,
  updateFixtureLock,
  type FixtureRecordContext,
} from './record-fixtures.ts';
import { DEFAULT_PLUGIN_REL } from './record-preflight.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function makeFixtureRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-rec-fixtures-'));
  writeFile(
    dir,
    VCODES_PATH,
    [
      '| Code | Rule | Severity | Enforcement site |',
      '|---|---|---|---|',
      '| V-BRANCH-01 | Never commit directly to main | BLOCK | `src/agents/implementer.md` |',
      '',
    ].join('\n'),
  );
  writeFile(dir, 'src/agents/implementer.md', '# Implementer\nEnforce `V-BRANCH-01`.\n');
  writeFile(dir, 'src/agents/reviewer.md', '# Reviewer\n\n### Branching\nEnforce `V-BRANCH-01`.\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/workers/w1/fixture.json`,
    JSON.stringify(
      {
        schema: 1,
        id: 'w1',
        tier: 1,
        description: 'Worker fixture',
        agent: 'implementer',
        model: 'sonnet',
        turns: 4,
        prompt: 'Run `bun test`.',
        seeds: [],
        rows: ['V-BRANCH-01'],
        keep: ['report', 'usage'],
        assertions: { 'V-BRANCH-01': [{ name: 'runSucceeded' }] },
      },
      null,
      2,
    ),
  );
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/r1/meta.json`,
    JSON.stringify({ id: 'r1', kind: 'incident', expected_vcodes: ['V-BRANCH-01'] }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/r1/diff.patch`, '+const x = 1;\n');
  writeInventory(dir);
  return dir;
}

const okRunner: ClaudeRunner = () => ({
  status: 0,
  stdout: `${JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' })}\n`,
  stderr: '',
  claudeVersion: '9.9.9-test',
});

describe('record-fixtures', () => {
  it('records worker and reviewer fixtures individually and updates the lock incrementally', async () => {
    const dir = makeFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const ctx: FixtureRecordContext = {
        repoRoot: dir,
        pluginDir: path.join(dir, DEFAULT_PLUGIN_REL),
        runner: okRunner,
        env: process.env,
      };
      const workerFx = { id: 'w1', kind: 'worker' as const, dir: path.join(evalsRoot, 'workers', 'w1') };
      const reviewerFx = { id: 'r1', kind: 'reviewer' as const, dir: path.join(evalsRoot, 'incidents', 'r1') };

      await recordWorkerFixture(ctx, workerFx, { 'composed:src/agents/implementer.md': 'abc' });
      expect(fs.existsSync(path.join(workerFx.dir, 'transcript.jsonl'))).toBe(true);
      expect(fs.existsSync(path.join(workerFx.dir, 'effects.json'))).toBe(true);
      expect(fs.existsSync(path.join(workerFx.dir, 'manifest.json'))).toBe(true);

      updateFixtureLock(dir, evalsRoot, 'w1');
      expect(fs.existsSync(lockPath(evalsRoot))).toBe(true);
      expect(Object.keys(readLock(evalsRoot).fixtures)).toContain('w1');

      await recordReviewerFixture(ctx, reviewerFx, { 'composed:src/agents/reviewer.md': 'def' });
      expect(fs.existsSync(path.join(reviewerFx.dir, 'transcript.jsonl'))).toBe(true);
      const meta = JSON.parse(fs.readFileSync(path.join(reviewerFx.dir, 'meta.json'), 'utf-8'));
      expect(meta.recordedInputs).toEqual({ 'composed:src/agents/reviewer.md': 'def' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when --only names a missing fixture and supports filtering to a single fixture', async () => {
    const dir = makeFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      await expect(
        recordFixtures({ repoRoot: dir, evalsRoot, only: 'does-not-exist', runner: okRunner, skipAuthCheck: true }),
      ).rejects.toThrow(/No fixture "does-not-exist"/);

      const summary = await recordFixtures({
        repoRoot: dir,
        evalsRoot,
        only: 'w1',
        runner: okRunner,
        skipAuthCheck: true,
      });
      expect(summary).toEqual({ recorded: ['w1'], skipped: [] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
