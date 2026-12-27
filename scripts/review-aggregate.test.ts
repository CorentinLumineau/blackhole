import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { aggregateReview, commitMessages, MAX_REVIEW_ITERATIONS, type Finding } from './review-aggregate';

const root = path.resolve(import.meta.dirname, '..');
const scriptPath = path.join(root, 'scripts/review-aggregate.ts');

const baseFinding = (overrides: Partial<Finding> = {}): Finding => ({
  vcode: 'V-KISS-03',
  severity: 'WARN',
  file: 'src/a.ts',
  line: 10,
  summary: 'issue',
  ...overrides,
});

const DOCS_OFF = { docs_governance: { enabled: false } };
// The audit-context gate is fail-closed, so a CLI test about anything else declares itself a
// direct review of a docs-only diff (the only shape `--direct-review` accepts); the gate's own
// tests pass `strict` to see the real behaviour.
const docsOnlyContextFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ra-docs-ctx-')), 'ctx.json');
fs.writeFileSync(docsOnlyContextFile, JSON.stringify({ changedFiles: ['documentation/a.md'], config: DOCS_OFF }));

async function runReviewAggregateCli(args: string[], { strict = false, withAgent = true } = {}) {
  const gate = strict || args.includes('--audit-context-file') ? [] : ['--audit-context-file', docsOnlyContextFile, '--direct-review'];
  const agent = withAgent && !args.includes('--reviewer-agent') ? ['--reviewer-agent', 'blackhole:reviewer'] : [];
  const proc = Bun.spawn({
    cmd: ['bun', 'run', scriptPath, ...args, ...gate, ...agent],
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

describe('aggregateReview', () => {
  test('a finding with no vcode is refused as an error, never passed into the output', () => {
    const uncoded = { severity: 'WARN', file: '(PR body)', line: 0, summary: 'no Improvement Record' } as unknown as Finding;
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [baseFinding(), uncoded] },
      issueRef: 1800,
    });
    expect(result.status).toBe('error');
    expect(result.lgtm).toBe(false);
    expect(result.findings).toEqual([]);
    expect(result.error).toContain('no vcode');
    expect(result.error).toContain('(PR body):0');
  });

  test('a finding with a whitespace-only vcode is refused the same way', () => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [baseFinding({ vcode: '   ', file: 'scripts/x.ts', line: 7 })] },
      issueRef: 1800,
    });
    expect(result.status).toBe('error');
    expect(result.lgtm).toBe(false);
    expect(result.findings).toEqual([]);
    expect(result.error).toContain('scripts/x.ts:7');
  });

  test('CLI reports an uncoded finding on stderr and keeps stdout JSON with exit 0', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-no-vcode-'));
    const reviewerFile = path.join(dir, 'reviewer.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({ status: 'complete', findings: [{ severity: 'WARN', file: 'scripts/x.ts', line: 7, summary: 'uncoded' }] }),
    );
    const { exitCode, stdout, stderr } = await runReviewAggregateCli(['--reviewer-file', reviewerFile, '--issue-ref', '1800']);
    expect(stderr).toContain('no vcode');
    expect(stderr).toContain('scripts/x.ts:7');
    expect(JSON.parse(stdout).status).toBe('error');
    expect(exitCode).toBe(0);
  });

  test('empty findings → lgtm true, approved', () => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [] },
      issueRef: 46,
    });
    expect(result.status).toBe('approved');
    expect(result.lgtm).toBe(true);
    expect(result.blockers_count).toBe(0);
    expect(result.findings).toEqual([]);
    expect(result.pareto_candidates).toEqual([]);
  });

  test('BLOCK finding → lgtm false, changes_requested', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', vcode: 'V-SCOPE-02' })],
      },
      issueRef: 46,
    });
    expect(result.status).toBe('changes_requested');
    expect(result.lgtm).toBe(false);
    expect(result.blockers_count).toBe(1);
    expect(result.findings).toHaveLength(1);
  });

  test('V-DOCSYNC-01 BLOCK finding → dedups and gates like any other BLOCK vcode', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', vcode: 'V-DOCSYNC-01' })],
      },
      issueRef: 46,
    });
    expect(result.status).toBe('changes_requested');
    expect(result.lgtm).toBe(false);
    expect(result.blockers_count).toBe(1);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].vcode).toBe('V-DOCSYNC-01');
  });

  test('dedup keeps highest severity for same key', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({ severity: 'WARN', summary: 'low' }),
          baseFinding({ severity: 'BLOCK', summary: 'high' }),
        ],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.findings[0].summary).toBe('high');
    expect(result.blockers_count).toBe(1);
  });

  test('#2941 a later lower severity on the same dedup key never replaces a BLOCK', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', summary: 'high' }), baseFinding({ severity: 'WARN', summary: 'low' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.lgtm).toBe(false);
  });

  test('#2941 a same-root-cause merge keeps the highest severity, in either order', () => {
    for (const severities of [['WARN', 'BLOCK'], ['BLOCK', 'WARN']] as const) {
      const result = aggregateReview({
        reviewer: { status: 'complete', findings: severities.map((severity, i) => baseFinding({ severity, line: 10 + i })) },
        issueRef: 46,
        priorFindings: [baseFinding({ id: 'F-00001', file: 'src/other.ts', status: 'resolved' })],
        convergence: { reviewIteration: 1 },
      });
      const merged = result.findings.filter((f) => f.file === 'src/a.ts');
      expect(merged.map((f) => [f.severity, f.locations?.length]), severities.join()).toEqual([['BLOCK', 2]]);
      expect(result.lgtm).toBe(false);
    }
  });

  test('dedup merges prior findings with reviewer output', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ line: 20, severity: 'WARN' })],
      },
      issueRef: 46,
      priorFindings: [baseFinding({ line: 10, severity: 'BLOCK' })],
    });
    expect(result.findings).toHaveLength(2);
    expect(result.blockers_count).toBe(1);
  });

  test('pareto_candidates sorted by priority descending', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            vcode: 'V-PARETO-02',
            severity: 'WARN',
            file: 'low.ts',
            line: 1,
            summary: 'low priority',
            gain: 3,
            effort: 8,
          }),
          baseFinding({
            vcode: 'V-PARETO-02',
            severity: 'WARN',
            file: 'high.ts',
            line: 2,
            summary: 'high priority',
            gain: 9,
            effort: 2,
          }),
        ],
      },
      issueRef: 46,
    });
    expect(result.pareto_candidates).toHaveLength(2);
    expect(result.pareto_candidates[0].summary).toBe('high priority');
    expect(result.pareto_candidates[0].priority).toBe(81);
    expect(result.pareto_candidates[1].priority).toBe(9);
  });

  test('V-ADA-01 findings on same file, different issue_ref → not deduped by aggregator', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({ vcode: 'V-ADA-01', severity: 'WARN', issue_ref: 47 }),
        ],
      },
      issueRef: 46,
      priorFindings: [
        baseFinding({ vcode: 'V-ADA-01', severity: 'WARN', issue_ref: 46 }),
      ],
    });
    expect(result.findings).toHaveLength(2);
  });

  test('reviewer status error → aggregate error', () => {
    const result = aggregateReview({
      reviewer: { status: 'error', error: 'audit failed', findings: [] },
      issueRef: 46,
    });
    expect(result.status).toBe('error');
    expect(result.lgtm).toBe(false);
    expect(result.error).toBe('audit failed');
    expect(result.findings).toEqual([]);
  });
});

describe('issue_ref / pr_ref stamping (issue #754)', () => {
  test('issueRef: 46 (number) stamps issue_ref: 46 (number, not string) onto a finding with no own issue_ref', () => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [baseFinding()] },
      issueRef: 46,
    });
    expect(result.findings[0].issue_ref).toBe(46);
    expect(typeof result.findings[0].issue_ref).toBe('number');
  });

  test('prRef: 99 stamps pr_ref: 99 (number) onto every finding lacking its own pr_ref', () => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [baseFinding(), baseFinding({ line: 20 })] },
      issueRef: 46,
      prRef: 99,
    });
    expect(result.findings.every((f) => f.pr_ref === 99)).toBe(true);
  });

  test('prRef absent (undefined) stamps pr_ref: null, never undefined', () => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [baseFinding()] },
      issueRef: 46,
    });
    expect(result.findings[0].pr_ref).toBeNull();
  });

  test('a finding that already carries its own pr_ref is left unchanged by stampPrRef', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ pr_ref: 55 })],
      },
      issueRef: 46,
      prRef: 99,
    });
    expect(result.findings[0].pr_ref).toBe(55);
  });
});

describe('V-PARETO-02 scores off the 1-10 scale', () => {
  const scored = (gain: number, effort: number) => baseFinding({ vcode: 'V-PARETO-02', severity: 'WARN', file: 'a.ts', line: 3, gain, effort });

  test.each([[70, 2], [0, 2], [7, 11], [7.5, 2]])('gain %p effort %p from the reviewer is refused and named', (gain, effort) => {
    const result = aggregateReview({ reviewer: { status: 'complete', findings: [scored(gain, effort)] }, issueRef: 46 });
    expect(result).toMatchObject({ status: 'error', lgtm: false, findings: [], pareto_candidates: [] });
    expect(result.error).toContain(`a.ts:3 gain=${gain} effort=${effort}`);
  });

  test('a ledger row stored off the scale stays a finding, sorts last and is no candidate', () => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [scored(7, 2)] },
      issueRef: 46,
      priorFindings: [{ ...scored(70, 2), file: 'old.ts' }],
    });
    expect(result.findings.map((f) => f.file)).toEqual(['a.ts', 'old.ts']);
    expect(result.pareto_candidates.map((c) => c.priority)).toEqual([63]);
  });
});

describe('confidence gate', () => {
  test('confidence < 50 → finding dropped entirely', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 49 })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(0);
    expect(result.blockers_count).toBe(0);
  });

  test('confidence in [50, 80) with severity BLOCK → downgraded to WARN with caveat', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 65 })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('WARN');
    expect(result.findings[0].summary).toMatch(/confidence/i);
    expect(result.blockers_count).toBe(0);
  });

  test('confidence in [50, 80) with severity WARN → stays WARN, caveat added', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'WARN', confidence: 55, summary: 'low priority issue' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('WARN');
    expect(result.findings[0].summary).toMatch(/confidence/i);
    expect(result.findings[0].summary).toContain('low priority issue');
  });

  test('confidence > 80 → passthrough unchanged, no caveat', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 81, summary: 'high confidence issue' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.findings[0].summary).toBe('high confidence issue');
    expect(result.blockers_count).toBe(1);
  });

  test('confidence absent (undefined) → full-confidence passthrough, unchanged behavior', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', summary: 'no confidence field' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.findings[0].summary).toBe('no confidence field');
    expect(result.blockers_count).toBe(1);
  });

  test('finding with locations array (2+ entries) → dedup keys off top-level file/line only, locations preserved', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            severity: 'WARN',
            file: 'src/primary.ts',
            line: 5,
            locations: [
              { file: 'src/primary.ts', line: 5 },
              { file: 'src/other.ts', line: 22 },
            ],
          }),
        ],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].file).toBe('src/primary.ts');
    expect(result.findings[0].line).toBe(5);
    expect(result.findings[0].locations).toEqual([
      { file: 'src/primary.ts', line: 5 },
      { file: 'src/other.ts', line: 22 },
    ]);
  });

  test('existing V-PARETO-02 pareto-candidate tests continue to pass unmodified (no confidence field)', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            vcode: 'V-PARETO-02',
            severity: 'WARN',
            file: 'low.ts',
            line: 1,
            summary: 'low priority',
            gain: 3,
            effort: 8,
          }),
          baseFinding({
            vcode: 'V-PARETO-02',
            severity: 'WARN',
            file: 'high.ts',
            line: 2,
            summary: 'high priority',
            gain: 9,
            effort: 2,
          }),
        ],
      },
      issueRef: 46,
    });
    expect(result.pareto_candidates).toHaveLength(2);
    expect(result.pareto_candidates[0].summary).toBe('high priority');
    expect(result.pareto_candidates[0].priority).toBe(81);
    expect(result.pareto_candidates[1].priority).toBe(9);
  });
});

describe('confidence band boundary (round-1 review fix — passthrough is strictly > 80)', () => {
  test('confidence exactly 80 → downgraded BLOCK→WARN with caveat (band is inclusive 50-80)', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 80, summary: 'boundary issue' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('WARN');
    expect(result.findings[0].summary).toMatch(/confidence 80/);
    expect(result.blockers_count).toBe(0);
  });

  test('confidence 81 → passthrough unchanged, no caveat', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 81, summary: 'clean pass' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.findings[0].summary).toBe('clean pass');
    expect(result.blockers_count).toBe(1);
  });
});

describe('confidence gate idempotency (round-1 review fix — re-running must not double-append caveat)', () => {
  test('aggregating twice over already-gated priorFindings produces identical output', () => {
    const first = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 65, summary: 'flaky check' })],
      },
      issueRef: 46,
    });

    expect(first.findings).toHaveLength(1);
    expect(first.findings[0].severity).toBe('WARN');

    const second = aggregateReview({
      reviewer: { status: 'complete', findings: [] },
      issueRef: 46,
      priorFindings: first.findings,
    });

    expect(second.findings).toEqual(first.findings);

    const caveatOccurrences = (
      second.findings[0].summary.match(/low-confidence finding: verify before acting/g) ?? []
    ).length;
    expect(caveatOccurrences).toBe(1);
  });

  test('re-running a third time over the already-gated findings is still a no-op', () => {
    const first = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'WARN', confidence: 55, summary: 'stable check' })],
      },
      issueRef: 46,
    });

    const second = aggregateReview({
      reviewer: { status: 'complete', findings: [] },
      issueRef: 46,
      priorFindings: first.findings,
    });

    const third = aggregateReview({
      reviewer: { status: 'complete', findings: [] },
      issueRef: 46,
      priorFindings: second.findings,
    });

    expect(third.findings).toEqual(first.findings);
  });
});

describe('confidence caveat interpolates actual confidence value (round-1 review fix)', () => {
  test('caveat text embeds the finding\'s own confidence value, not a static range', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 62, summary: 'interpolation check' })],
      },
      issueRef: 46,
    });
    expect(result.findings[0].summary).toContain('confidence 62');
    expect(result.findings[0].summary).not.toContain('confidence 50-80');
  });
});

describe('confidence bounds clamping/validation (round-1 review fix)', () => {
  test('confidence below 0 clamps to 0 → sub-50 band, dropped entirely', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: -20 })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(0);
    expect(result.blockers_count).toBe(0);
  });

  test('confidence above 100 clamps to 100 → passthrough unchanged', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ severity: 'BLOCK', confidence: 150, summary: 'clamped high' })],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.findings[0].summary).toBe('clamped high');
    expect(result.blockers_count).toBe(1);
  });

  test('non-number confidence is treated as absent → full-confidence passthrough', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            severity: 'BLOCK',
            confidence: 'high' as unknown as number,
            summary: 'non-numeric confidence',
          }),
        ],
      },
      issueRef: 46,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.findings[0].summary).toBe('non-numeric confidence');
    expect(result.blockers_count).toBe(1);
  });
});

describe('recheck-aware dedup and lgtm (issue #485)', () => {
  test('same-key collision with a recheck-fixed prior finding never merges — new finding survives as its own row (issue #485)', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            vcode: 'V-SEC-02',
            severity: 'BLOCK',
            file: 'src/a.ts',
            line: 42,
            summary: 'regression: command-substitution spellings evade blockPatterns',
          }),
        ],
        recheck: [
          {
            finding_id: 'F-00046',
            verdict: 'fixed',
            evidence: 'commit 94ca81a addressed the round-1 finding',
          },
        ],
      },
      issueRef: 470,
      priorFindings: [
        baseFinding({
          id: 'F-00046',
          vcode: 'V-SEC-02',
          severity: 'BLOCK',
          file: 'src/a.ts',
          line: 42,
          issue_ref: 470,
          summary: 'evaded by four idiomatic spellings of its own headline case',
        }),
      ],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].summary).toBe(
      'regression: command-substitution spellings evade blockPatterns',
    );
    expect(result.blockers_count).toBe(1);
  });

  test('all recheck-named prior findings resolved and reviewer reports none → lgtm true, zero blockers (issue #485)', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [],
        recheck: [
          { finding_id: 'F-00046', verdict: 'fixed', evidence: 'fixed in 94ca81a' },
          { finding_id: 'F-00058', verdict: 'fixed', evidence: 'fixed in 94ca81a' },
        ],
      },
      issueRef: 470,
      priorFindings: [
        baseFinding({ id: 'F-00046', severity: 'BLOCK', file: 'src/a.ts', line: 42 }),
        baseFinding({ id: 'F-00058', severity: 'BLOCK', file: 'src/b.ts', line: 7 }),
      ],
    });

    expect(result.blockers_count).toBe(0);
    expect(result.lgtm).toBe(true);
    expect(result.findings).toHaveLength(0);
  });

  test('recheck entry names a finding_id with no matching prior id → surfaced in unresolved_recheck, lgtm forced false (issue #485)', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [],
        recheck: [
          { finding_id: 'F-99999', verdict: 'fixed', evidence: 'claimed fixed, no linkage' },
        ],
      },
      issueRef: 470,
      priorFindings: [],
    });

    expect(result.unresolved_recheck).toHaveLength(1);
    expect(result.unresolved_recheck[0].finding_id).toBe('F-99999');
    expect(result.lgtm).toBe(false);
  });

  describe('a fixed recheck after a state merge renumbered a finding', () => {
    const remote = baseFinding({ id: 'F-00002', severity: 'BLOCK', file: 'src/a.ts', line: 1, status: 'open' });
    const local = baseFinding({ id: 'F-00003', severity: 'WARN', file: 'src/b.ts', line: 2, status: 'open', renumbered_from: ['F-00002'] });
    const recheck = (priorFindings: Finding[], ...ids: string[]) =>
      aggregateReview({
        reviewer: { status: 'complete', findings: [], recheck: ids.map((finding_id) => ({ finding_id, verdict: 'fixed' as const, evidence: 'fixed' })) },
        issueRef: 470,
        priorFindings,
      });

    test('an id that two findings answer to clears neither and forces lgtm false', () => {
      const result = recheck([remote, local], 'F-00002');
      expect(result.blockers_count).toBe(1);
      expect(result.lgtm).toBe(false);
      expect(result.unresolved_recheck).toEqual([{ finding_id: 'F-00002', verdict: 'fixed', reason: expect.stringContaining('can name any of F-00002, F-00003') }]);
    });

    test('a closed finding that now holds the id still makes it ambiguous', () => {
      expect(recheck([{ ...remote, status: 'resolved' }, local], 'F-00002').unresolved_recheck).toHaveLength(1);
    });

    test('present ids for both clear both, in any order', () => {
      for (const ids of [['F-00002', 'F-00003'], ['F-00003', 'F-00002']]) {
        expect(recheck([remote, local], ...ids)).toMatchObject({ blockers_count: 0, lgtm: true, unresolved_recheck: [], findings: [] });
      }
    });

    test('an old id that only the renumbered finding answers to clears it', () => {
      expect(recheck([local], 'F-00002')).toMatchObject({ lgtm: true, unresolved_recheck: [], findings: [] });
    });
  });

  test.each([
    ['numeric ledger id, F- recheck id', 1206, 'F-1206'],
    ['padded F- ledger id, bare recheck id', 'F-01206', '1206'],
  ])('a fixed recheck links to its prior row across id shapes (%s)', (_label, priorId, findingId) => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [], recheck: [{ finding_id: findingId, verdict: 'fixed', evidence: 'fixed' }] },
      issueRef: 470,
      priorFindings: [baseFinding({ id: priorId as unknown as string, severity: 'BLOCK', file: 'src/a.ts', line: 42 })],
    });
    expect(result.unresolved_recheck).toHaveLength(0);
    expect(result.blockers_count).toBe(0);
    expect(result.lgtm).toBe(true);
  });

  test.each(['fixed-in-pr', 'resolved'])('a %s prior row never re-enters blockers', (status) => {
    const result = aggregateReview({
      reviewer: { status: 'complete', findings: [] },
      issueRef: 470,
      priorFindings: [
        baseFinding({ id: 'F-00010', status, vcode: 'V-FIX-01', severity: 'BLOCK', file: 'src/a.ts', line: 3 }),
        baseFinding({ id: 'F-00011', status: 'open', severity: 'BLOCK', file: 'src/b.ts', line: 9 }),
      ],
    });
    expect(result.blockers_count).toBe(1);
    expect(result.findings.map((f) => f.id)).toEqual(['F-00011']);
    expect(result.lgtm).toBe(false);
  });
});

describe('#2959 a settled ledger row of a legacy tier is no blocker', () => {
  const row = (over: Partial<Finding>): Finding => baseFinding({ id: 'F-00010', severity: 'HIGH', file: 'src/a.ts', line: 3, ...over });
  const aggregate = (priorFindings: Finding[], findings: Finding[] = []) =>
    aggregateReview({ reviewer: { status: 'complete', findings }, issueRef: 470, priorFindings });

  test.each(['fixed', 'archived', 'superseded', 'retracted', 'wontfix', 'noted', 'deferred_to_issue', 'deferred', 'intentional', 'wrong', 'not-worth'])(
    '#2959 a %s HIGH row does not count',
    (status) => {
      expect(aggregate([row({ status })])).toMatchObject({ status: 'approved', blockers_count: 0, lgtm: true });
    },
  );

  test('#2959 a row whose last recheck says fixed does not count', () => {
    expect(aggregate([row({ status: 'open', recheck: [{ verdict: 'fixed' }] } as Partial<Finding>)])).toMatchObject({ blockers_count: 0, lgtm: true });
  });

  test.each<[string, Partial<Finding>]>([
    ['open', { status: 'open' }],
    ['resolved but re-checked not fixed', { status: 'resolved', recheck: [{ verdict: 'not_fixed' }] } as Partial<Finding>],
  ])('#2959 a HIGH row that is %s still blocks', (_name, over) => {
    expect(aggregate([row(over)])).toMatchObject({ blockers_count: 1, lgtm: false });
  });

  test('#2959 a reviewer finding cannot settle itself', () => {
    const own = row({ id: 'V1', status: 'deferred', recheck: [{ verdict: 'fixed' }] } as Partial<Finding>);
    expect(aggregate([], [own])).toMatchObject({ blockers_count: 1, lgtm: false });
  });

  test('#2959 an open row is not absorbed by a deferred row at the same place', () => {
    const rows = [row({ status: 'deferred' }), row({ id: 'F-00011', status: 'open' })];
    expect(aggregate(rows)).toMatchObject({ blockers_count: 1, lgtm: false });
  });

  test('#2959 another defect at the place of a deferred row still blocks', () => {
    const fresh = row({ id: 'V1', summary: 'another defect' });
    expect(aggregate([row({ status: 'deferred' })], [fresh])).toMatchObject({ blockers_count: 1, lgtm: false });
  });
});

describe('#2959 a row this round re-checked as not fixed is live', () => {
  const row = (over: Record<string, unknown>): Finding => ({ ...baseFinding({ id: 'F-00010', severity: 'BLOCK', file: 'src/a.ts', line: 3 }), ...over }) as Finding;
  const aggregate = (priorFindings: Finding[], recheck: Array<{ finding_id: string; verdict: 'fixed' | 'not_fixed' }>, findings: Finding[] = []) =>
    aggregateReview({ reviewer: { status: 'complete', findings, recheck: recheck.map((r) => ({ ...r, evidence: 'x' })) }, issueRef: 470, priorFindings });
  const still = { finding_id: 'F-00010', verdict: 'not_fixed' as const };

  test.each(['intentional', 'wrong', 'not-worth', 'resolved', 'fixed-in-pr', 'fixed'])('#2959 a %s row blocks', (status) => {
    expect(aggregate([row({ status })], [still])).toMatchObject({ status: 'changes_requested', blockers_count: 1 });
  });

  test('#2959 an open row with an older fixed recheck blocks', () => {
    expect(aggregate([row({ status: 'open', recheck: [{ verdict: 'fixed' }] })], [still])).toMatchObject({ blockers_count: 1, lgtm: false });
  });

  test('#2959 not_fixed wins over fixed for the same row', () => {
    expect(aggregate([row({ status: 'open' })], [{ finding_id: 'F-00010', verdict: 'fixed' }, still])).toMatchObject({ blockers_count: 1, lgtm: false });
  });

  test('#2959 a not_fixed recheck that names no prior row is never approved', () => {
    const result = aggregate([], [still]);
    expect(result).toMatchObject({ status: 'changes_requested', unresolved_recheck: [{ finding_id: 'F-00010', verdict: 'not_fixed' }] });
  });

  test('#2959 a row with no status is not absorbed by a deferred row at its place', () => {
    expect(aggregate([row({ status: 'deferred' }), row({ id: 'F-00011' })], [])).toMatchObject({ blockers_count: 1, lgtm: false });
  });

  test('not_fixed wins over fixed for a row with no status that shares its place with a deferred row', () => {
    const recheck = (['fixed', 'not_fixed'] as const).map((verdict) => ({ finding_id: 'F-00011', verdict }));
    expect(aggregate([row({ status: 'deferred' }), row({ id: 'F-00011' })], recheck)).toMatchObject({ blockers_count: 1, lgtm: false });
  });
});

describe('independent verification downgrades (V-SEC-07, issue #439)', () => {
  test('refuted verdict downgrades a matching BLOCK finding to WARN before the confidence gate runs', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            id: 'V1',
            vcode: 'V-SEC-02',
            severity: 'BLOCK',
            summary: 'possible auth bypass',
          }),
        ],
      },
      issueRef: 439,
      verification: [
        { finding_id: 'V1', verdict: 'refuted', evidence: 'could not reproduce — input is validated at L.40' },
      ],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('WARN');
    expect(result.blockers_count).toBe(0);
  });

  test('confirmed verdict leaves the finding severity unchanged', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            id: 'V1',
            vcode: 'V-SEC-02',
            severity: 'BLOCK',
            summary: 'confirmed auth bypass',
          }),
        ],
      },
      issueRef: 439,
      verification: [
        { finding_id: 'V1', verdict: 'confirmed', evidence: 'reproduced via curl -X POST ...' },
      ],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.blockers_count).toBe(1);
  });

  test('refuted verdict on a non-BLOCK finding is a no-op (never raises severity)', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({ id: 'V2', vcode: 'V-SEC-04', severity: 'WARN', summary: 'possible XSS' }),
        ],
      },
      issueRef: 439,
      verification: [{ finding_id: 'V2', verdict: 'refuted', evidence: 'not exploitable' }],
    });

    expect(result.findings[0].severity).toBe('WARN');
  });

  test('verification entry naming a finding_id absent from this pass is a no-op, does not throw', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ id: 'V1', vcode: 'V-SEC-02', severity: 'BLOCK' })],
      },
      issueRef: 439,
      verification: [{ finding_id: 'V99', verdict: 'refuted', evidence: 'unrelated' }],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('BLOCK');
  });

  test('no verification array present → behavior unchanged from before this feature', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [baseFinding({ id: 'V1', vcode: 'V-SEC-02', severity: 'BLOCK' })],
      },
      issueRef: 439,
    });

    expect(result.findings[0].severity).toBe('BLOCK');
    expect(result.blockers_count).toBe(1);
  });

  test('refuted downgrade composes with the confidence gate — downgraded WARN still gets no caveat above confidence 80', () => {
    const result = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({ id: 'V1', vcode: 'V-SEC-02', severity: 'BLOCK', confidence: 90 }),
        ],
      },
      issueRef: 439,
      verification: [{ finding_id: 'V1', verdict: 'refuted', evidence: 'not reproducible' }],
    });

    expect(result.findings[0].severity).toBe('WARN');
    expect(result.findings[0].summary).not.toMatch(/low-confidence/);
  });
});

describe('review-aggregate CLI', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-aggregate-cli-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('omitting --review-iteration warns on stderr and keeps exit code 0', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [] }));
    const { exitCode, stderr } = await runReviewAggregateCli([
      '--reviewer-file', reviewerFile, '--issue-ref', '1',
    ]);
    expect(exitCode).toBe(0);
    expect(stderr).toContain('--review-iteration omitted');
  });

  test('convergence run without --verification-file warns on stderr', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [] }));
    const { exitCode, stderr } = await runReviewAggregateCli([
      '--reviewer-file', reviewerFile, '--issue-ref', '1', '--review-iteration', '0',
    ]);
    expect(exitCode).toBe(0);
    expect(stderr).toContain('--verification-file omitted');
    expect(stderr).not.toContain('--review-iteration omitted');
  });

  test('unresolved recheck entry prints the fail-loud stderr line (issue #485)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    const priorFile = path.join(tmpDir, 'prior.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({
        status: 'complete',
        findings: [],
        recheck: [
          { finding_id: 'F-99999', verdict: 'fixed', evidence: 'claimed fixed, no linkage' },
        ],
      }),
      'utf-8',
    );
    fs.writeFileSync(priorFile, JSON.stringify([]), 'utf-8');

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '470',
      '--prior-file',
      priorFile,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      '1 unresolved_recheck entry — see the "unresolved_recheck" field in stdout output',
    );
    const parsed = JSON.parse(result.stdout);
    expect(parsed.unresolved_recheck).toHaveLength(1);
    expect(parsed.lgtm).toBe(false);
  });

  test.each(['not-fixed', undefined])('a recheck of a closed row with the verdict %p is refused, and the entry is named', async (verdict) => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    const priorFile = path.join(tmpDir, 'prior.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [], recheck: [{ finding_id: 'F-00046', verdict, evidence: 'still there' }] }), 'utf-8');
    fs.writeFileSync(priorFile, JSON.stringify([{ ...baseFinding({ severity: 'BLOCK' }), id: 'F-00046', status: 'resolved' }]), 'utf-8');

    const result = await runReviewAggregateCli(['--reviewer-file', reviewerFile, '--issue-ref', '470', '--prior-file', priorFile]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(`recheck[0].verdict: invalid enum value "${verdict}" (expected fixed|not_fixed)`);
  });

  test.each(['fail', 'FAILED', undefined])('a criterion row of a batch PR with the verdict %p is refused, and the row is named', async (verdict) => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    const row = { criterion: 'AC1', check: 'grep', result: 'missing' };
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [], criteria: [{ ...row, issue: 1, verdict: 'PASS' }, { ...row, issue: 2, verdict }] }), 'utf-8');

    const result = await runReviewAggregateCli(['--reviewer-file', reviewerFile, '--issue-ref', '1', '--group-members', '1,2']);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('criteria[1].verdict: ');
  });

  test('a refuted verification entry without evidence is refused, so the BLOCK is not downgraded', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    const verificationFile = path.join(tmpDir, 'verification.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [{ ...baseFinding({ severity: 'BLOCK' }), id: 'V1' }] }), 'utf-8');
    fs.writeFileSync(verificationFile, JSON.stringify([{ finding_id: 'V1', verdict: 'refuted' }]), 'utf-8');

    const result = await runReviewAggregateCli(['--reviewer-file', reviewerFile, '--issue-ref', '1', '--verification-file', verificationFile]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('verification[0].evidence: required');
  });

  test('resolved recheck entry prints no fail-loud stderr line', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    const priorFile = path.join(tmpDir, 'prior.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({
        status: 'complete',
        findings: [],
        recheck: [{ finding_id: 'F-00046', verdict: 'fixed', evidence: 'fixed in 94ca81a' }],
      }),
      'utf-8',
    );
    fs.writeFileSync(
      priorFile,
      JSON.stringify([
        {
          id: 'F-00046',
          vcode: 'V-SEC-02',
          severity: 'BLOCK',
          file: 'src/a.ts',
          line: 42,
          summary: 'prior finding',
        },
      ]),
      'utf-8',
    );

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '470',
      '--prior-file',
      priorFile,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain('unresolved_recheck');
    const parsed = JSON.parse(result.stdout);
    expect(parsed.unresolved_recheck).toHaveLength(0);
  });

  test('--verification-file downgrades a refuted BLOCK finding via the CLI (issue #439)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    const verificationFile = path.join(tmpDir, 'verification.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({
        status: 'complete',
        findings: [
          {
            id: 'V1',
            vcode: 'V-SEC-02',
            severity: 'BLOCK',
            file: 'src/a.ts',
            line: 42,
            summary: 'possible auth bypass',
          },
        ],
      }),
      'utf-8',
    );
    fs.writeFileSync(
      verificationFile,
      JSON.stringify([{ finding_id: 'V1', verdict: 'refuted', evidence: 'not reproducible' }]),
      'utf-8',
    );

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '439',
      '--verification-file',
      verificationFile,
    ]);

    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0].severity).toBe('WARN');
    expect(parsed.blockers_count).toBe(0);
  });

  test('--issue-ref not-a-number exits non-zero with a stated reason (issue #754)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [] }), 'utf-8');

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      'not-a-number',
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/issue-ref/i);
  });

  test('--issue-ref 46 coerces to the number 46 in the stamped output (issue #754)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({ status: 'complete', findings: [baseFinding()] }),
      'utf-8',
    );

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '46',
    ]);

    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.findings[0].issue_ref).toBe(46);
    expect(typeof parsed.findings[0].issue_ref).toBe('number');
  });

  test('--pr-ref not-a-number exits non-zero with a stated reason (issue #754)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [] }), 'utf-8');

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '46',
      '--pr-ref',
      'not-a-number',
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/pr-ref/i);
  });

  test('--pr-ref omitted resolves to pr_ref: null, not undefined (issue #754)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({ status: 'complete', findings: [baseFinding()] }),
      'utf-8',
    );

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '46',
    ]);

    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.findings[0].pr_ref).toBeNull();
  });

  test('--pr-ref 99 stamps pr_ref: 99 (number) via the CLI (issue #754)', async () => {
    const reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({ status: 'complete', findings: [baseFinding()] }),
      'utf-8',
    );

    const result = await runReviewAggregateCli([
      '--reviewer-file',
      reviewerFile,
      '--issue-ref',
      '46',
      '--pr-ref',
      '99',
    ]);

    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.findings[0].pr_ref).toBe(99);
    expect(typeof parsed.findings[0].pr_ref).toBe('number');
  });
});

describe('review convergence', () => {
  const block = (o: Partial<Finding> = {}) => baseFinding({ severity: 'BLOCK', id: 'N1', ...o });
  const confirm = (id: string) => [{ finding_id: id, verdict: 'confirmed' as const, evidence: 'e' }];
  const run = (findings: Finding[], extra: Record<string, unknown> = {}) =>
    aggregateReview({
      reviewer: { status: 'complete', findings },
      issueRef: 1,
      convergence: { reviewIteration: 0 },
      ...extra,
    });

  test('review_iteration at the cap with open blockers returns rethink naming them', () => {
    const out = run([block()], {
      verification: confirm('N1'),
      convergence: { reviewIteration: MAX_REVIEW_ITERATIONS },
    });
    expect(out.status).toBe('rethink');
    expect(out.lgtm).toBe(false);
    expect(out.findings.map((f) => f.id)).toEqual(['N1']);
  });

  test('counter below the cap still returns changes_requested', () => {
    const out = run([block()], {
      verification: confirm('N1'),
      convergence: { reviewIteration: MAX_REVIEW_ITERATIONS - 1 },
    });
    expect(out.status).toBe('changes_requested');
  });

  test('a lgtm pass at the cap stays approved', () => {
    const out = run([], { convergence: { reviewIteration: MAX_REVIEW_ITERATIONS } });
    expect(out.status).toBe('approved');
  });

  test('repeat of an already-posted finding is dropped and reported as a recheck', () => {
    const prior = baseFinding({ id: 'F-00007', severity: 'BLOCK', summary: 'Same  Root cause', line: 3 });
    const out = run([block({ summary: 'same root cause', line: 99 })], {
      priorFindings: [prior],
      verification: confirm('N1'),
    });
    expect(out.findings.filter((f) => f.id === 'N1')).toEqual([]);
    expect(out.rechecked).toEqual([{ ledger_id: 'F-00007', vcode: 'V-KISS-03', file: 'src/a.ts' }]);
  });

  test('explicit root_cause beats summary wording for the match', () => {
    const prior = baseFinding({ id: 'F-00008', root_cause: 'rc', summary: 'a' });
    const out = run([baseFinding({ root_cause: 'rc', summary: 'totally different' })], {
      priorFindings: [prior],
    });
    expect(out.rechecked?.[0].ledger_id).toBe('F-00008');
  });

  test('pre-existing BLOCK does not block lgtm', () => {
    const out = run([block({ origin: 'pre-existing' })], { verification: confirm('N1') });
    expect(out.blockers_count).toBe(0);
    expect(out.lgtm).toBe(true);
  });

  test('BLOCK with no verification file stays BLOCK (fail-closed)', () => {
    const out = run([block()]);
    expect(out.findings[0].severity).toBe('BLOCK');
    expect(out.lgtm).toBe(false);
    expect(out.blockers_count).toBe(1);
  });

  test('BLOCK refuted in a supplied verification file is downgraded to WARN', () => {
    const out = run([block()], {
      verification: [{ finding_id: 'N1', verdict: 'refuted', evidence: 'not real' }],
    });
    expect(out.findings[0].severity).toBe('WARN');
    expect(out.blockers_count).toBe(0);
    expect(out.lgtm).toBe(true);
  });

  test('BLOCK absent from a supplied verification file stays BLOCK and is listed unverified', () => {
    const out = run([block()], { verification: confirm('OTHER') });
    expect(out.findings[0].severity).toBe('BLOCK');
    expect(out.unverified).toEqual(['N1']);
    expect(out.lgtm).toBe(false);
  });

  test('same root cause at two locations of one file becomes one finding with both locations', () => {
    const out = run(
      [block({ id: 'N1', line: 3, summary: 'dup cause' }), block({ id: 'N2', line: 40, summary: 'dup cause' })],
      { verification: confirm('N1') },
    );
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].locations).toEqual([
      { file: 'src/a.ts', line: 3 },
      { file: 'src/a.ts', line: 40 },
    ]);
  });

  test('#3736 earlier low-confidence WARN + later high-confidence BLOCK keeps BLOCK id, confidence, and blocks', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', confidence: 30 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', confidence: 95 }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({
      id: 'V2',
      severity: 'BLOCK',
      line: 50,
      confidence: 95,
      locations: [
        { file: 'src/a.ts', line: 10 },
        { file: 'src/a.ts', line: 50 },
      ],
    });
  });

  test('#3736 earlier WARN with confidence 60 + later BLOCK with undefined confidence preserves full confidence', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', confidence: 60 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection' }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V2', severity: 'BLOCK' });
    expect(out.findings[0].confidence).toBeUndefined();
    expect('confidence' in out.findings[0]).toBe(false);
    expect(out.findings[0].summary).not.toContain('low-confidence');
  });

  test('#3736 earlier BLOCK with confidence 60 + later WARN with confidence 95 keeps BLOCK and confidence 95', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'BLOCK', line: 10, summary: 'sql injection', confidence: 60 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'WARN', line: 50, summary: 'sql injection', confidence: 95 }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V1', severity: 'BLOCK', confidence: 95 });
    expect(out.findings[0].summary).not.toContain('low-confidence');
  });

  test('#3736 earlier BLOCK with confidence 60 + later WARN with undefined confidence keeps BLOCK and full confidence', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'BLOCK', line: 10, summary: 'sql injection', confidence: 60 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'WARN', line: 50, summary: 'sql injection' }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V1', severity: 'BLOCK' });
    expect(out.findings[0].confidence).toBeUndefined();
    expect('confidence' in out.findings[0]).toBe(false);
  });

  test('#3736 earlier WARN with undefined confidence + later BLOCK with confidence 60 keeps BLOCK and full confidence', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection' }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', confidence: 60 }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V2', severity: 'BLOCK' });
    expect(out.findings[0].confidence).toBeUndefined();
    expect('confidence' in out.findings[0]).toBe(false);
    expect(out.findings[0].summary).not.toContain('low-confidence');
  });

  test('#3736 earlier WARN with confidence 95 + later BLOCK with confidence 30 keeps BLOCK and confidence 95', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', confidence: 95 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', confidence: 30 }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V2', severity: 'BLOCK', confidence: 95 });
    expect(out.findings[0].summary).not.toContain('low-confidence');
  });

  test('#3736 confidence edge cases clamp out-of-range values and treat NaN as full confidence', () => {
    const withNaN = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', confidence: Number.NaN }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', confidence: 60 }),
    ]);
    expect(withNaN).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(withNaN.findings[0]).toMatchObject({ id: 'V2', severity: 'BLOCK' });
    expect(withNaN.findings[0].confidence).toBeUndefined();
    expect('confidence' in withNaN.findings[0]).toBe(false);

    const clampedHigh = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', confidence: 150 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', confidence: 60 }),
    ]);
    expect(clampedHigh).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(clampedHigh.findings[0]).toMatchObject({ id: 'V2', severity: 'BLOCK', confidence: 100 });

    const clampedLow = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', confidence: -10 }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', confidence: -20 }),
    ]);
    expect(clampedLow).toMatchObject({ status: 'approved', blockers_count: 0, lgtm: true, findings: [] });
  });

  test('#3736 promoting a later BLOCK preserves its citation fields and id for verification', () => {
    const out = run(
      [
        baseFinding({ id: 'S1', vcode: 'V-UX-09', severity: 'WARN', file: 'src/Card.tsx', line: 10, summary: 'radius outside set' }),
        baseFinding({
          id: 'S2',
          vcode: 'V-UX-09',
          severity: 'BLOCK',
          file: 'src/Card.tsx',
          line: 50,
          summary: 'radius outside set',
          cited_value: 'rounded-sm',
          declared_set_ref: 'DESIGN.md#radius',
        }),
      ],
      {
        verification: confirm('S2'),
        slopCheck: () => ({ verified: true }),
      },
    );
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false, unverified: [] });
    expect(out.findings[0]).toMatchObject({
      id: 'S2',
      severity: 'BLOCK',
      cited_value: 'rounded-sm',
      declared_set_ref: 'DESIGN.md#radius',
    });
  });

  test('#3736 earlier pre-existing WARN + later new BLOCK keeps origin new and blocks', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', origin: 'pre-existing' }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', origin: 'new' }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V2', severity: 'BLOCK', origin: 'new' });
  });

  test('#3736 earlier pre-existing BLOCK + later new WARN prefers non-pre-existing origin new and blocks', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'BLOCK', line: 10, summary: 'sql injection', origin: 'pre-existing' }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'WARN', line: 50, summary: 'sql injection', origin: 'new' }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: 'V1', severity: 'BLOCK', origin: 'new' });
  });

  test.each([
    ['pre-existing WARN + undefined-origin BLOCK', 'WARN', 'BLOCK', 'V2'],
    ['pre-existing BLOCK + undefined-origin WARN', 'BLOCK', 'WARN', 'V1'],
  ] as const)('#3736 %s does not let pre-existing overwrite undefined origin', (_label, firstSev, secondSev, expectedId) => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: firstSev, line: 10, summary: 'sql injection', origin: 'pre-existing' }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: secondSev, line: 50, summary: 'sql injection' }),
    ]);
    expect(out).toMatchObject({ status: 'changes_requested', blockers_count: 1, lgtm: false });
    expect(out.findings[0]).toMatchObject({ id: expectedId, severity: 'BLOCK' });
    expect(out.findings[0].origin).toBeUndefined();
    expect('origin' in out.findings[0]).toBe(false);
  });

  test('#3736 two pre-existing findings keep origin pre-existing and still downgrade to WARN', () => {
    const out = run([
      baseFinding({ id: 'V1', vcode: 'V-SEC-01', severity: 'WARN', line: 10, summary: 'sql injection', origin: 'pre-existing' }),
      baseFinding({ id: 'V2', vcode: 'V-SEC-01', severity: 'BLOCK', line: 50, summary: 'sql injection', origin: 'pre-existing' }),
    ]);
    expect(out).toMatchObject({ status: 'approved', blockers_count: 0, lgtm: true });
    expect(out.findings[0]).toMatchObject({ id: 'V2', severity: 'WARN', origin: 'pre-existing' });
  });

  test('#3736 merging same root cause does not mutate existing.locations in place', () => {
    const existingLocations = [{ file: 'src/a.ts', line: 10 }];
    const out = run([
      baseFinding({ id: 'V1', severity: 'WARN', line: 10, summary: 'dup cause', locations: existingLocations }),
      baseFinding({ id: 'V2', severity: 'BLOCK', line: 50, summary: 'dup cause' }),
    ]);
    expect(existingLocations).toEqual([{ file: 'src/a.ts', line: 10 }]);
    expect(out.findings[0].locations).toEqual([
      { file: 'src/a.ts', line: 10 },
      { file: 'src/a.ts', line: 50 },
    ]);
  });

  test('#3736 merging an incoming finding with multi-entry locations preserves all unique locations and skips duplicates', () => {
    const existingLocations = [
      { file: 'src/a.ts', line: 10 },
      { file: 'src/a.ts', line: 20 },
    ];
    const incomingLocations = [
      { file: 'src/a.ts', line: 20 },
      { file: 'src/a.ts', line: 50 },
      { file: 'src/a.ts', line: 60 },
    ];
    const out = run([
      baseFinding({ id: 'V1', severity: 'WARN', line: 10, summary: 'dup cause', locations: existingLocations }),
      baseFinding({ id: 'V2', severity: 'BLOCK', line: 50, summary: 'dup cause', locations: incomingLocations }),
    ]);
    expect(existingLocations).toEqual([
      { file: 'src/a.ts', line: 10 },
      { file: 'src/a.ts', line: 20 },
    ]);
    expect(incomingLocations).toEqual([
      { file: 'src/a.ts', line: 20 },
      { file: 'src/a.ts', line: 50 },
      { file: 'src/a.ts', line: 60 },
    ]);
    expect(out.findings[0].locations).toEqual([
      { file: 'src/a.ts', line: 10 },
      { file: 'src/a.ts', line: 20 },
      { file: 'src/a.ts', line: 50 },
      { file: 'src/a.ts', line: 60 },
    ]);
  });

  test.each(['fixed-in-pr', 'resolved'])(
    'a prior finding with ledger status %s does not suppress an identical new finding',
    (status) => {
      const prior = baseFinding({ id: 'F-00010', severity: 'BLOCK', summary: 'regressed', status });
      const out = run([block({ summary: 'regressed' })], {
        priorFindings: [prior],
        verification: confirm('N1'),
      });
      expect(out.findings.map((f) => f.id)).toContain('N1');
      expect(out.rechecked).toEqual([]);
    },
  );

  test('#3735 a prior open BLOCK marked recheck fixed does not suppress a fresh BLOCK with the same rootCauseKey', () => {
    const out = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            id: 'V1',
            vcode: 'V-SEC-01',
            severity: 'BLOCK',
            file: 'src/a.ts',
            line: 42,
            summary: 'sql injection',
          }),
        ],
        recheck: [{ finding_id: 'F-00001', verdict: 'fixed', evidence: 'fixed at line 10' }],
      },
      issueRef: 100,
      priorFindings: [
        baseFinding({
          id: 'F-00001',
          vcode: 'V-SEC-01',
          severity: 'BLOCK',
          file: 'src/a.ts',
          line: 10,
          summary: 'sql injection',
          status: 'open',
        }),
      ],
      convergence: { reviewIteration: 1 },
    });
    expect(out).toMatchObject({
      status: 'changes_requested',
      blockers_count: 1,
      lgtm: false,
      rechecked: [],
      unresolved_recheck: [],
    });
    expect(out.findings.map((f) => [f.id, f.line, f.severity])).toEqual([['V1', 42, 'BLOCK']]);
  });

  test.each<[string, Array<{ finding_id: string; verdict: 'fixed' | 'not_fixed'; evidence: string }>]>([
    ['absent from recheck', []],
    ['marked not_fixed in recheck', [{ finding_id: 'F-00001', verdict: 'not_fixed', evidence: 'still present' }]],
    [
      'marked both fixed and not_fixed in recheck (not_fixed wins)',
      [
        { finding_id: 'F-00001', verdict: 'fixed', evidence: 'partial' },
        { finding_id: 'F-00001', verdict: 'not_fixed', evidence: 'still present' },
      ],
    ],
  ])('#3735 a prior open BLOCK %s still suppresses a fresh duplicate with the same rootCauseKey', (_label, recheck) => {
    const out = aggregateReview({
      reviewer: {
        status: 'complete',
        findings: [
          baseFinding({
            id: 'V1',
            vcode: 'V-SEC-01',
            severity: 'BLOCK',
            file: 'src/a.ts',
            line: 42,
            summary: 'sql injection',
          }),
        ],
        recheck,
      },
      issueRef: 100,
      priorFindings: [
        baseFinding({
          id: 'F-00001',
          vcode: 'V-SEC-01',
          severity: 'BLOCK',
          file: 'src/a.ts',
          line: 10,
          summary: 'sql injection',
          status: 'open',
        }),
      ],
      convergence: { reviewIteration: 1 },
    });
    expect(out).toMatchObject({
      status: 'changes_requested',
      blockers_count: 1,
      lgtm: false,
      rechecked: [{ ledger_id: 'F-00001', vcode: 'V-SEC-01', file: 'src/a.ts' }],
      unresolved_recheck: [],
    });
    expect(out.findings.map((f) => [f.id, f.line])).toEqual([['F-00001', 10]]);
  });

  test('round 3 with an open verified blocker returns rethink and not lgtm', () => {
    const out = run([block()], {
      verification: confirm('N1'),
      convergence: { reviewIteration: 3 },
    });
    expect(out.status).toBe('rethink');
    expect(out.lgtm).toBe(false);
  });

  test('verified BLOCK stays BLOCK', () => {
    const out = run([block()], { verification: confirm('N1') });
    expect(out.findings[0].severity).toBe('BLOCK');
    expect(out.blockers_count).toBe(1);
  });

  test('without convergence input legacy behaviour is unchanged', () => {
    const out = aggregateReview({
      reviewer: { status: 'complete', findings: [block()] },
      issueRef: 1,
    });
    expect(out.status).toBe('changes_requested');
    expect(out.findings[0].severity).toBe('BLOCK');
  });

  test('simulated loop: the counter the orchestrator reads reaches rethink after 3 changes_requested', () => {
    let iteration = 0;
    const statuses: string[] = [];
    for (let i = 0; i < 4; i++) {
      const out = run([block({ id: `N${i}`, summary: `distinct ${i}`, line: i + 1 })], {
        verification: confirm(`N${i}`),
        convergence: { reviewIteration: iteration },
      });
      statuses.push(out.status);
      if (out.status === 'changes_requested') iteration += 1;
    }
    expect(statuses).toEqual(['changes_requested', 'changes_requested', 'changes_requested', 'rethink']);
  });
});

describe('slop citation check (V-UX-09/10, ADR-134)', () => {
  const slop = (overrides: Partial<Finding> = {}) =>
    baseFinding({
      id: 'S1',
      vcode: 'V-UX-09',
      severity: 'BLOCK',
      file: 'src/Card.tsx',
      line: 2,
      summary: 'radius outside the declared set',
      cited_value: 'rounded-sm',
      declared_set_ref: 'DESIGN.md#radius',
      ...overrides,
    });
  const run = (findings: Finding[], slopCheck?: (f: Finding) => { verified: boolean; reason?: string }) =>
    aggregateReview({ reviewer: { status: 'complete', findings }, issueRef: 1, slopCheck });

  test('a verified citation keeps the BLOCK', () => {
    const r = run([slop()], () => ({ verified: true }));
    expect(r.findings[0].severity).toBe('BLOCK');
    expect(r.blockers_count).toBe(1);
  });

  test('an unverified citation downgrades to WARN with the reason in a caveat', () => {
    const r = run([slop()], () => ({ verified: false, reason: 'key-in-set' }));
    expect(r.findings[0].severity).toBe('WARN');
    expect(r.findings[0].summary).toContain('[unverified slop citation: key-in-set]');
    expect(r.blockers_count).toBe(0);
  });

  test('a row without cited_value never blocks, and the check is not called', () => {
    let called = false;
    const r = run([slop({ cited_value: undefined })], () => ((called = true), { verified: true }));
    expect(called).toBe(false);
    expect(r.findings[0].severity).toBe('WARN');
    expect(r.findings[0].summary).toContain('[unverified slop citation: missing-citation]');
  });

  test('no check available (no --base-ref) downgrades instead of trusting the reviewer', () => {
    const r = run([slop()]);
    expect(r.findings[0].severity).toBe('WARN');
    expect(r.findings[0].summary).toContain('[unverified slop citation: no-base-ref]');
  });

  test('the caveat is not appended twice', () => {
    const once = slop({ summary: 'radius outside the declared set [unverified slop citation: key-in-set]' });
    const r = run([once], () => ({ verified: false, reason: 'key-in-set' }));
    expect(r.findings[0].summary.match(/unverified slop citation/g)).toHaveLength(1);
  });

  test('other codes and non-BLOCK slop rows are untouched', () => {
    let calls = 0;
    const check = () => (calls++, { verified: false, reason: 'x' });
    const r = run([baseFinding({ vcode: 'V-SEC-02', severity: 'BLOCK' }), slop({ id: 'S2', severity: 'WARN' })], check);
    expect(calls).toBe(0);
    expect(r.findings.find((f) => f.vcode === 'V-SEC-02')?.severity).toBe('BLOCK');
  });

  test('V-UX-10 needs only cited_value', () => {
    const r = run([slop({ vcode: 'V-UX-10', declared_set_ref: undefined, cited_value: 'Saved successfully' })], () => ({ verified: true }));
    expect(r.findings[0].severity).toBe('BLOCK');
  });
});

describe('review-aggregate CLI --base-ref (ADR-134)', () => {
  test('an unresolvable --base-ref downgrades a slop BLOCK instead of failing the run', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agg-slop-'));
    const reviewerFile = path.join(dir, 'reviewer.json');
    fs.writeFileSync(
      reviewerFile,
      JSON.stringify({
        status: 'complete',
        findings: [
          baseFinding({ vcode: 'V-UX-09', severity: 'BLOCK', cited_value: 'rounded-sm', declared_set_ref: 'DESIGN.md#radius' }),
        ],
      }),
    );
    const { exitCode, stdout } = await runReviewAggregateCli([
      '--reviewer-file', reviewerFile, '--issue-ref', '1', '--base-ref', 'refs/heads/no-such-branch-for-test',
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
    expect(exitCode).toBe(0);
    const out = JSON.parse(stdout);
    expect(out.findings[0].severity).toBe('WARN');
    expect(out.findings[0].summary).toContain('[unverified slop citation: ref-unresolved]');
  });
});

describe('review-aggregate CLI slop check on a real repo (ADR-134)', () => {
  const g = (cwd: string, ...a: string[]) =>
    Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd });
  const setup = () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'agg-slop-repo-'));
    g(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'DESIGN.md'), '---\nrounded:\n  sm: 6px\n  md: 8px\n---\n');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/Card.tsx'), 'export const A = () => <div>a</div>;\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'base');
    g(repo, 'checkout', '-q', '-b', 'feature');
    fs.writeFileSync(
      path.join(repo, 'src/Card.tsx'),
      'export const A = () => <div>a</div>;\nexport const B = () => <div className="rounded-[7px] rounded-sm">b</div>;\n',
    );
    g(repo, 'commit', '-qam', 'head');
    return repo;
  };
  const runOn = async (repo: string, findings: Finding[]) => {
    const reviewerFile = path.join(repo, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings }));
    const r = await runReviewAggregateCli([
      '--reviewer-file', reviewerFile, '--issue-ref', '1', '--base-ref', 'main', '--repo-dir', repo, '--head', 'feature',
    ]);
    fs.rmSync(repo, { recursive: true, force: true });
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout);
  };
  const slopRow = (value: string) =>
    baseFinding({ vcode: 'V-UX-09', severity: 'BLOCK', file: 'src/Card.tsx', line: 2, cited_value: value, declared_set_ref: 'DESIGN.md#radius' });

  test('an AI attribution line in a branch commit or the --pr-body-file is a V-GITATTR-01 BLOCK; base commits are not read', async () => {
    const repo = setup();
    fs.writeFileSync(path.join(repo, 'note.md'), 'x\n');
    g(repo, 'add', 'note.md');
    g(repo, 'commit', '-q', '-m', 'docs: note\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>');
    const bodyFile = path.join(repo, 'body.md');
    fs.writeFileSync(bodyFile, 'Closes #1\n\nGenerated with Claude Code\n');
    const reviewerFile = path.join(repo, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [] }));
    const r = await runReviewAggregateCli([
      '--reviewer-file', reviewerFile, '--issue-ref', '1', '--base-ref', 'main', '--repo-dir', repo, '--head', 'feature', '--pr-body-file', bodyFile,
    ]);
    fs.rmSync(repo, { recursive: true, force: true });
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout);
    const rows = out.findings.filter((f: Finding) => f.vcode === 'V-GITATTR-01');
    expect(rows.map((f: Finding) => f.file.replace(/[0-9a-f]{7,}$/, '<sha>'))).toEqual(['PR body', 'commit <sha>']);
    expect(out.lgtm).toBe(false);
  });

  test('commitMessages reads the range from origin/<base> when it exists, so a stale local base adds no merged commit', () => {
    const repo = setup();
    g(repo, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, 'merged.md'), 'm\n');
    g(repo, 'add', 'merged.md');
    g(repo, 'commit', '-q', '-m', 'merged elsewhere\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
    g(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    g(repo, 'reset', '-q', '--hard', 'HEAD~1');
    g(repo, 'checkout', '-q', 'feature');
    g(repo, 'rebase', '-q', 'refs/remotes/origin/main');
    const result = commitMessages(repo, 'main', 'feature');
    fs.rmSync(repo, { recursive: true, force: true });
    expect('sources' in result && result.sources.map((c) => c.text.trim())).toEqual(['head']);
  });

  test('commitMessages returns an error, not an empty scan, when the base does not resolve', () => {
    const repo = setup();
    const result = commitMessages(repo, 'no-such-base', 'feature');
    fs.rmSync(repo, { recursive: true, force: true });
    expect(result).toEqual({ error: expect.stringContaining('--base-ref no-such-base does not resolve') });
  });

  test('commitMessages returns an error when the head does not resolve', () => {
    const repo = setup();
    const result = commitMessages(repo, 'main', 'no-such-head');
    fs.rmSync(repo, { recursive: true, force: true });
    expect(result).toEqual({ error: expect.stringContaining('git log main..no-such-head failed:') });
  });

  test('a verified out-of-set value keeps BLOCK', async () => {
    const out = await runOn(setup(), [slopRow('rounded-[7px]')]);
    expect(out.findings[0].severity).toBe('BLOCK');
  });

  test('an in-set value downgrades with the check reason', async () => {
    const out = await runOn(setup(), [slopRow('rounded-sm')]);
    expect(out.findings[0].severity).toBe('WARN');
    expect(out.findings[0].summary).toContain('[unverified slop citation: key-in-set]');
  });

  test('a non-string cited_value downgrades instead of crashing', async () => {
    const out = await runOn(setup(), [{ ...slopRow('x'), cited_value: 42 as unknown as string }]);
    expect(out.findings[0].severity).toBe('WARN');
    expect(out.findings[0].summary).toContain('[unverified slop citation: missing-citation]');
  });
});

describe('review-aggregate --audit-context-file (on-demand audit modules)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-audit-'));
  const write = (name: string, v: unknown) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, JSON.stringify(v));
    return p;
  };
  const ctx = write('ctx.json', { changedFiles: ['a.ts'], planText: '## Threat Model\nx', config: DOCS_OFF });
  const args = (reviewer: string, extra: string[] = []) => ['--reviewer-file', reviewer, '--issue-ref', '1', ...extra];

  test('exits 1 naming the module when loaded_modules omits a module whose trigger holds', async () => {
    const reviewer = write('r1.json', { status: 'complete', findings: [], loaded_modules: [] });
    const r = await runReviewAggregateCli(args(reviewer, ['--audit-context-file', ctx]));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('16-threat-model-audit.md');
  });

  test('exits non-zero with a clear message when neither --audit-context-file nor --direct-review is given', async () => {
    const reviewer = write('r0.json', { status: 'complete', findings: [], loaded_modules: ['16-threat-model-audit.md'] });
    const r = await runReviewAggregateCli(args(reviewer), { strict: true });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('--audit-context-file is required');
  });

  test('--direct-review is accepted for a docs-only diff with no other module trigger', async () => {
    const reviewer = write('r0b.json', { status: 'complete', findings: [] });
    const docs = write('ctx-docs.json', { changedFiles: ['README.md', 'documentation/x.md'], config: DOCS_OFF });
    const r = await runReviewAggregateCli(args(reviewer, ['--audit-context-file', docs, '--direct-review']), { strict: true });
    expect(r.exitCode).toBe(0);
  });

  test('--direct-review without an audit context is refused', async () => {
    const reviewer = write('r0c.json', { status: 'complete', findings: [] });
    const r = await runReviewAggregateCli(args(reviewer, ['--direct-review']), { strict: true });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('--audit-context-file is required');
  });

  test('--direct-review is refused when the diff touches a non-documentation path', async () => {
    const reviewer = write('r0d.json', { status: 'complete', findings: [] });
    const mixed = write('ctx-mixed.json', { changedFiles: ['README.md', 'src/a.ts'] });
    const r = await runReviewAggregateCli(args(reviewer, ['--audit-context-file', mixed, '--direct-review']), { strict: true });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('--direct-review refused');
    expect(r.stderr).toContain('src/a.ts');
  });

  test('--direct-review is refused for a docs-only diff when another module trigger holds', async () => {
    const reviewer = write('r0e.json', { status: 'complete', findings: [] });
    const gated = write('ctx-gated.json', { changedFiles: ['documentation/x.md'], config: { docs_governance: { enabled: true } } });
    const r = await runReviewAggregateCli(args(reviewer, ['--audit-context-file', gated, '--direct-review']), { strict: true });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('10-companion-file-audit.md');
  });

  test('aggregates normally once the triggered module is listed', async () => {
    const reviewer = write('r2.json', { status: 'complete', findings: [], loaded_modules: ['16-threat-model-audit.md'] });
    const r = await runReviewAggregateCli(args(reviewer, ['--audit-context-file', ctx]));
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).status).toBe('approved');
  });
});

describe('per-Closes acceptance-criteria audit (batch PR)', () => {
  const crit = (issue: number, criterion: string, verdict: 'PASS' | 'FAIL' | 'N/A' = 'PASS') => ({
    issue,
    criterion,
    check: 'c',
    result: 'r',
    verdict,
  });
  const run = (criteria: ReturnType<typeof crit>[] | undefined, extra: Partial<Parameters<typeof aggregateReview>[0]> = {}) =>
    aggregateReview({
      reviewer: { status: 'complete', findings: [], ...(criteria ? { criteria } : {}) },
      issueRef: 1,
      ...extra,
    });

  test('criteria for one of two Closes members: lgtm false, gap names the other', () => {
    const result = run([crit(1, 'AC1')], { members: [1, 2] });
    expect(result.lgtm).toBe(false);
    expect(result.status).toBe('changes_requested');
    expect(result.criteria_gaps).toEqual([{ issue: 2, reason: 'no-verdicts' }]);
  });

  test('every member covered with PASS and N/A: lgtm true', () => {
    const result = run([crit(1, 'AC1'), crit(2, 'AC1', 'N/A')], { members: [1, 2] });
    expect(result.lgtm).toBe(true);
    expect(result.criteria_gaps).toEqual([]);
  });

  test('a FAIL row: lgtm false, reason unmet', () => {
    const result = run([crit(1, 'AC1'), crit(2, 'AC1', 'FAIL')], { members: [1, 2] });
    expect(result.lgtm).toBe(false);
    expect(result.criteria_gaps).toEqual([{ issue: 2, reason: 'unmet', criterion: 'AC1' }]);
  });

  test('a single member without criteria stays inert and omits criteria_gaps', () => {
    for (const members of [undefined, [1]]) {
      const result = run(undefined, { members });
      expect(result.lgtm).toBe(true);
      expect('criteria_gaps' in result).toBe(false);
    }
  });

  test('a plan-listed criterion with no row: missing-criterion naming it', () => {
    const result = run([crit(1, 'AC1'), crit(2, 'AC1')], {
      members: [1, 2],
      expectedCriteria: { 1: ['AC1'], 2: ['AC1', 'AC2'] },
    });
    expect(result.lgtm).toBe(false);
    expect(result.criteria_gaps).toEqual([{ issue: 2, reason: 'missing-criterion', criterion: 'AC2' }]);
  });

  test('a group member absent from Closes: V-GIT-01 BLOCK naming it', () => {
    const result = run([crit(1, 'AC1'), crit(2, 'AC1')], { members: [1], groupMembers: [1, 2] });
    const linkage = result.findings.filter((f) => f.vcode === 'V-GIT-01');
    expect(linkage).toHaveLength(1);
    expect(linkage[0].severity).toBe('BLOCK');
    expect(linkage[0].summary).toContain('#2');
    expect(result.lgtm).toBe(false);
  });

  test('an AI attribution line in the PR body or a commit: one V-GITATTR-01 BLOCK per source', () => {
    const result = run([], {
      attributionSources: [
        { source: 'PR body', text: 'Closes #1\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)' },
        { source: 'commit abc1234', text: 'fix: x\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>' },
        { source: 'commit def5678', text: 'fix: y' },
      ],
    });
    const attribution = result.findings.filter((f) => f.vcode === 'V-GITATTR-01');
    expect(attribution.map((f) => [f.file, f.severity])).toEqual([['PR body', 'BLOCK'], ['commit abc1234', 'BLOCK']]);
    expect(attribution[1].summary).toContain('Co-Authored-By: Claude Sonnet 5.5');
    expect(result.lgtm).toBe(false);
  });

  test('a row naming a non-member issue is ignored', () => {
    const result = run([crit(1, 'AC1'), crit(2, 'AC1'), crit(99, 'AC1', 'FAIL')], { members: [1, 2] });
    expect(result.lgtm).toBe(true);
  });

  test('CLI: Closes #1 and Closes #2 with criteria for #1 only exits 0, lgtm false, names #2', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-members-'));
    try {
      const reviewerFile = path.join(dir, 'reviewer.json');
      const bodyFile = path.join(dir, 'body.md');
      fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [], criteria: [crit(1, 'AC1')] }));
      fs.writeFileSync(bodyFile, 'Batch.\n\nCloses #1\nCloses #2\n');
      const r = await runReviewAggregateCli(['--reviewer-file', reviewerFile, '--issue-ref', '1', '--pr-body-file', bodyFile]);
      expect(r.exitCode).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.lgtm).toBe(false);
      expect(out.criteria_gaps).toEqual([{ issue: 2, reason: 'no-verdicts' }]);
      expect(r.stderr).toContain('#2');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('review-aggregate --reviewer-agent (reviewer/judge separation)', () => {
  let tmpDir: string;
  let reviewer: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-aggregate-agent-'));
    reviewer = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(reviewer, JSON.stringify({ status: 'complete', findings: [] }));
  });
  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const args = (extra: string[] = []) => ['--reviewer-file', reviewer, '--issue-ref', '1', ...extra];

  test('refuses a reviewer type without git access and names the allowed set', async () => {
    const r = await runReviewAggregateCli(args(['--reviewer-agent', 'mercure:x-reviewer']));
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain('mercure:x-reviewer');
    expect(r.stderr).toContain('blackhole:reviewer');
    expect(r.stdout).toBe('');
  });

  test('refuses an absent flag', async () => {
    const r = await runReviewAggregateCli(args(), { withAgent: false });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain('--reviewer-agent is required');
  });

  test('accepts blackhole:reviewer and echoes it in the output', async () => {
    const r = await runReviewAggregateCli(args(['--reviewer-agent', 'blackhole:reviewer']));
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).reviewer_agent).toBe('blackhole:reviewer');
  });
});

describe('playbooks give BLOCK verification one trigger (#2905)', () => {
  const ref = (name: string): string => fs.readFileSync(path.join(import.meta.dir, '..', 'src', 'references', name), 'utf-8');

  test.each(['review-core.md', 'worker-schemas.md'])('%s does not limit it to security-mode PRs', (name) => {
    expect(ref(name)).not.toMatch(/does not run on non-security-mode|security-mode verification spawn ran|not a security-mode PR's verification spawn/);
  });
});

describe('#2959 severity is normalised before blockers are counted', () => {
  const row = (severity: unknown, extra: Partial<Finding> = {}) => baseFinding({ id: 'F-00001', vcode: 'V-SEC-01', severity: severity as string, status: 'open', ...extra });
  const asPrior = (severity: unknown, extra: Partial<Finding> = {}) =>
    aggregateReview({ reviewer: { status: 'complete', findings: [] }, issueRef: 1, priorFindings: [row(severity, extra)] });
  const asReviewer = (severity: unknown) => aggregateReview({ reviewer: { status: 'complete', findings: [row(severity)] }, issueRef: 1 });

  test.each(['CRITICAL', 'HIGH'])('#2959 %s blocks, as a prior row and as a reviewer finding', (severity) => {
    for (const out of [asPrior(severity), asReviewer(severity)]) {
      expect(out).toMatchObject({ status: 'changes_requested', lgtm: false, blockers_count: 1 });
      expect(out.findings[0]!.severity).toBe('BLOCK');
    }
  });

  test('#2959 MEDIUM does not block', () => {
    expect(asPrior('MEDIUM')).toMatchObject({ lgtm: true, blockers_count: 0 });
    expect(asPrior('MEDIUM').findings[0]!.severity).toBe('WARN');
  });

  test.each(['block', null, undefined, 'major'])('#2959 an unknown severity %p on a live row is an error', (severity) => {
    for (const out of [asPrior(severity), asReviewer(severity)]) {
      expect(out).toMatchObject({ status: 'error', lgtm: false });
      expect(out.error).toContain('severity');
    }
  });

  test('#2959 a closed prior row keeps its own words', () => {
    expect(asPrior('major', { status: 'intentional' })).toMatchObject({ status: 'approved', lgtm: true });
  });
});

describe('review-aggregate CLI flag validation (#3775)', () => {
  let tmpDir: string;
  let reviewerFile: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-aggregate-flags-'));
    reviewerFile = path.join(tmpDir, 'reviewer.json');
    fs.writeFileSync(reviewerFile, JSON.stringify({ status: 'complete', findings: [baseFinding()] }), 'utf-8');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const baseArgs = () => [
    '--reviewer-file',
    reviewerFile,
    '--issue-ref',
    '46',
    '--audit-context-file',
    docsOnlyContextFile,
    '--reviewer-agent',
    'blackhole:reviewer',
  ];

  test.each([
    ['unknown bare flag', ['--unknown-flag'], '--unknown-flag'],
    ['unknown valued flag', ['--bogus', 'value'], '--bogus'],
  ])('rejects %s with exit 2', async (_label, extra, expectedMessage) => {
    const r = await runReviewAggregateCli([...baseArgs(), '--direct-review', ...extra], { strict: true, withAgent: false });
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(expectedMessage);
  });

  test.each([
    ['valueless --prior-file before another flag', ['--prior-file', '--base-ref', 'main'], '--prior-file'],
    ['valueless --verification-file at end of argv', ['--verification-file'], '--verification-file'],
    ['valueless --base-ref before another flag', ['--base-ref', '--head', 'HEAD'], '--base-ref'],
    ['valueless --repo-dir at end of argv', ['--repo-dir'], '--repo-dir'],
    ['valueless --head at end of argv', ['--head'], '--head'],
    ['valueless --pr-body-file at end of argv', ['--pr-body-file'], '--pr-body-file'],
    ['valueless --group-members at end of argv', ['--group-members'], '--group-members'],
    ['valueless --plan-file at end of argv', ['--plan-file'], '--plan-file'],
    ['blank --prior-file', ['--prior-file', ''], '--prior-file'],
    ['whitespace --prior-file', ['--prior-file', '   '], '--prior-file'],
    ['whitespace --base-ref', ['--base-ref', '   '], '--base-ref'],
  ])('rejects %s with exit 2', async (_label, extra, expectedMessage) => {
    const r = await runReviewAggregateCli([...baseArgs(), '--direct-review', ...extra], { strict: true, withAgent: false });
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(expectedMessage);
  });

  test.each([
    ['valueless --reviewer-file', ['--reviewer-file', '--issue-ref', '46'], '--reviewer-file'],
    ['blank --reviewer-file', ['--reviewer-file', '   ', '--issue-ref', '46'], '--reviewer-file'],
    ['valueless --audit-context-file', ['--reviewer-file', 'x.json', '--issue-ref', '46', '--audit-context-file'], '--audit-context-file'],
    ['blank --reviewer-agent', ['--reviewer-file', 'x.json', '--issue-ref', '46', '--reviewer-agent', '   '], '--reviewer-agent'],
  ])('rejects %s with exit 2', async (_label, args, expectedMessage) => {
    const r = await runReviewAggregateCli(args, { strict: true, withAgent: false });
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(expectedMessage);
  });

  test.each([
    ['empty --issue-ref', ['--issue-ref', ''], '--issue-ref'],
    ['whitespace --issue-ref', ['--issue-ref', '   '], '--issue-ref'],
    ['zero --issue-ref', ['--issue-ref', '0'], '--issue-ref'],
    ['negative --issue-ref', ['--issue-ref', '-1'], '--issue-ref'],
    ['decimal --issue-ref', ['--issue-ref', '1.5'], '--issue-ref'],
    ['leading-zero --issue-ref', ['--issue-ref', '01'], '--issue-ref'],
    ['unsafe integer --issue-ref', ['--issue-ref', '99999999999999999999'], '--issue-ref'],
    ['valueless --issue-ref', ['--issue-ref'], '--issue-ref'],
  ])('rejects %s with exit 2', async (_label, issueArg, expectedMessage) => {
    const r = await runReviewAggregateCli(
      [
        '--reviewer-file',
        reviewerFile,
        ...issueArg,
        '--audit-context-file',
        docsOnlyContextFile,
        '--reviewer-agent',
        'blackhole:reviewer',
        '--direct-review',
      ],
      { strict: true, withAgent: false },
    );
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(expectedMessage);
  });

  test.each([
    ['empty --pr-ref', ['--pr-ref', ''], '--pr-ref'],
    ['whitespace --pr-ref', ['--pr-ref', '   '], '--pr-ref'],
    ['zero --pr-ref', ['--pr-ref', '0'], '--pr-ref'],
    ['negative --pr-ref', ['--pr-ref', '-3'], '--pr-ref'],
    ['decimal --pr-ref', ['--pr-ref', '2.5'], '--pr-ref'],
    ['valueless --pr-ref', ['--pr-ref'], '--pr-ref'],
    ['empty --review-iteration', ['--review-iteration', ''], '--review-iteration'],
    ['whitespace --review-iteration', ['--review-iteration', '   '], '--review-iteration'],
    ['negative --review-iteration', ['--review-iteration', '-1'], '--review-iteration'],
    ['decimal --review-iteration', ['--review-iteration', '1.5'], '--review-iteration'],
    ['non-numeric --review-iteration', ['--review-iteration', 'abc'], '--review-iteration'],
    ['valueless --review-iteration', ['--review-iteration'], '--review-iteration'],
  ])('rejects %s with exit 2', async (_label, extra, expectedMessage) => {
    const r = await runReviewAggregateCli([...baseArgs(), '--direct-review', ...extra], { strict: true, withAgent: false });
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(expectedMessage);
  });

  test.each(['true', 'false', '1', ''])('rejects valued --direct-review %p with exit 2', async (val) => {
    const r = await runReviewAggregateCli([...baseArgs(), '--direct-review', val], { strict: true, withAgent: false });
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('--direct-review takes no value');
  });

  test('accepts trimmed positive --issue-ref/--pr-ref and trimmed non-negative --review-iteration', async () => {
    const r = await runReviewAggregateCli(
      [
        '--reviewer-file',
        reviewerFile,
        '--issue-ref',
        ' 46 ',
        '--pr-ref',
        ' 99 ',
        '--review-iteration',
        ' 0 ',
        '--audit-context-file',
        docsOnlyContextFile,
        '--reviewer-agent',
        'blackhole:reviewer',
        '--direct-review',
      ],
      { strict: true, withAgent: false },
    );
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.findings[0].issue_ref).toBe(46);
    expect(out.findings[0].pr_ref).toBe(99);
  });
});
