import * as path from 'path';
import { describe, expect, test } from 'bun:test';
import { runPhaseLabel, UsageError } from './phase-label.ts';
import type { ForgeAdapter } from './lib/forge-adapter/types.ts';
import type { PhaseResult, ClearPhaseResult, LifecyclePhase, PhaseTarget } from './lib/forge-adapter/phase.ts';

function makeStubAdapter(opts: { failSet?: boolean; failComment?: boolean } = {}) {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const adapter = {
    forge: 'github' as const,
    repo: 'owner/repo',
    setPhase: async (target: PhaseTarget, phase: LifecyclePhase): Promise<PhaseResult> => {
      calls.push({ op: 'setPhase', args: [target, phase] });
      if (opts.failSet) throw new Error('API rate limited');
      return { verdict: 'UPDATED', phase, label: `phase:${phase}`, added: true, removed: [], removeErrors: [] };
    },
    clearPhase: async (target: PhaseTarget): Promise<ClearPhaseResult> => {
      calls.push({ op: 'clearPhase', args: [target] });
      return { verdict: 'CLEARED', removed: ['phase:implement'], removeErrors: [] };
    },
    upsertStateComment: async (issue: number, marker: string, body: string): Promise<'created' | 'updated'> => {
      calls.push({ op: 'upsertStateComment', args: [issue, marker, body] });
      if (opts.failComment) throw new Error('comment write denied');
      return 'updated';
    },
  } as unknown as ForgeAdapter;
  return { adapter, calls };
}

describe('phase-label CLI', () => {
  test('rejects invalid flags or missing mode/issue with UsageError', async () => {
    const { adapter } = makeStubAdapter();
    await expect(runPhaseLabel(['--bogus'], { adapter })).rejects.toThrow(UsageError);
    await expect(runPhaseLabel(['--set', 'invalid', '--issue', '1'], { adapter })).rejects.toThrow(UsageError);
    await expect(runPhaseLabel(['--set', 'plan', '--clear', '--issue', '1'], { adapter })).rejects.toThrow(UsageError);
    await expect(runPhaseLabel(['--set', 'plan'], { adapter })).rejects.toThrow(UsageError);
  });

  test('sets phase label on issue and PR and updates state comment when wave/run/lane are given', async () => {
    const { adapter, calls } = makeStubAdapter();
    const report = await runPhaseLabel(
      ['--set', 'implement', '--issue', '1778', '--pr', '1808', '--wave', '2', '--run-id', 'r-1', '--lane', 'antigravity', '--at', '2026-12-02T12:00:00Z'],
      { adapter },
    );

    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
    expect(report.results).toHaveLength(2);
    expect(calls.map((c) => c.op)).toEqual(['setPhase', 'setPhase', 'upsertStateComment']);
    expect(calls[0]?.args).toEqual([{ type: 'issue', number: 1778 }, 'implement']);
    expect(calls[1]?.args).toEqual([{ type: 'pr', number: 1808 }, 'implement']);
    expect(String(calls[2]?.args[2])).toContain('<!-- blackhole:state wave=2 run=r-1 phase=implement lane=antigravity at=2026-12-02T12:00:00Z -->');
  });

  test('clears phase labels on issue and optional PR', async () => {
    const { adapter, calls } = makeStubAdapter();
    const report = await runPhaseLabel(['--clear', '--issue', '1778', '--pr', '1808'], { adapter });

    expect(report.ok).toBe(true);
    expect(calls.map((c) => c.args[0])).toEqual([{ type: 'issue', number: 1778 }, { type: 'pr', number: 1808 }]);
  });

  test('reports label write failures as non-fatal warnings rather than throwing', async () => {
    const { adapter } = makeStubAdapter({ failSet: true, failComment: true });
    const report = await runPhaseLabel(
      ['--set', 'review', '--issue', '1778', '--wave', '1', '--run-id', 'r-1', '--lane', 'antigravity'],
      { adapter },
    );

    expect(report.ok).toBe(false);
    expect(report.warnings.length).toBeGreaterThanOrEqual(2);
    expect(report.warnings[0]).toContain('API rate limited');
  });
});

describe('phase-label CLI', () => {
  const cli = (args: string[], stdin = '') =>
    Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dirname, 'phase-label.ts'), ...args], { stdin: Buffer.from(stdin), timeout: 60_000 });

  test('a call without arguments is a usage fault', () => {
    const run = cli([]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toStartWith('phase-label: ');
  });
});
