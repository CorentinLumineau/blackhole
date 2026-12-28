import { describe, expect, spyOn, test } from 'bun:test';
import type { Manifest } from './carry-staged-artifacts.ts';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import { campaignDispatchEvaluator, checkRouteArtifacts, collectDocCarry, dispatchGaps, dispatchVerdict, evaluateCampaignDispatch, latestRoute, looksLikeUnifiedDiff, planGateVerdict, promisedRoutes, routeNeedsPlanGate } from './route-artifacts.ts';

const entry = (route: string, target: string, kind = 'new_file') => ({
  route, sub_mode: null, produced_by: 'planner', declared_at: '2026-11-18T00:00:00Z',
  staged_path: `.blackhole/staged/9/${route}.md`, target_path: target, target_kind: kind,
});
const manifest = (...entries: unknown[]): Manifest => ({ issue: 9, updated_at: 'x', entries: entries as Manifest['entries'] });

describe('latestRoute', () => {
  const ledger = { routing_decisions: [
    { id: 'R-00002', issue_ref: 9, route: { needs_design: true } },
    { id: 'R-00010', issue_ref: 9, route: { needs_research: true } },
    { id: 'R-00011', issue_ref: 8, route: { needs_analysis: true } },
  ] };
  test('picks the highest id for the issue', () => {
    expect(latestRoute(ledger, null, 9)).toEqual({ needs_research: true });
  });
  test('a later decision wins over a higher id, which a merge can give to an older one', () => {
    const at = (id: string, created_at: string | undefined, route: Record<string, boolean>) => ({ id, issue_ref: 9, created_at, route });
    const newer = at('R-00002', '2026-12-10T11:00:00Z', { security_review_required: true });
    const older = at('R-00003', '2026-12-10T10:00:00Z', { security_review_required: false });
    const undated = at('R-00009', undefined, { needs_design: true });
    expect(latestRoute({ routing_decisions: [older, newer, undated] }, null, 9)).toEqual({ security_review_required: true });
  });
  test('falls back to the queue entry route', () => {
    expect(latestRoute({ routing_decisions: [] }, { issues: { '9': { route: { needs_design: true } } } }, 9)).toEqual({ needs_design: true });
  });
  test('null when neither exists', () => {
    expect(latestRoute(null, null, 9)).toBeNull();
  });
});

describe('promisedRoutes', () => {
  test('all-false route promises only plan', () => {
    expect(promisedRoutes({ needs_design: false })).toEqual(['plan']);
  });
  test('a design confidence below the threshold promises the design', () => {
    expect(promisedRoutes({ needs_design: false, confidence: { design: 55 } })).toEqual(['plan', 'design']);
  });
  test('each flag adds its route', () => {
    expect(promisedRoutes({ needs_design: true, needs_analysis: true, needs_investigation: true, needs_research: true }))
      .toEqual(['plan', 'design', 'analyze', 'investigate', 'research']);
  });
});

describe('dispatchGaps', () => {
  test('lists promised routes with no manifest entry', () => {
    expect(dispatchGaps(['plan', 'design'], manifest(entry('plan', 'documentation/plans/p.md')))).toEqual(['design']);
  });
  test('absent manifest means every promised route is a gap', () => {
    expect(dispatchGaps(['plan'], null)).toEqual(['plan']);
  });
  test('an entry skipped by validateEntries does not count', () => {
    expect(dispatchGaps(['plan'], manifest({ route: 'plan' }))).toEqual(['plan']);
  });
});

describe('checkRouteArtifacts', () => {
  const m = manifest(entry('plan', 'documentation/plans/p.md'), entry('plan', 'documentation/INDEX.md', 'append_row'));
  test('flags a new_file target absent from the diff', () => {
    expect(checkRouteArtifacts(m, ['src/a.ts'])).toEqual(['documentation/plans/p.md']);
  });
  test('passes when the target is in the diff; append_row is ignored', () => {
    expect(checkRouteArtifacts(m, ['documentation/plans/p.md\n'])).toEqual([]);
  });
});

describe('collectDocCarry', () => {
  test('counts staged and carried new_file docs', () => {
    const m = manifest(entry('plan', 'a.md'), entry('investigate', 'b.md'), entry('plan', 'c.md', 'append_row'));
    expect(collectDocCarry(m, (p) => p === 'a.md')).toEqual({ staged: 2, carried: 1 });
  });
  test('null manifest is zero', () => {
    expect(collectDocCarry(null, () => true)).toEqual({ staged: 0, carried: 0 });
  });
});

describe('dispatchVerdict', () => {
  const base = {
    manifest: null,
    docsGovernance: false,
    investigatorNotes: {},
    approvals: [],
  };

  test('refuses when no route is recorded', () => {
    expect(dispatchVerdict({ ...base, route: null })).toEqual({ ok: false, reasons: ['no route recorded'] });
  });

  test('refuses needs_clarification with park reason', () => {
    expect(dispatchVerdict({ ...base, route: { needs_clarification: true } })).toEqual({
      ok: false,
      reasons: ['needs_clarification: park'],
    });
  });

  test('refuses needs_split with park reason', () => {
    expect(dispatchVerdict({ ...base, route: { needs_split: true } })).toEqual({
      ok: false,
      reasons: ['needs_split: park'],
    });
  });

  test.each([
    ['needs_research', 'needs_research: investigator output missing'],
    ['needs_investigation', 'needs_investigation: investigator output missing'],
    ['needs_analysis', 'needs_analysis: investigator output missing'],
  ] as const)('refuses %s when investigator output is missing (governance off)', (flag, reason) => {
    expect(dispatchVerdict({ ...base, route: { [flag]: true } })).toEqual({ ok: false, reasons: [reason] });
  });

  test('allows investigator flags when notes are present (governance off)', () => {
    expect(
      dispatchVerdict({
        ...base,
        route: { needs_research: true, needs_investigation: true, needs_analysis: true },
        investigatorNotes: { research: true, investigation: true, analysis: true },
      }),
    ).toEqual({ ok: true, reasons: [] });
  });

  test('allows a plain issue (governance off without manifest, and governance on with plan staged)', () => {
    expect(dispatchVerdict({ ...base, route: { needs_clarification: false, needs_split: false } })).toEqual({
      ok: true,
      reasons: [],
    });
    expect(
      dispatchVerdict({
        ...base,
        docsGovernance: true,
        route: { needs_clarification: false, needs_split: false },
        manifest: manifest(entry('plan', 'documentation/plans/p.md')),
      }),
    ).toEqual({ ok: true, reasons: [] });
  });

  test('refuses needs_design / needs_brainstorm without a matching (issue, body_hash) approval', () => {
    expect(
      dispatchVerdict({
        ...base,
        issue: 9,
        route: { needs_design: true, body_hash: 'h1' },
      }),
    ).toEqual({
      ok: false,
      reasons: ['needs_design: no owner concept approval for this issue and body hash'],
    });
    expect(
      dispatchVerdict({
        ...base,
        issue: 9,
        route: { needs_brainstorm: true, body_hash: 'h1' },
        approvals: [{ issue: 9, body_hash: 'h-other' }],
      }),
    ).toEqual({
      ok: false,
      reasons: ['needs_brainstorm: no owner concept approval for this issue and body hash'],
    });
    expect(
      dispatchVerdict({
        ...base,
        issue: 9,
        route: { needs_design: true },
        approvals: [{ issue: 9, body_hash: 'h1' }],
      }),
    ).toEqual({
      ok: false,
      reasons: ['needs_design: no owner concept approval for this issue and body hash'],
    });
  });

  test('refuses an unset needs_design below the confidence threshold until the approval is recorded', () => {
    const verdict = (design: number, approvals: { issue: number; body_hash: string }[] = []) =>
      dispatchVerdict({ ...base, issue: 9, route: { needs_design: false, confidence: { design }, body_hash: 'h1' }, approvals });
    const refused = {
      ok: false,
      reasons: ['needs_design (design confidence 55 is below 70): no owner concept approval for this issue and body hash'],
    };
    expect(verdict(55)).toEqual(refused);
    expect(verdict(55, [{ issue: 9, body_hash: 'h-old' }])).toEqual(refused);
    expect(verdict(55, [{ issue: 9, body_hash: 'h1' }])).toEqual({ ok: true, reasons: [] });
    expect(verdict(70)).toEqual({ ok: true, reasons: [] });
  });

  test('with docs governance a low design confidence asks for the staged design too, like a set flag', () => {
    const governed = (...entries: unknown[]) =>
      dispatchVerdict({ ...base, docsGovernance: true, issue: 9, route: { needs_design: false, confidence: { design: 55 }, body_hash: 'h1' }, approvals: [{ issue: 9, body_hash: 'h1' }], manifest: manifest(...entries) });
    const plan = entry('plan', 'documentation/plans/p.md');
    expect(governed(plan)).toEqual({ ok: false, reasons: ['route "design" has no staged manifest entry'] });
    expect(governed(plan, entry('design', 'documentation/decisions/ADR-900-x.md'))).toEqual({ ok: true, reasons: [] });
  });

  test('a low brainstorm confidence asks for no approval: that dispatch is always off', () => {
    expect(dispatchVerdict({ ...base, issue: 9, route: { needs_brainstorm: false, confidence: { brainstorm: 20 }, body_hash: 'h1' } })).toEqual({ ok: true, reasons: [] });
  });

  test('refuses malformed approval rows even if passed directly', () => {
    expect(
      dispatchVerdict({
        ...base,
        issue: 9,
        route: { needs_design: true, body_hash: 'h1' },
        approvals: [{ issue: 9, body_hash: '' }],
      }),
    ).toEqual({
      ok: false,
      reasons: ['needs_design: no owner concept approval for this issue and body hash'],
    });
  });

  test('one matching (issue, body_hash) approval covers both needs_design and needs_brainstorm', () => {
    expect(
      dispatchVerdict({
        ...base,
        issue: 9,
        route: { needs_design: true, needs_brainstorm: true, body_hash: 'h1' },
        approvals: [{ issue: 9, body_hash: 'h1' }],
      }),
    ).toEqual({ ok: true, reasons: [] });
  });
});

describe('planGateVerdict', () => {
  const ui = { ui: true };
  test('refuses a ui:true unsized issue whose plan has no ui_gate', () => {
    const v = planGateVerdict({ route: ui, size: null, frontmatter: {} });
    expect(v.ok).toBe(false);
    expect(v.reasons.join('\n')).toContain('ui_gate missing');
  });
  test('refuses ui_gate: pending and accepts approved', () => {
    const pending = planGateVerdict({ route: ui, size: null, frontmatter: { ui_gate: 'pending' } });
    expect(pending.ok).toBe(false);
    expect(pending.reasons[0]).toContain('pending');
    expect(planGateVerdict({ route: ui, size: 'size:m', frontmatter: { ui_gate: '"approved"' } })).toEqual({ ok: true, reasons: [] });
  });
  test('skips the UI leg for size:xs and for a non-ui route', () => {
    expect(planGateVerdict({ route: ui, size: 'size:xs', frontmatter: {} }).ok).toBe(true);
    expect(planGateVerdict({ route: ui, size: 'xs', frontmatter: {} }).ok).toBe(true);
    expect(planGateVerdict({ route: ui, size: 'm', frontmatter: {} }).ok).toBe(false);
    expect(planGateVerdict({ route: { ui: false }, size: null, frontmatter: {} }).ok).toBe(true);
    expect(planGateVerdict({ route: null, size: null, frontmatter: {} }).ok).toBe(true);
  });
  test('refuses security_review_required without threat_screen_passed or a Threat Model', () => {
    const sec = { security_review_required: true };
    const v = planGateVerdict({ route: sec, size: null, frontmatter: { threat_screen_passed: 'null' } });
    expect(v.ok).toBe(false);
    expect(v.reasons[0]).toContain('threat_screen_passed missing');
    expect(planGateVerdict({ route: sec, size: null, frontmatter: { threat_screen_passed: 'true' } }).ok).toBe(true);
    expect(planGateVerdict({ route: sec, size: null, frontmatter: {}, hasThreatModel: true }).ok).toBe(true);
  });
});

describe('looksLikeUnifiedDiff', () => {
  test('true on a diff --git header', () => {
    expect(looksLikeUnifiedDiff(['diff --git a/x b/x', 'index 1..2 100644'])).toBe(true);
  });
  test('true on a +++ line', () => {
    expect(looksLikeUnifiedDiff(['--- a/x', '+++ b/x'])).toBe(true);
  });
  test('false on a plain path list', () => {
    expect(looksLikeUnifiedDiff(['src/a.ts', 'documentation/plans/p.md', ''])).toBe(false);
  });
  test('false on a path that merely contains diff', () => {
    expect(looksLikeUnifiedDiff(['scripts/lib/diff-file.ts', 'docs/diff --git-notes.md'])).toBe(false);
  });
});

describe('route-artifacts CLI refuses unified-diff --diff-file', () => {
  test('exits 2 naming --name-only, never V-AUTO-03', async () => {
    const dir = makeTempDir('route-artifacts-udiff');
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ docs_governance: { enabled: true } }));
      fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ routing_decisions: [{ id: 'R-00001', issue_ref: 7, route: {} }] }));
      fs.mkdirSync(path.join(dir, 'staged/7'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'staged/7/manifest.json'), JSON.stringify({
        issue: 7, updated_at: 'x',
        entries: [{ route: 'plan', sub_mode: null, produced_by: 'planner', declared_at: 'x', staged_path: '.blackhole/staged/7/plan.md', target_path: 'documentation/plans/p.md', target_kind: 'new_file' }],
      }));
      const diff = path.join(dir, 'diff.txt');
      fs.writeFileSync(diff, 'diff --git a/documentation/plans/p.md b/documentation/plans/p.md\n+++ b/documentation/plans/p.md\n');
      const script = path.resolve(import.meta.dirname, '..', 'route-artifacts.ts');
      const proc = Bun.spawn(['bun', 'run', script, '--issue', '7', '--campaign-dir', dir, '--phase', 'pr', '--diff-file', diff], { stdout: 'pipe', stderr: 'pipe' });
      const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
      expect(code).toBe(2);
      expect(stderr).toContain('--name-only');
      expect(stderr).not.toContain('V-AUTO-03');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dispatchVerdict refusals', () => {
  const base = { manifest: null, docsGovernance: false };
  test('no route, park flags and missing investigator notes are refused', () => {
    expect(dispatchVerdict({ ...base, route: null })).toEqual({ ok: false, reasons: ['no route recorded'] });
    expect(dispatchVerdict({ ...base, route: { needs_clarification: true, needs_split: true, needs_research: true, needs_analysis: true }, investigatorNotes: { analysis: true } })).toEqual({
      ok: false,
      reasons: ['needs_clarification: park', 'needs_split: park', 'needs_research: investigator output missing'],
    });
  });

  test('a current body hash overrides the route hash only when they agree', () => {
    const verdict = (currentBodyHash: string | null, routeHash?: string) =>
      dispatchVerdict({ ...base, route: { needs_design: true, body_hash: routeHash }, currentBodyHash, approvals: [{ issue: 9, body_hash: 'h2' }] }).ok;
    expect(verdict('h2')).toBe(true);
    expect(verdict('h2', 'h2')).toBe(true);
    expect(verdict('h2', 'h1')).toBe(false);
    expect(verdict(' ')).toBe(false);
    expect(verdict(null)).toBe(false);
  });

  test('an approval recorded for another issue does not count', () => {
    expect(dispatchVerdict({ ...base, issue: 8, route: { needs_design: true, body_hash: 'h1' }, approvals: [{ issue: 9, body_hash: 'h1' }] }).ok).toBe(false);
  });
});

test('routeNeedsPlanGate is set by ui or security review only', () => {
  expect(routeNeedsPlanGate(null)).toBe(false);
  expect(routeNeedsPlanGate({ needs_design: true })).toBe(false);
  expect(routeNeedsPlanGate({ ui: true })).toBe(true);
  expect(routeNeedsPlanGate({ security_review_required: true })).toBe(true);
});

describe('evaluateCampaignDispatch', () => {
  const withCampaign = (files: Record<string, unknown>, run: (dir: string) => void) => {
    const dir = makeTempDir('route-artifacts-lib');
    try {
      for (const [rel, data] of Object.entries(files)) {
        const file = path.join(dir, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
      }
      run(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const ledger = (route: Record<string, unknown>) => ({ routing_decisions: [{ id: 'R-1', issue_ref: 7, route }] });
  const planEntry = { ...entry('plan', 'documentation/plans/p.md'), staged_path: '.blackhole/staged/7/plan.md' };

  test('without docs governance it reads notes from plans/, ignoring empty ones', () => {
    withCampaign(
      {
        'config.json': { docs_governance: { enabled: false } },
        'findings-ledger.json': ledger({ needs_research: true, needs_investigation: true }),
        'plans/issue-7-research.md': 'found',
        'plans/issue-7-investigation.md': '  \n',
      },
      (dir) => {
        expect(evaluateCampaignDispatch(dir, 7)).toEqual({
          ok: false,
          reasons: ['needs_investigation: investigator output missing'],
          route: { needs_research: true, needs_investigation: true },
          docsGovernance: false,
          manifest: null,
        });
      },
    );
  });

  test('an issue that waits for the owner to accept it is refused, whatever its route', () => {
    const files = (entry: object) => ({ 'config.json': { docs_governance: { enabled: false } }, 'findings-ledger.json': ledger({}), 'queue.json': { issues: { '7': entry } } });
    withCampaign(files({ status: 'ready' }), (dir) => expect(evaluateCampaignDispatch(dir, 7).ok).toBe(true));
    withCampaign(files({ status: 'blocked', awaiting_acceptance: true }), (dir) => expect(evaluateCampaignDispatch(dir, 7)).toMatchObject({ ok: false, reasons: [expect.stringContaining('#7 waits for the owner to accept it')] }));
  });

  test('a shared evaluator refuses only the issue that waits for the owner to accept it', () => {
    const files = {
      'config.json': { docs_governance: { enabled: false } },
      'findings-ledger.json': { routing_decisions: [7, 8].map((n) => ({ id: `R-${n}`, issue_ref: n, route: {} })) },
      'queue.json': { issues: { '7': { status: 'blocked', awaiting_acceptance: true }, '8': { status: 'ready' } } },
    };
    withCampaign(files, (dir) => {
      const evaluate = campaignDispatchEvaluator(dir);
      expect(evaluate(7)).toMatchObject({ ok: false, reasons: [expect.stringContaining('#7 waits for the owner to accept it')] });
      expect(evaluate(8)).toMatchObject({ ok: true, reasons: [] });
    });
  });

  test('with docs governance it names the command that stages an existing working copy', () => {
    withCampaign(
      {
        'config.json': { docs_governance: { enabled: true } },
        'queue.json': { issues: { '7': { route: { needs_analysis: true, needs_research: true } } } },
        'plans/issue-7.md': 'plan',
        'plans/issue-7-analysis.md': 'notes',
      },
      (dir) => {
        expect(evaluateCampaignDispatch(dir, 7).reasons).toEqual([
          'route "plan" has no staged manifest entry',
          'route "analyze" has no staged manifest entry',
          'route "research" has no staged manifest entry',
          'its working copy exists: run scripts/stage-document.ts plan --issue 7',
          'its working copy exists: run scripts/stage-document.ts note --kind analyze --issue 7',
        ]);
      },
    );
  });

  test('one evaluator reads the campaign files once and the files of each issue every time', () => {
    const route = { needs_design: true, needs_research: true, body_hash: 'h1' };
    const files = {
      'config.json': { docs_governance: { enabled: false } },
      'findings-ledger.json': { routing_decisions: [7, 8].map((n) => ({ id: `R-${n}`, issue_ref: n, route })) },
      'queue.json': { issues: { '9': { route: {} } } },
      'owner-decisions.json': {
        decisions: [7, 8].map((n) => ({ id: `D-${n}`, date: '2026-12-01', text: 'design', answer: 'approve', concept_approval: { issue: n, body_hash: 'h1' } })),
      },
      'plans/issue-7-research.md': 'found',
      'plans/issue-7.md': '---\nplan_base_commit: abc1234\n---\n',
      'plans/issue-8.md': '---\nplan_base_commit: abc1234\n---\n',
    };
    withCampaign(files, (dir) => {
      const evaluate = campaignDispatchEvaluator(dir);
      expect(evaluate(7)).toEqual(evaluateCampaignDispatch(dir, 7));
      expect(evaluate(7).ok).toBe(true);
      expect(evaluate(8).reasons).toEqual(['needs_research: investigator output missing']);

      for (const name of ['config.json', 'findings-ledger.json', 'queue.json', 'owner-decisions.json']) fs.writeFileSync(path.join(dir, name), '{');
      fs.writeFileSync(path.join(dir, 'plans/issue-8-research.md'), 'found');

      expect(evaluate(8)).toMatchObject({ ok: true, reasons: [], route });
      expect(evaluate(9).ok).toBe(true);
      expect(() => evaluateCampaignDispatch(dir, 8)).toThrow('config.json');
    });
  });

  test.each(['config.json', 'findings-ledger.json', 'queue.json', 'owner-decisions.json'])('a corrupt %s fails every verdict, not the creation of the evaluator', (name) => {
    withCampaign({ 'config.json': {}, [name]: '{' }, (dir) => {
      const evaluate = campaignDispatchEvaluator(dir);
      expect(() => evaluate(7)).toThrow(name);
      expect(() => evaluate(8)).toThrow(name);
    });
  });

  test('refuses a staged plan older than the working copy', () => {
    const files = {
      'config.json': { docs_governance: { enabled: true } },
      'findings-ledger.json': ledger({}),
      'staged/7/manifest.json': { issue: 7, updated_at: 'x', entries: [planEntry] },
      'plans/issue-7.md': '---\nsize: s\n---\nnew body\n',
      'staged/7/plan.md': 'old body\n',
    };
    withCampaign(files, (dir) => {
      expect(evaluateCampaignDispatch(dir, 7).reasons).toEqual([
        'the staged plan is older than its working copy: run scripts/stage-document.ts plan --issue 7',
      ]);
    });
    withCampaign({ ...files, 'staged/7/plan.md': 'new body\n' }, (dir) => {
      expect(evaluateCampaignDispatch(dir, 7)).toMatchObject({ ok: true, reasons: [] });
    });
  });

  test('drops a null entry in the manifest, names its index, and still uses the valid plan entry', () => {
    const files = {
      'config.json': { docs_governance: { enabled: true } },
      'findings-ledger.json': ledger({}),
      'staged/7/manifest.json': { issue: 7, updated_at: 'x', entries: [null, planEntry] },
      'plans/issue-7.md': '---\nsize: s\n---\nnew body\n',
      'staged/7/plan.md': 'new body\n',
    };
    const messages: string[] = [];
    const err = spyOn(console, 'error').mockImplementation((msg: unknown) => {
      messages.push(String(msg));
    });
    try {
      withCampaign(files, (dir) => {
        expect(evaluateCampaignDispatch(dir, 7)).toMatchObject({ ok: true, reasons: [] });
        expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);
      });
      messages.length = 0;
      withCampaign({ ...files, 'staged/7/plan.md': 'old body\n' }, (dir) => {
        expect(evaluateCampaignDispatch(dir, 7).reasons).toEqual([
          'the staged plan is older than its working copy: run scripts/stage-document.ts plan --issue 7',
        ]);
        expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);
      });
      messages.length = 0;
      withCampaign({ ...files, 'staged/7/manifest.json': { issue: 7, updated_at: 'x', entries: [null] } }, (dir) => {
        expect(evaluateCampaignDispatch(dir, 7).reasons).toEqual([
          'route "plan" has no staged manifest entry',
          'its working copy exists: run scripts/stage-document.ts plan --issue 7',
        ]);
        expect(messages.some((m) => m.includes('entries[0]') && m.includes('null'))).toBe(true);
      });
    } finally {
      err.mockRestore();
    }
  });
});
