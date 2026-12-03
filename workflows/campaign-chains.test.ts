import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { computeWaves } from '../scripts/lib/campaign-status/queue.ts';
import { lintWaiverText } from '../scripts/lib/dispatch-waiver-lint.ts';
import { DEFAULT_RESOURCE_GATE, evaluateResourceGate } from '../scripts/lib/resource-gate.ts';

// The script is plain JavaScript with no exports: run its text as an async function body with the
// workflow hooks passed in as parameters.
const SOURCE_PATH = path.join(import.meta.dir, 'campaign-chains.js');
const SOURCE = fs.readFileSync(SOURCE_PATH, 'utf-8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...b: unknown[]) => Promise<any>;
const body = SOURCE.replace('export const meta', 'const meta');

type Call = { prompt: string; opts: Record<string, any> };
type Stubs = { agent?: (prompt: string, opts: Record<string, any>) => unknown; sliceCalls?: number[] };

const run = async (args: unknown, stubs: Stubs = {}) => {
  const calls: Call[] = [];
  const pipelineItems: unknown[][] = [];
  const logs: string[] = [];
  const agent = async (prompt: string, opts: Record<string, any>) => {
    calls.push({ prompt, opts });
    return stubs.agent ? stubs.agent(prompt, opts) : null;
  };
  const pipeline = async (items: unknown[], ...stages: ((v: unknown, o: unknown, i: number) => Promise<unknown>)[]) => {
    pipelineItems.push(items);
    return Promise.all(
      items.map(async (item, i) => {
        let prev: unknown = item;
        for (const stage of stages) prev = await stage(prev, item, i);
        return prev;
      }),
    );
  };
  const parallel = async (thunks: (() => Promise<unknown>)[]) => Promise.all(thunks.map((t) => t()));
  const fn = new AsyncFunction('agent', 'pipeline', 'parallel', 'log', 'phase', 'args', body);
  const result = await fn(agent, pipeline, parallel, (m: string) => logs.push(m), () => {}, args);
  return { result, calls, pipelineItems, logs };
};

const BASE = { campaignDir: '/r/.blackhole', pluginRoot: '/p' };
const roleOf = (c: Call) => c.opts.agentType as string;
const byRole = (calls: Call[], role: string) => calls.filter((c) => roleOf(c) === role);
const GO = { verdict: 'go', reasons: [] };

// Agent stub: dispatches on the call's label prefix.
const answer = (gate: unknown, host: unknown = GO) => (_p: string, opts: Record<string, any>) => {
  const label = String(opts.label);
  if (label.startsWith('gate')) return gate;
  if (label === 'resource gate') return host;
  if (label.startsWith('implement')) return { status: 'complete', pr_number: 7 };
  if (label.startsWith('review')) return { verdict: 'LGTM' };
  if (label.startsWith('route')) return { route: {} };
  return { status: 'complete' };
};

const FIXTURES: [string, Record<string, unknown> | null, string][] = [
  ['no route', null, 'park'],
  ['needs_clarification', { needs_clarification: true }, 'park'],
  ['needs_split', { needs_split: true }, 'park'],
  ['needs_research', { needs_research: true }, 'investigate'],
  ['needs_investigation', { needs_investigation: true }, 'investigate'],
  ['needs_analysis', { needs_analysis: true }, 'investigate'],
  ['needs_design', { needs_design: true }, 'design-concept'],
  ['needs_brainstorm', { needs_brainstorm: true }, 'design-concept'],
  ['plain', {}, 'implement'],
  ['research with design', { needs_research: true, needs_design: true }, 'investigate'],
];

describe('argument contract', () => {
  test.each([
    [undefined],
    [{ ...BASE, mode: 'bogus', issues: [] }],
    [{ mode: 'decide', pluginRoot: '/p', issues: [] }],
    [{ mode: 'decide', campaignDir: '/c', issues: [] }],
    [{ mode: 'decide', ...BASE, issues: 'x' }],
    [{ mode: 'decide', ...BASE, issues: [{ issue: 'one' }] }],
  ])('refuses %j and spawns nothing', async (args) => {
    const { result, calls } = await run(args);
    expect(typeof result.error).toBe('string');
    expect(calls).toHaveLength(0);
  });
});

describe('decide mode', () => {
  test.each(FIXTURES)('%s yields the listed outcome', async (_name, route, outcome) => {
    const stub = (_p: string, opts: Record<string, any>) => (String(opts.label).startsWith('route') ? { route } : { status: 'complete' });
    const { result } = await run({ mode: 'decide', ...BASE, issues: [{ issue: 5, route }] }, { agent: stub });
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0].outcome).toBe(outcome);
  });

  test('an unrouted issue is routed by the router agent and the route is returned for recording', async () => {
    const route = { needs_design: true };
    const stub = (_p: string, opts: Record<string, any>) => (String(opts.label).startsWith('route') ? { route } : { status: 'complete' });
    const { result, calls } = await run({ mode: 'decide', ...BASE, issues: [{ issue: 5, route: null }] }, { agent: stub });
    expect(byRole(calls, 'router')).toHaveLength(1);
    expect(result.outcomes[0].route).toEqual(route);
  });

  test('investigation runs the investigator then the planner, then re-routes, before any outcome', async () => {
    const { calls, result } = await run(
      { mode: 'decide', ...BASE, issues: [{ issue: 5, route: { needs_research: true, needs_design: true } }] },
      { agent: answer(null) },
    );
    expect(calls.map(roleOf)).toEqual(['investigator', 'planner', 'router']);
    expect(result.outcomes[0].outcome).toBe('investigate');
  });

  test('makes no gate, claim or implementer call and spawns no resource check', async () => {
    const issues = FIXTURES.map(([, route], i) => ({ issue: i + 1, route }));
    const { calls } = await run({ mode: 'decide', ...BASE, issues }, { agent: answer(null) });
    expect(calls.filter((c) => /^(gate|claim|resource)/.test(String(c.opts.label)))).toEqual([]);
    expect(byRole(calls, 'implementer')).toHaveLength(0);
  });
});

describe('every agent call is pinned', () => {
  test('agentType and model are non-empty on every call in both modes', async () => {
    const decide = await run(
      { mode: 'decide', ...BASE, issues: FIXTURES.map(([, route], i) => ({ issue: i + 1, route })) },
      { agent: answer(null) },
    );
    const dispatch = await run(
      { mode: 'dispatch', ...BASE, issues: [{ issue: 1, route: {} }, { issue: 2, route: { needs_design: true } }] },
      { agent: answer({ exit: 0 }) },
    );
    const all = [...decide.calls, ...dispatch.calls];
    expect(all.length).toBeGreaterThan(10);
    for (const c of all) {
      expect(c.opts.agentType).toBeTruthy();
      expect(c.opts.model).toBeTruthy();
    }
  });
});

describe('dispatch mode, waves and memory floor', () => {
  test('computeWaves cuts 30 independent issues into one wave of 30 and a DAG by depends_on', () => {
    const flat = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i + 1), { status: 'ready' }]));
    expect(computeWaves(flat).waves).toEqual([Array.from({ length: 30 }, (_, i) => i + 1)]);
    expect(computeWaves({ '1': { status: 'ready' }, '2': { status: 'ready', depends_on: [1] }, '3': { status: 'ready', depends_on: [2] } }).waves).toEqual([[1], [2], [3]]);
  });

  test('a 30-issue wave is one pipeline call with 30 items, none sliced', async () => {
    const wave = Array.from({ length: 30 }, (_, i) => ({ issue: i + 1, route: {} }));
    const { pipelineItems, result } = await run({ mode: 'dispatch', ...BASE, issues: wave }, { agent: answer({ exit: 0 }) });
    expect(pipelineItems).toHaveLength(1);
    expect(pipelineItems[0]).toHaveLength(30);
    expect(result.outcomes).toHaveLength(30);
  });

  test('a defer verdict waits with no gate, claim or implementer call; the stubbed verdict is the real gate verdict', async () => {
    const deferred = evaluateResourceGate({ memAvailableMb: 2499, load1: 0, nproc: 4, dState: 0 }, 3, DEFAULT_RESOURCE_GATE);
    expect(deferred.verdict).toBe('defer');
    const { result, calls } = await run(
      { mode: 'dispatch', ...BASE, issues: [{ issue: 1, route: {} }] },
      { agent: answer({ exit: 0 }, deferred) },
    );
    expect(result.waiting.reason).toContain('MemAvailable 2499MB');
    expect(result.outcomes).toEqual([]);
    expect(calls.map((c) => c.opts.label)).toEqual(['resource gate']);
  });

  test('memory at the floor does not defer and the wave is dispatched', async () => {
    const atFloor = evaluateResourceGate({ memAvailableMb: 2500, load1: 0, nproc: 4, dState: 0 }, 1, DEFAULT_RESOURCE_GATE);
    expect(atFloor.verdict).not.toBe('defer');
    const { result } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 1, route: {} }] }, { agent: answer({ exit: 0 }, atFloor) });
    expect(result.waiting).toBeUndefined();
    expect(result.outcomes[0].outcome).toBe('implement');
  });

  test('a null resource return waits', async () => {
    const { result, calls } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 1, route: {} }] }, { agent: answer({ exit: 0 }, null) });
    expect(result.waiting).toBeDefined();
    expect(calls).toHaveLength(1);
  });

  test('an unavailable verdict does not wait', async () => {
    const { result } = await run(
      { mode: 'dispatch', ...BASE, issues: [{ issue: 1, route: {} }] },
      { agent: answer({ exit: 0 }, { verdict: 'unavailable', reasons: ['no sample'] }) },
    );
    expect(result.waiting).toBeUndefined();
  });
});

describe('the workflow cannot waive a gate', () => {
  test('exit 0 runs claim, implementer and reviewer in order and returns the PR', async () => {
    const { result, calls } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 9, route: {} }] }, { agent: answer({ exit: 0 }) });
    expect(calls.map((c) => String(c.opts.label).split(' ')[0])).toEqual(['resource', 'gate', 'claim', 'implement', 'review']);
    expect(result.outcomes[0]).toMatchObject({ issue: 9, outcome: 'implement', gate_exit: 0, pr_number: 7 });
  });

  test('reviewer findings reach the implement outcome', async () => {
    const findings = [{ vcode: 'V-TEST-01', severity: 'BLOCK' }];
    const agent = (p: string, opts: Record<string, any>) =>
      String(opts.label).startsWith('review') ? { verdict: 'changes', findings } : answer({ exit: 0 })(p, opts);
    const { result } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 9, route: {} }] }, { agent });
    expect(result.outcomes[0].review).toEqual({ verdict: 'changes', findings });
  });

  test.each([
    ['exit 1', { exit: 1 }],
    ['exit 2', { exit: 2 }],
    ['null', null],
    ['empty object', {}],
    ['string zero', { exit: '0' }],
    ['fraction', { exit: 0.5 }],
    ['negative zero string', { exit: '-0' }],
  ])('gate result %s parks and never reaches claim or implementer', async (_n, gate) => {
    const { result, calls } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 9, route: {} }] }, { agent: answer(gate) });
    expect(result.outcomes[0].outcome).toBe('park');
    expect(calls.filter((c) => /^(claim|implement|review)/.test(String(c.opts.label)))).toEqual([]);
  });

  test.each([{ exit: 1 }, null, {}, { exit: '0' }, { exit: 0.5 }, { exit: 2 }])(
    'a design flag with gate result %j stages the concept and never reaches an implementer',
    async (gate) => {
      const { result, calls } = await run(
        { mode: 'dispatch', ...BASE, issues: [{ issue: 9, route: { needs_design: true } }] },
        { agent: answer(gate) },
      );
      expect(result.outcomes[0].outcome).toBe('design-concept');
      expect(byRole(calls, 'implementer')).toHaveLength(0);
    },
  );

  test('a design flag with gate exit 0 is implemented', async () => {
    const { result } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 9, route: { needs_brainstorm: true } }] }, { agent: answer({ exit: 0 }) });
    expect(result.outcomes[0].outcome).toBe('implement');
  });

  test('park and investigate routes never reach the gate in dispatch mode', async () => {
    const { calls } = await run(
      { mode: 'dispatch', ...BASE, issues: [{ issue: 1, route: { needs_split: true } }, { issue: 2, route: { needs_research: true } }, { issue: 3, route: null }] },
      { agent: answer({ exit: 0 }) },
    );
    expect(calls.map((c) => c.opts.label)).toEqual(['resource gate']);
  });

  test('an implementer that returns no PR is parked, never reported as implemented', async () => {
    const stub = (p: string, o: Record<string, any>) => (String(o.label).startsWith('implement') ? null : answer({ exit: 0 })(p, o));
    const { result } = await run({ mode: 'dispatch', ...BASE, issues: [{ issue: 9, route: {} }] }, { agent: stub });
    expect(result.outcomes[0].outcome).toBe('park');
  });

  test('the workflow text passes the waiver lint', () => {
    expect(lintWaiverText(SOURCE)).toEqual([]);
  });
});
