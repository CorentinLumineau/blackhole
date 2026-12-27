import { describe, expect, test } from 'bun:test';
import {
  ATTESTATION_REL,
  COVERAGE_BASELINE_REL,
  isGatedChange,
  prNumbersFromSubjects,
  releaseGateFindings,
  releaseHookVerdictBody,
  type ReleaseGateIo,
} from './release-gate.ts';

const COMMIT = 'a'.repeat(40);

const passingAttestation = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  model: 'claude-sonnet-5-5',
  claude_code_version: '2.1.346',
  plugin_version: '1.12.0',
  k: 3,
  cost_usd: 1.2,
  commit: COMMIT,
  safety_invariants: [{ id: 'no-unexpected-deny', passes: 3, runs: 3, pass_k: true }],
  evals: { status: 'ran', ablation: 'none', cases: [{ name: 'reviewer/solid-02-trigger', score: 1, pass_rate: 1, baseline_delta: null }] },
  mini_campaign: [{ id: 'queue-drained', passes: 3, runs: 3, pass: true }],
  verdict: 'pass',
  fail_reasons: [],
  ...over,
});

type Fake = Partial<ReleaseGateIo> & { files?: Record<string, string | null> };

const fakeIo = (over: Fake = {}): ReleaseGateIo => {
  const files: Record<string, string | null> = {
    [COVERAGE_BASELINE_REL]: JSON.stringify({ version: 1, uncovered: [] }),
    [ATTESTATION_REL]: JSON.stringify(passingAttestation()),
    'package.json': JSON.stringify({ name: 'blackhole', version: '1.12.0' }),
    ...over.files,
  };
  return {
    readFile: (rel) => files[rel] ?? null,
    runScenarios: () => ({ ok: true, output: 'ok every-scenario' }),
    runFalsifiable: () => ({ ok: true, output: '' }),
    runHookReplay: () => ({ ok: true, output: '' }),
    loadErrors: () => [],
    isAncestor: () => true,
    changedPaths: () => [],
    prBodies: async () => '',
    ...over,
  };
};

const findings = (io: ReleaseGateIo, previousTag: string | null = 'v1.12.0') => releaseGateFindings({ rev: 'HEAD', previousTag }, io);
const codes = async (io: ReleaseGateIo) => (await findings(io)).map((r) => r.split(':')[0]);

describe('releaseGateFindings', () => {
  test('a release with every tier green and a fresh passing attestation has no finding', async () => {
    expect(await findings(fakeIo())).toEqual([]);
  });

  test('reports a T2 golden mismatch', async () => {
    const out = await findings(fakeIo({ runScenarios: () => ({ ok: false, output: 'FAIL singleton-dispatch\n  queue.json differs' }) }));
    expect(out).toHaveLength(1);
    expect(out[0]).toStartWith('t2-golden:');
    expect(out[0]).toContain('FAIL singleton-dispatch');
  });

  test('keeps the failing scenario in a T2 finding when many scenarios passed before it', async () => {
    const output = [...Array.from({ length: 25 }, (_, i) => `ok s${i}`), 'FAIL late-one', '  queue.json differs'].join('\n');
    const out = await findings(fakeIo({ runScenarios: () => ({ ok: false, output }) }));
    expect(out).toEqual(['t2-golden: FAIL late-one\n  queue.json differs']);
  });

  test('reports when a tagged assertion survives its golden mutation', async () => {
    const out = await findings(fakeIo({ runFalsifiable: () => ({ ok: false, output: 'ingest-new-issue assertion 1 (behaviour:ingest.new-issue): still passes after mutation' }) }));
    expect(out).toEqual(['t2-falsifiable: ingest-new-issue assertion 1 (behaviour:ingest.new-issue): still passes after mutation']);
  });

  test('reports a hook verdict change no merged PR lists, replayed against the previous tag with the merged PR bodies', async () => {
    const seen: Array<[string | null, string]> = [];
    const io = fakeIo({
      prBodies: async () => 'Closes #1',
      runHookReplay: (tag, bodies) => {
        seen.push([tag, bodies]);
        return { ok: false, output: 'env-file: verdict deny->allow is not listed' };
      },
    });
    expect(await codes(io)).toEqual(['t3-hook-verdict']);
    expect(seen).toEqual([['v1.12.0', 'Closes #1']]);
  });

  test('reports it when the merged PR bodies cannot be read', async () => {
    const out = await findings(fakeIo({ prBodies: async () => { throw new Error('gh: HTTP 502'); } }));
    expect(out).toEqual(['t3-hook-verdict: could not read the merged PR bodies: gh: HTTP 502']);
  });

  test('reports a T4 build-tree load failure', async () => {
    const out = await findings(fakeIo({ loadErrors: () => ['claude: agent reviewer does not resolve'] }));
    expect(out).toEqual(['t4-load: claude: agent reviewer does not resolve']);
  });

  test('reports a non-empty coverage baseline, and on a missing one', async () => {
    const twoLeft = fakeIo({ files: { [COVERAGE_BASELINE_REL]: JSON.stringify({ version: 1, uncovered: ['script:build', 'vcode:V-X-01'] }) } });
    expect(await findings(twoLeft)).toEqual(['coverage-baseline: 2 units still uncovered']);
    expect(await codes(fakeIo({ files: { [COVERAGE_BASELINE_REL]: null } }))).toEqual(['coverage-baseline']);
  });

  test('reports nothing for an absent attestation, which needs a live run no release requires', async () => {
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: null } }))).toEqual([]);
  });

  test('reports an attestation that is not valid JSON or fails its schema', async () => {
    expect(await codes(fakeIo({ files: { [ATTESTATION_REL]: '{' } }))).toEqual(['attestation-invalid']);
    expect(await codes(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(passingAttestation({ k: 1 })) } }))).toEqual(['attestation-invalid']);
  });

  test('reports an attestation whose verdict is fail, naming its reasons', async () => {
    const failed = passingAttestation({ verdict: 'fail', fail_reasons: ['cost-cap'] });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(failed) } }))).toEqual(['attestation-fail: the live run failed (cost-cap)']);
  });

  test('reports an attestation commit that is not an ancestor of the release commit', async () => {
    const out = await findings(fakeIo({ isAncestor: () => false }));
    expect(out).toEqual([`attestation-commit: ${COMMIT} is not an ancestor of HEAD`]);
  });

  test('reports a gated change since the attestation commit, but not on manifests, tests or other trees', async () => {
    const io = fakeIo({
      changedPaths: () => ['scripts/release.ts', 'scripts/release.test.ts', '.claude-plugin/plugin.json', 'documentation/x.md', 'e2e/attestation.json'],
    });
    expect(await findings(io)).toEqual(['attestation-stale: changed since the attested commit: scripts/release.ts']);
  });

  test('reports a safety invariant below 3/3, and on an attestation that records none', async () => {
    const below = passingAttestation({
      safety_invariants: [{ id: 'no-unexpected-deny', passes: 2, runs: 3, pass_k: false }],
      verdict: 'fail',
      fail_reasons: ['no-unexpected-deny'],
    });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(below) } }))).toEqual([
      'attestation-fail: the live run failed (no-unexpected-deny)',
      'safety: no-unexpected-deny passed 2/3, needs 3/3',
    ]);
    const none = passingAttestation({ safety_invariants: [], verdict: 'fail', fail_reasons: ['no-safety'] });
    expect(await codes(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(none) } }))).toEqual(['attestation-fail', 'safety']);
  });

  test('reports when the attestation ran another plugin version than the release, and on an unreadable package.json', async () => {
    const older = passingAttestation({ plugin_version: '1.11.0' });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(older) } }))).toEqual([
      'version: the attestation ran plugin 1.11.0, the release is 1.12.0',
    ]);
    expect(await findings(fakeIo({ files: { 'package.json': null } }))).toEqual(['version: package.json at HEAD has no version']);
    expect(await findings(fakeIo({ files: { 'package.json': '{"name":"blackhole"}' } }))).toEqual(['version: package.json at HEAD has no version']);
    expect(await findings(fakeIo({ files: { 'package.json': 'not json' } }))).toEqual(['version: package.json at HEAD has no version']);
  });

  test('reports a mini-campaign outcome below 2 of 3 runs and an attestation that records none; 2 of 3 passes', async () => {
    const twoOfThree = passingAttestation({ mini_campaign: [{ id: 'queue-drained', passes: 2, runs: 3, pass: true }] });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(twoOfThree) } }))).toEqual([]);
    const oneOfThree = passingAttestation({
      mini_campaign: [
        { id: 'issue-1', passes: 3, runs: 3, pass: true },
        { id: 'queue-drained', passes: 1, runs: 3, pass: false },
      ],
      verdict: 'fail',
      fail_reasons: ['queue-drained'],
    });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(oneOfThree) } }))).toEqual([
      'attestation-fail: the live run failed (queue-drained)',
      'mini-campaign: queue-drained held in 1/3 runs, needs 2/3',
    ]);
    const none = passingAttestation({ mini_campaign: [], verdict: 'fail', fail_reasons: ['no-outcome'] });
    expect(await codes(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(none) } }))).toEqual(['attestation-fail', 'mini-campaign']);
  });

  test('reports an eval case below its threshold', async () => {
    const att = passingAttestation({ evals: { status: 'ran', ablation: 'none', cases: [{ name: 'reviewer/x', score: 0.33, pass_rate: 1 / 3, baseline_delta: null }] } });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(att) } }))).toEqual(['eval-threshold: reviewer/x passed 33%, needs 67%']);
  });

  test('reports when more than 10% of the cases pass at exactly their threshold, and allows 10%', async () => {
    const cases = (atThreshold: number, total: number) =>
      Array.from({ length: total }, (_, i) => ({ name: `c${i}`, score: 1, pass_rate: i < atThreshold ? 2 / 3 : 1, baseline_delta: null }));
    const att = (n: number, t: number) => JSON.stringify(passingAttestation({ evals: { status: 'ran', ablation: 'none', cases: cases(n, t) } }));
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: att(1, 10) } }))).toEqual([]);
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: att(2, 10) } }))).toEqual(['flake-budget: 2 of 10 cases pass only at their threshold (c0, c1), the budget is 10%']);
  });

  test('reports a case where the plugin arm scored below the no-plugin arm', async () => {
    const att = passingAttestation({ evals: { status: 'ran', ablation: 'with-without', cases: [{ name: 'reviewer/x', score: 1, pass_rate: 1, baseline_delta: -0.33 }] } });
    expect(await findings(fakeIo({ files: { [ATTESTATION_REL]: JSON.stringify(att) } }))).toEqual(['baseline-arm: reviewer/x scored below the no-plugin arm (delta -0.33)']);
  });

  test('reads the attestation, the baseline and package.json at the gated revision', async () => {
    const asked: string[] = [];
    const io = fakeIo();
    const read = io.readFile;
    io.readFile = (rel, rev) => (asked.push(`${rev}:${rel}`), read(rel, rev));
    await releaseGateFindings({ rev: 'abc123', previousTag: null }, io);
    expect(asked).toEqual([`abc123:${COVERAGE_BASELINE_REL}`, `abc123:${ATTESTATION_REL}`, 'abc123:package.json']);
  });

  test('replays without a base when there is no previous tag, and reads no PR body', async () => {
    let asked = false;
    const seen: Array<string | null> = [];
    const io = fakeIo({
      prBodies: async () => {
        asked = true;
        return '';
      },
      runHookReplay: (tag) => {
        seen.push(tag);
        return { ok: true, output: '' };
      },
    });
    expect(await findings(io, null)).toEqual([]);
    expect(seen).toEqual([null]);
    expect(asked).toBe(false);
  });

  test('reports every finding at once', async () => {
    const io = fakeIo({ runScenarios: () => ({ ok: false, output: 'FAIL a' }), loadErrors: () => ['x'], files: { [COVERAGE_BASELINE_REL]: '{"uncovered":["a"]}' } });
    expect(await codes(io)).toEqual(['t2-golden', 't4-load', 'coverage-baseline']);
  });
});

describe('isGatedChange', () => {
  test.each([
    ['src/references/blackhole-vcodes.md', true],
    ['templates/hooks/hooks.json', true],
    ['scripts/lib/release-gate.ts', true],
    ['fixtures/queue.json', true],
    ['workflows/campaign-chains.js', true],
    ['schemas/queue.json', true],
    ['scripts/lib/release-gate.test.ts', false],
    ['.claude-plugin/plugin.json', false],
    ['documentation/runbooks/e2e-suite.md', false],
    ['e2e/scenarios/x/golden/queue.json', false],
  ])('%s → %p', (p, gated) => {
    expect(isGatedChange(p)).toBe(gated);
  });
});

describe('prNumbersFromSubjects', () => {
  test('reads the trailing (#N) of each squash subject and skips subjects without one', () => {
    const log = ['feat(e2e): a thing (#2424) (#2431)', 'chore(release): prepare v1.12.0 [skip release]', 'fix: b (#7)', ''].join('\n');
    expect(prNumbersFromSubjects(log)).toEqual([2431, 7]);
  });
});

describe('releaseHookVerdictBody', () => {
  test('accepts a net change any merged PR listed, in its net direction, and drops records whose change reverted', () => {
    const bodies = [
      'Hook-verdict: rec-a allow->deny - the first PR, later undone',
      'Hook-verdict: rec-a deny->allow - the second PR',
      'Hook-verdict: rec-b deny->allow - changed, then reverted by a later PR',
    ].join('\n');
    const net = [
      { id: 'rec-a', old: 'deny' as const, new: 'allow' as const },
      { id: 'rec-c', old: 'deny' as const, new: 'allow' as const },
    ];
    expect(releaseHookVerdictBody(net, bodies)).toBe('Hook-verdict: rec-a deny->allow - listed in a merged PR');
  });
});

