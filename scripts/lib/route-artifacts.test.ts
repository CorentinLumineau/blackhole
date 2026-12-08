import { describe, expect, test } from 'bun:test';
import type { Manifest } from './carry-staged-artifacts.ts';
import { checkRouteArtifacts, collectDocCarry, dispatchGaps, dispatchVerdict, latestRoute, planGateVerdict, promisedRoutes } from './route-artifacts.ts';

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
