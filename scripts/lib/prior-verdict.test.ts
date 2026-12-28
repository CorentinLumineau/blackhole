import { describe, expect, test } from 'bun:test';
import { detectCitations, evaluatePriorVerdicts, type PriorVerdictContext } from './prior-verdict.ts';

const ctx = (over: Partial<PriorVerdictContext> = {}): PriorVerdictContext => ({
  campaignRepo: 'Owner/plugin',
  selfIssue: 1534,
  readAdr: () => null,
  lookupIssue: () => null,
  ...over,
});

describe('detectCitations', () => {
  test('a self-citation whose repo slug differs only by case is not a citation', () => {
    expect(detectCitations("won't do: https://github.com/owner/plugin/issues/1534", 'Owner/plugin', 1534)).toEqual([]);
    expect(detectCitations("won't do: owner/PLUGIN#1534", 'Owner/plugin', 1534)).toEqual([]);
  });

  test('citations differing only by repo-slug case are deduplicated', () => {
    const found = detectCitations("won't do: #77 and owner/plugin#77", 'Owner/plugin', 1);
    expect(found).toHaveLength(1);
    expect(found[0].number).toBe(77);
  });

  test('pairs a cited reference with a verdict phrase on the same line', () => {
    const body = "Evaluate Board.\nPrior: monorepo#5522 / ADR-080 (PR monorepo#5607, non adopté pour l'instant)";
    const found = detectCitations(body, 'Owner/plugin', 1534);
    expect(found.map((c) => c.ref).sort()).toEqual(['ADR-080', 'Owner/monorepo#5522', 'Owner/monorepo#5607']);
    expect(found.every((c) => c.phrase === 'non adopté')).toBe(true);
  });

  test('a citation with no verdict phrase on its line is ignored', () => {
    expect(detectCitations('See ADR-080 for background.\nThis was not adopted by anyone.', 'Owner/plugin', 1)).toEqual([]);
  });

  test('the issue never cites itself and bare #N resolves to the campaign repo', () => {
    const found = detectCitations('#1534 and #77 were already evaluated', 'Owner/plugin', 1534);
    expect(found.map((c) => c.ref)).toEqual(['Owner/plugin#77']);
  });

  test('a repo under another owner is kept but flagged foreign, never resolved', () => {
    const found = detectCitations('evil/repo#9 is superseded', 'Owner/plugin', 1);
    expect(found).toEqual([expect.objectContaining({ ref: 'evil/repo#9', foreign: true })]);
  });

  test('a dot-only repo segment is flagged foreign, so it is never fetched', () => {
    const found = detectCitations('Owner/..#5 is superseded', 'Owner/plugin', 1);
    expect(found).toEqual([expect.objectContaining({ foreign: true })]);
  });

  test('github issue and pull URLs are citations', () => {
    const found = detectCitations("won't do: https://github.com/Owner/other/pull/12", 'Owner/plugin', 1);
    expect(found.map((c) => c.ref)).toEqual(['Owner/other#12']);
  });
});

describe('evaluatePriorVerdicts', () => {
  const adr = (status: string, reviewTrigger: string) => () => ({ status, reviewTrigger });

  test('standing accepted ADR with unevaluable triggers suggests close, triggers marked unverifiable', () => {
    const c = detectCitations('not adopted, see ADR-080', 'Owner/plugin', 1);
    const r = evaluatePriorVerdicts(c, ctx({ readAdr: adr('accepted', '"on Vercel Board leaving experimental, on claim leases exceeding 5 minutes"') }));
    expect(r.suggest_close).toBe(true);
    expect(r.candidates[0]).toMatchObject({ source: 'adr', triggers: 'unverifiable' });
    expect(r.candidates[0].review_triggers).toEqual(['on Vercel Board leaving experimental', 'on claim leases exceeding 5 minutes']);
  });

  test('a fired issue-close trigger voids the candidate', () => {
    const c = detectCitations('rejected per ADR-012', 'Owner/plugin', 1);
    const r = evaluatePriorVerdicts(c, ctx({ readAdr: adr('accepted', 'on issue-close #40'), lookupIssue: (_repo, n) => (n === 40 ? { state: 'CLOSED' } : null) }));
    expect(r.suggest_close).toBe(false);
    expect(r.candidates[0]).toMatchObject({ triggers: 'fired' });
  });

  test('a superseded ADR is no standing verdict', () => {
    const c = detectCitations('rejected per ADR-012', 'Owner/plugin', 1);
    const r = evaluatePriorVerdicts(c, ctx({ readAdr: adr('superseded', 'on release') }));
    expect(r.suggest_close).toBe(false);
  });

  test('a closed cited issue is a standing verdict; an open one is not', () => {
    const c = detectCitations('Owner/monorepo#5522 was already evaluated', 'Owner/plugin', 1);
    expect(evaluatePriorVerdicts(c, ctx({ lookupIssue: () => ({ state: 'CLOSED' }) })).suggest_close).toBe(true);
    expect(evaluatePriorVerdicts(c, ctx({ lookupIssue: () => ({ state: 'OPEN' }) })).suggest_close).toBe(false);
  });

  test('unresolvable and foreign citations never suggest close', () => {
    const c = detectCitations('evil/repo#9 and Owner/x#3 are superseded', 'Owner/plugin', 1);
    const r = evaluatePriorVerdicts(c, ctx());
    expect(r.suggest_close).toBe(false);
    expect(r.candidates.map((x) => x.resolution).sort()).toEqual(['foreign', 'unresolved']);
  });

  test('the park payload is suggestion-only: both options, gate ruling', () => {
    const c = detectCitations('not adopted, see ADR-080', 'Owner/plugin', 1534);
    const r = evaluatePriorVerdicts(c, ctx({ readAdr: adr('accepted', 'on release') }));
    expect(r.park).toMatchObject({ gate: 'ruling', refs: [1534], recommended: 'close-as-decided' });
    expect(r.park?.options.map((o) => o.label)).toEqual(['close-as-decided', 'route-normally']);
    expect(r.park?.evidence).toContain('ADR-080');
  });

  test('no candidates yields no park payload', () => {
    expect(evaluatePriorVerdicts([], ctx())).toEqual({ candidates: [], suggest_close: false, park: null });
  });
});
