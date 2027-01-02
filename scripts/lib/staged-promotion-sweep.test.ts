import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { evaluatePreMergeStagedGate, loadStagedInput, sweepStaged, type SweepInput } from './staged-promotion-sweep.ts';

const entry = (target_path: string, staged_path = '.blackhole/staged/7/a.md') => ({
  route: 'plan',
  sub_mode: null,
  produced_by: 'planner',
  declared_at: '2026-01-01T00:00:00.000Z',
  staged_path,
  target_path,
  target_kind: 'new_file',
});

const base = (over: Partial<SweepInput>): SweepInput => ({
  manifests: [],
  queue: { '7': { status: 'merged' } },
  targetExists: () => false,
  stagedPathExists: () => true,
  ...over,
});

const stateOf = (input: SweepInput): string[] => sweepStaged(input).map((r) => r.state);

describe('sweepStaged', () => {
  test('carried: target present on the ref', () => {
    const rows = sweepStaged(base({ manifests: [{ issue: 7, manifest: { entries: [entry('documentation/plans/p.md')] } }], targetExists: () => true }));
    expect(rows).toEqual([
      { issue: 7, issue_status: 'merged', entry_index: 0, target_path: 'documentation/plans/p.md', state: 'carried' },
    ]);
  });

  test('unpromoted_merged: merged issue, target absent on the ref', () => {
    expect(stateOf(base({ manifests: [{ issue: 7, manifest: { entries: [entry('documentation/plans/p.md')] } }] }))).toEqual(['unpromoted_merged']);
  });

  test('pending_open_issue: issue still open', () => {
    const input = base({ queue: { '7': { status: 'in-flight' } }, manifests: [{ issue: 7, manifest: { entries: [entry('documentation/plans/p.md')] } }] });
    expect(stateOf(input)).toEqual(['pending_open_issue']);
  });

  test('an issue absent from the queue is treated as open, never as merged', () => {
    const input = base({ queue: {}, manifests: [{ issue: 7, manifest: { entries: [entry('documentation/plans/p.md')] } }] });
    expect(sweepStaged(input)[0]).toMatchObject({ state: 'pending_open_issue', issue_status: null });
  });

  test('target_outside_allowlist: package tree without a package root', () => {
    const input = base({ manifests: [{ issue: 7, manifest: { entries: [entry('services/p/documentation/plans/x.md')] } }] });
    expect(stateOf(input)).toEqual(['target_outside_allowlist']);
  });

  test('package-scoped target is judged by the package root when given', () => {
    const input = base({
      packageRoot: 'services/p',
      manifests: [{ issue: 7, manifest: { entries: [entry('services/p/documentation/plans/x.md')] } }],
    });
    expect(stateOf(input)).toEqual(['unpromoted_merged']);
  });

  test('staged_path_missing: neither carried nor recoverable', () => {
    const input = base({ stagedPathExists: () => false, manifests: [{ issue: 7, manifest: { entries: [entry('documentation/plans/p.md')] } }] });
    expect(stateOf(input)).toEqual(['staged_path_missing']);
  });

  test('legacy_manifest_shape: a bare array is flagged, not thrown on', () => {
    const rows = sweepStaged(base({ manifests: [{ issue: 7, manifest: [entry('documentation/plans/p.md')] }] }));
    expect(rows).toEqual([
      { issue: 7, issue_status: 'merged', entry_index: -1, target_path: null, state: 'legacy_manifest_shape' },
    ]);
  });

  test('manifest_unreadable: null (parse failure) and an object without entries', () => {
    expect(stateOf(base({ manifests: [{ issue: 7, manifest: null }] }))).toEqual(['manifest_unreadable']);
    expect(stateOf(base({ manifests: [{ issue: 7, manifest: { issue: 7 } }] }))).toEqual(['manifest_unreadable']);
  });

  test('a malformed entry is its own manifest_unreadable row and does not hide siblings', () => {
    const input = base({ manifests: [{ issue: 7, manifest: { entries: [{ nope: 1 }, entry('documentation/plans/p.md')] } }] });
    expect(sweepStaged(input).map((r) => [r.entry_index, r.state])).toEqual([
      [0, 'manifest_unreadable'],
      [1, 'unpromoted_merged'],
    ]);
  });

  test('the target-presence probe is not called for an entry outside the allowlist', () => {
    const probed: string[] = [];
    sweepStaged(base({ targetExists: (p) => (probed.push(p), false), manifests: [{ issue: 7, manifest: { entries: [entry('package.json')] } }] }));
    expect(probed).toEqual([]);
  });

  describe('append_row entries', () => {
    const HEADER = '| path | summary | type | status | review_trigger |\n|------|---------|------|--------|----------------|\n';
    const ROW_A = '| ADR-001-a.md | A | adr | accepted | on ADR acceptance |';
    const ROW_B = '| ADR-002-b.md | B | adr | accepted | on ADR acceptance |';
    const BULLET = '- Keep the sweep honest (ADR-099)';
    const rowEntry = (target_path: string) => ({ ...entry(target_path), target_kind: 'append_row' });
    const run = (target: string, targetContent: string | null, staged: string | null, status = 'merged') =>
      stateOf(
        base({
          queue: { '7': { status } },
          targetExists: () => targetContent !== null,
          readTarget: () => targetContent,
          readStaged: () => staged,
          manifests: [{ issue: 7, manifest: { entries: [rowEntry(target)] } }],
        }),
      );
    const DEC = 'documentation/decisions/INDEX.md';

    test('decisions INDEX present but lacking the staged row is unpromoted_merged, not carried', () => {
      expect(run(DEC, `${HEADER}${ROW_A}\n`, ROW_B)).toEqual(['unpromoted_merged']);
    });

    test('decisions INDEX already holding the staged row is carried', () => {
      expect(run(DEC, `${HEADER}${ROW_A}\n${ROW_B}\n`, ROW_B)).toEqual(['carried']);
    });

    test('ARCHITECTURE.md without the citation suffix is unpromoted_merged; with it, carried', () => {
      const arch = (b: string) => `# Arch\n\n## Active Constraints\n${b}\n`;
      expect(run('ARCHITECTURE.md', arch('- Other rule (ADR-001)'), BULLET)).toEqual(['unpromoted_merged']);
      expect(run('ARCHITECTURE.md', arch(BULLET), BULLET)).toEqual(['carried']);
    });

    test('./ARCHITECTURE.md is normalized and judged as an ARCHITECTURE.md constraint target', () => {
      const arch = (b: string) => `# Arch\n\n## Active Constraints\n${b}\n`;
      expect(run('./ARCHITECTURE.md', arch('- Other rule (ADR-001)'), BULLET)).toEqual(['unpromoted_merged']);
      expect(run('./ARCHITECTURE.md', arch(BULLET), BULLET)).toEqual(['carried']);
    });

    test('workspace-scoped services/p/ARCHITECTURE.md is judged via constraint bullets with packageRoot or inferred repoRoot', () => {
      const arch = (b: string) => `# Arch\n\n## Active Constraints\n${b}\n`;
      const runScoped = (
        target: string,
        targetContent: string,
        status: string,
        scope: Pick<SweepInput, 'packageRoot' | 'repoRoot'>,
      ) =>
        stateOf(
          base({
            ...scope,
            queue: { '7': { status } },
            targetExists: () => true,
            readTarget: () => targetContent,
            readStaged: () => BULLET,
            manifests: [{ issue: 7, manifest: { entries: [rowEntry(target)] } }],
          }),
        );

      expect(runScoped('services/p/ARCHITECTURE.md', arch(BULLET), 'merged', { packageRoot: 'services/p' })).toEqual([
        'carried',
      ]);
      expect(
        runScoped('services/p/ARCHITECTURE.md', arch('- Other rule (ADR-001)'), 'in-flight', {
          packageRoot: 'services/p',
        }),
      ).toEqual(['pending_open_issue']);
      expect(
        runScoped('services/p/ARCHITECTURE.md', arch('- Other rule (ADR-001)'), 'merged', {
          packageRoot: 'services/p',
        }),
      ).toEqual(['unpromoted_merged']);

      const repoRoot = makeTempDir('sweep-arch-pkg');
      try {
        fs.mkdirSync(path.join(repoRoot, 'services/p'), { recursive: true });
        expect(runScoped('services/p/ARCHITECTURE.md', arch(BULLET), 'merged', { repoRoot })).toEqual(['carried']);
        expect(
          runScoped('services/p/ARCHITECTURE.md', arch('- Other rule (ADR-001)'), 'in-flight', { repoRoot }),
        ).toEqual(['pending_open_issue']);
      } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
      }
    });

    test('an open issue with the row absent is pending_open_issue', () => {
      expect(run(DEC, `${HEADER}${ROW_A}\n`, ROW_B, 'in-flight')).toEqual(['pending_open_issue']);
    });

    test('the retired root documentation/INDEX.md append_row stays carried when the target exists', () => {
      expect(run('documentation/INDEX.md', `${HEADER}${ROW_A}\n`, ROW_B)).toEqual(['carried']);
      expect(run('./documentation/INDEX.md', `${HEADER}${ROW_A}\n`, ROW_B)).toEqual(['carried']);
    });

    test('retired per-folder generated index append_rows skip row verification when the target exists (#4047)', () => {
      for (const target of [
        'documentation/plans/INDEX.md',
        './documentation/plans/INDEX.md',
        'documentation/reviews/INDEX.md',
        './documentation/reviews/INDEX.md',
      ]) {
        expect(run(target, `${HEADER}${ROW_A}\n`, ROW_B, 'merged')).toEqual(['carried']);
        expect(run(target, `${HEADER}${ROW_A}\n`, ROW_B, 'in-flight')).toEqual(['carried']);
      }
    });

    test('an append_row for a foreign per-folder index is carried only when the row is there', () => {
      const foreign = '# Mine\n\n| Path | Summary | Type | Status | Review trigger |\n|---|---|---|---|---|\n| a.md | kept | plan | current | never |\n';
      const row = '| item.md | note | plan | current | never |';
      for (const target of ['documentation/plans/INDEX.md', './documentation/reviews/INDEX.md']) {
        expect(run(target, foreign, row, 'merged')).toEqual(['unpromoted_merged']);
        expect(run(target, foreign, row, 'in-flight')).toEqual(['pending_open_issue']);
        expect(run(target, `${foreign}${row}\n`, row, 'merged')).toEqual(['carried']);
      }
    });

    test('target present but staged fragment unreadable is staged_path_missing, never carried', () => {
      expect(run(DEC, `${HEADER}${ROW_A}\n`, null)).toEqual(['staged_path_missing']);
    });

    test('a fragment failing the shape check is not carried and does not throw', () => {
      expect(run(DEC, `${HEADER}${ROW_A}\n`, '| only | two |')).toEqual(['unpromoted_merged']);
    });

    test('a new_file entry is still judged by target existence alone', () => {
      const input = base({ targetExists: () => true, readTarget: () => 'x', readStaged: () => null, manifests: [{ issue: 7, manifest: { entries: [entry('documentation/plans/p.md')] } }] });
      expect(stateOf(input)).toEqual(['carried']);
    });
  });

  describe('waivers and pre-merge gate', () => {
    test('waiver_reason classifies an uncarried allowed target as waived, never waiving target_outside_allowlist', () => {
      const waivedEntry = { ...entry('documentation/plans/p.md'), waiver_reason: 'superseded by #42' };
      const outsideWaived = { ...entry('package.json'), waiver_reason: 'not allowed' };
      const rows = sweepStaged(base({ manifests: [{ issue: 7, manifest: { entries: [waivedEntry, outsideWaived] } }] }));
      expect(rows[0]).toMatchObject({ state: 'waived', waiver_reason: 'superseded by #42' });
      expect(rows[1]).toMatchObject({ state: 'target_outside_allowlist' });
    });

    test('evaluatePreMergeStagedGate passes carried and waived rows and blocks uncarried rows with target_path', () => {
      const rows = sweepStaged(
        base({
          manifests: [
            {
              issue: 7,
              manifest: {
                entries: [
                  entry('documentation/plans/missing.md'),
                  { ...entry('documentation/plans/waived.md'), waiver_reason: 'duplicate' },
                ],
              },
            },
          ],
        }),
      );
      const gate = evaluatePreMergeStagedGate(rows);
      expect(gate.ok).toBe(false);
      expect(gate.blocking).toHaveLength(1);
      expect(gate.messages[0]).toContain('documentation/plans/missing.md');
      expect(evaluatePreMergeStagedGate([rows[1]]).ok).toBe(true);
    });
  });
});

describe('loadStagedInput', () => {
  const inCampaign = (run: (campaignDir: string) => void): void => {
    const root = makeTempDir('staged-input');
    try {
      const campaignDir = path.join(root, '.blackhole');
      fs.mkdirSync(path.join(campaignDir, 'staged/7'), { recursive: true });
      fs.mkdirSync(path.join(campaignDir, 'staged/8'));
      run(campaignDir);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const manifest = { issue: 7, entries: [entry('documentation/plans/p.md')] };

  test('reads the manifests of one issue, the queue rows and the staged files of a campaign folder', () =>
    inCampaign((dir) => {
      fs.writeFileSync(path.join(dir, 'staged/7/manifest.json'), JSON.stringify(manifest));
      fs.writeFileSync(path.join(dir, 'staged/7/a.md'), 'staged body');
      fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: { '7': { status: 'in-flight' } } }));
      const input = loadStagedInput(dir, '7');
      expect(input.manifests).toEqual([{ issue: 7, manifest }]);
      expect(input.queue).toEqual({ '7': { status: 'in-flight' } });
      expect(input.stagedPathExists('.blackhole/staged/7/a.md')).toBe(true);
      expect(input.stagedPathExists('.blackhole/staged/7/b.md')).toBe(false);
      expect(input.readStaged('.blackhole/staged/7/a.md')).toBe('staged body');
      expect(input.readStaged('.blackhole/staged/7/b.md')).toBeNull();
    }));

  test('without an issue it takes every staged folder; an unreadable manifest is null and an absent queue is empty', () =>
    inCampaign((dir) => {
      fs.writeFileSync(path.join(dir, 'staged/7/manifest.json'), '{ not json');
      const input = loadStagedInput(dir);
      expect(input.manifests.sort((a, b) => a.issue - b.issue)).toEqual([{ issue: 7, manifest: null }, { issue: 8, manifest: null }]);
      expect(input.queue).toEqual({});
    }));

  test('a queue that does not parse throws and names the file', () =>
    inCampaign((dir) => {
      const queue = path.join(dir, 'queue.json');
      fs.writeFileSync(queue, '{ not json');
      expect(() => loadStagedInput(dir, '7')).toThrow(`cannot read ${queue}: `);
    }));

  test('resolves repo root when campaignDir is "." from inside <repo>/.blackhole', () =>
    inCampaign((dir) => {
      fs.writeFileSync(path.join(dir, 'staged/7/manifest.json'), JSON.stringify(manifest));
      fs.writeFileSync(path.join(dir, 'staged/7/a.md'), 'staged body');
      const prevCwd = process.cwd();
      process.chdir(dir);
      try {
        const input = loadStagedInput('.', '7');
        expect(input.manifests).toEqual([{ issue: 7, manifest }]);
        expect(input.stagedPathExists('.blackhole/staged/7/a.md')).toBe(true);
        expect(input.readStaged('.blackhole/staged/7/a.md')).toBe('staged body');
      } finally {
        process.chdir(prevCwd);
      }
    }));
});
