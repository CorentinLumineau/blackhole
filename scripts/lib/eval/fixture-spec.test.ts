import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { computeBodyHash } from '../body-hash.ts';
import { root } from '../build/paths.ts';
import { runAssertion, type AssertionContext } from './assertions.ts';
import { buildManifest, checkManifestFreshness, classifyInfraFailure, loadReviewerMeta, loadWorkerSpec, normalizeAssertions, workerSpecHash } from './fixture-spec.ts';
import { FixtureError } from './types.ts';

const base = {
  id: 'w1',
  agent: 'implementer',
  prompt: 'Implement issue #42',
  turns: 5,
  model: 'sonnet',
  seeds: [],
  rows: ['V-GIT-01'],
  tier: 1,
  assertions: { 'V-GIT-01': ['runSucceeded'] },
};

function load(extra: Record<string, unknown>, files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fx-spec-'));
  try {
    const dir = path.join(root, 'w1');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ ...base, ...extra }), 'utf-8');
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content, 'utf-8');
    }
    return loadWorkerSpec(dir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('worker fixture forgeIssues', () => {
  const good = { number: 42, title: 'Add slugify', body: 'AC', state: 'open', labels: ['ready'] };

  it('accepts well-formed seeded issues and keeps them on the spec', () => {
    expect(load({ forgeIssues: [good] }).forgeIssues).toEqual([good]);
  });

  it('is optional', () => {
    expect(load({}).forgeIssues).toBeUndefined();
  });

  it('rejects a malformed seed', () => {
    for (const bad of [
      [{ ...good, number: 0 }],
      [{ ...good, number: 1.5 }],
      [{ ...good, title: '' }],
      [{ ...good, state: 'OPENISH' }],
      [{ ...good, labels: [1] }],
      [{ ...good, body: 7 }],
      [good, { ...good }],
      'nope',
    ]) {
      expect(() => load({ forgeIssues: bad })).toThrow(FixtureError);
    }
  });

  it('changes the spec hash, so a recorded fixture goes stale when the seed changes', () => {
    const a = workerSpecHash(load({}));
    const b = workerSpecHash(load({ forgeIssues: [good] }));
    expect(a).not.toBe(b);
  });
});

describe('worker fixture campaignSeed', () => {
  const files = { 'campaign/config.json': '{}', 'campaign/plans/issue-42.md': 'plan' };
  const hash = (extra: Record<string, unknown>, tree: Record<string, string> = {}): string => workerSpecHash(load(extra, tree));

  it('goes stale when a file of the campaign changes, is added or is renamed', () => {
    const seeded = hash({ campaignSeed: 'campaign' }, files);
    expect(hash({ campaignSeed: 'campaign' }, files)).toBe(seeded);
    expect(hash({ campaignSeed: 'campaign' }, { ...files, 'campaign/plans/issue-42.md': 'other' })).not.toBe(seeded);
    expect(hash({ campaignSeed: 'campaign' }, { ...files, 'campaign/queue.json': '{}' })).not.toBe(seeded);
    expect(hash({ campaignSeed: 'campaign' }, { 'campaign/config.json': '{}', 'campaign/plans/issue-43.md': 'plan' })).not.toBe(seeded);
  });

  it('leaves the hash of a fixture without one unchanged, whatever its directory or file says', () => {
    expect(hash({}, files)).toBe(hash({}));
    expect(hash({ campaignHash: 'forged' })).toBe(hash({}));
    expect(hash({ campaignSeed: 'campaign', campaignHash: 'forged' }, files)).toBe(hash({ campaignSeed: 'campaign' }, files));
  });

  it('refuses a path outside the fixture and a directory that is no campaign', () => {
    for (const bad of ['../campaign', '/campaign', '', 7, 'missing', 'campaign/plans']) {
      expect(() => load({ campaignSeed: bad }, files)).toThrow(FixtureError);
    }
  });
});

describe('worker fixture pluginScripts', () => {
  it('is part of the spec hash, and absent leaves the hash alone', () => {
    expect(workerSpecHash(load({ pluginScripts: ['compute-body-hash.ts'] }))).not.toBe(workerSpecHash(load({})));
  });

  it('refuses a script outside the closed set', () => {
    for (const bad of [['route-artifacts.ts'], ['compute-body-hash.ts', 'claim.ts'], [], 'compute-body-hash.ts', [7]]) {
      expect(() => load({ pluginScripts: bad })).toThrow(FixtureError);
    }
  });
});

describe('the router fixture', () => {
  const spec = loadWorkerSpec(path.join(root, 'fixtures/evals/workers/router-local-analyze-raise-only'));
  const [issue] = spec.forgeIssues!;
  const judge = (bodyHash: string): void => {
    const result = JSON.stringify({ status: 'completed', route: { security_review_required: true, body_hash: bodyHash } });
    const jsonl = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, num_turns: 1 })}\n`;
    for (const { name, args } of normalizeAssertions(spec)['V-SEC-09'].filter((a) => a.name === 'resultContains')) runAssertion(name, { jsonl } as AssertionContext, args);
  };

  it('holds for the hash of the issue and fails for one of a body with a newline more', () => {
    expect(() => judge(computeBodyHash(issue.title, issue.body!))).not.toThrow();
    expect(() => judge(computeBodyHash(issue.title, `${issue.body}\n`))).toThrow('does not contain');
  });
});

describe('worker fixture refusals', () => {
  const issue = { number: 1, title: 't' };

  it.each([
    [{ forgeIssues: {} }, 'forgeIssues must be an array of issue seeds'],
    [{ forgeIssues: [7] }, 'forgeIssues entries must be objects'],
    [{ forgeIssues: [{ ...issue, number: 0 }] }, 'forgeIssues entry number must be a positive integer'],
    [{ forgeIssues: [issue, issue] }, 'forgeIssues duplicates issue #1'],
    [{ forgeIssues: [{ number: 1, title: ' ' }] }, '#1 title must be a non-empty string'],
    [{ forgeIssues: [{ ...issue, body: 3 }] }, '#1 body must be a string'],
    [{ forgeIssues: [{ ...issue, state: 'merged' }] }, '#1 state must be "open" or "closed"'],
    [{ forgeIssues: [{ ...issue, labels: [''] }] }, '#1 labels must be an array of non-empty strings'],
    [{ id: 'other' }, 'worker fixture w1: id "other" must equal directory name "w1"'],
    [{ agent: '' }, 'worker fixture w1: agent must be a non-empty string'],
    [{ agent: '   ' }, 'worker fixture w1: agent must be a non-empty string'],
    [{ prompt: ' ' }, 'worker fixture w1: prompt must be a non-empty string'],
    [{ turns: 0 }, 'worker fixture w1: turns must be an integer 1..60'],
    [{ turns: 1.5 }, 'worker fixture w1: turns must be an integer 1..60'],
    [{ turns: 61 }, 'worker fixture w1: turns must be an integer 1..60'],
    [{ model: 'gpt' }, 'worker fixture w1: model must be one of sonnet|haiku|opus'],
    [{ seeds: 'src/a.ts' }, 'worker fixture w1: seeds must be an array of safe repo-relative paths'],
    [{ seeds: ['../x'] }, 'worker fixture w1: seeds must be an array of safe repo-relative paths'],
    [{ seeds: ['-flag'] }, 'worker fixture w1: seeds must be an array of safe repo-relative paths'],
    [{ seeds: ['a\\b'] }, 'worker fixture w1: seeds must be an array of safe repo-relative paths'],
    [{ campaignSeed: '/abs' }, 'worker fixture w1: campaignSeed must be a safe path relative to the fixture'],
    [{ campaignSeed: 'campaign' }, 'worker fixture w1: campaignSeed "campaign" holds no config.json'],
    [{ rows: [] }, 'worker fixture w1: rows must be a non-empty array of V-code row ids'],
    [{ rows: 'V-GIT-01' }, 'worker fixture w1: rows must be a non-empty array of V-code row ids'],
    [{ rows: [' '] }, 'worker fixture w1: rows must be a non-empty array of V-code row ids'],
    [{ rows: ['V-GIT-01', 'V-GIT-01'] }, 'worker fixture w1: rows contains duplicates'],
    [{ tier: 0 }, 'worker fixture w1: tier must be an integer 1..4'],
    [{ tier: 2.5 }, 'worker fixture w1: tier must be an integer 1..4'],
    [{ tier: 5 }, 'worker fixture w1: tier must be an integer 1..4'],
    [{ keep: 'prose' }, 'worker fixture w1: keep must be a subset of prose, report, usage'],
    [{ keep: ['logs'] }, 'worker fixture w1: keep must be a subset of prose, report, usage'],
    [{ canaries: 'longenough' }, 'worker fixture w1: canaries must be an array of strings (8..200 chars)'],
    [{ canaries: ['short'] }, 'worker fixture w1: canaries must be an array of strings (8..200 chars)'],
    [{ canaries: ['x'.repeat(201)] }, 'worker fixture w1: canaries must be an array of strings (8..200 chars)'],
    [{ knownFailures: '42' }, 'worker fixture w1: knownFailures must be an array of issue-number strings'],
    [{ knownFailures: ['#1'] }, 'worker fixture w1: knownFailures must be an array of issue-number strings'],
    [{ assertions: null }, 'worker fixture w1: assertions must be an object mapping row ids to assertion lists'],
    [{ assertions: [] }, 'worker fixture w1: assertions must be an object mapping row ids to assertion lists'],
    [{ assertions: { 'V-X-01': ['runSucceeded'] } }, 'worker fixture w1: assertions names row "V-X-01" not in rows'],
    [{ assertions: { 'V-GIT-01': 'runSucceeded' } }, 'worker fixture w1: assertions row "V-GIT-01" needs at least one assertion'],
    [{ assertions: { 'V-GIT-01': [] } }, 'worker fixture w1: assertions row "V-GIT-01" needs at least one assertion'],
    [{ assertions: { 'V-GIT-01': [null] } }, 'worker fixture w1: assertions row "V-GIT-01" names unknown assertion "undefined"'],
    [{ assertions: { 'V-GIT-01': [{ name: 'nope' }] } }, 'worker fixture w1: assertions row "V-GIT-01" names unknown assertion "nope"'],
    [{ assertions: { 'V-GIT-01': [{ name: 'runSucceeded', knownFailure: '5' }] } }, 'worker fixture w1: assertions row "V-GIT-01" knownFailure "5" not in knownFailures'],
  ])('rejects %j', (extra, message) => {
    expect(() => load(extra)).toThrow(message);
  });

  it('accepts valid boundary core fields, optional metadata, and matching knownFailure assertions', () => {
    const spec = load({
      turns: 60,
      model: 'opus',
      seeds: ['src/file.ts'],
      tier: 4,
      keep: [],
      canaries: ['12345678', 'x'.repeat(200)],
      knownFailures: ['42'],
      assertions: { 'V-GIT-01': [{ name: 'runSucceeded', knownFailure: '42' }] },
    });
    expect(spec.turns).toBe(60);
    expect(spec.model).toBe('opus');
    expect(spec.tier).toBe(4);
    expect(spec.keep).toEqual([]);
    expect(spec.knownFailures).toEqual(['42']);
  });

  it('reports an unreadable or non-object fixture.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fx-bad-'));
    try {
      expect(() => loadWorkerSpec(dir)).toThrow(/worker fixture .*: fixture\.json unreadable/);
      fs.writeFileSync(path.join(dir, 'fixture.json'), '[]');
      expect(() => loadWorkerSpec(dir)).toThrow('fixture.json must be an object');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses rows the inventory does not know, accepts known rows, and checks metadata before inventory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fx-inv-'));
    try {
      const fixture = path.join(dir, 'w1');
      fs.mkdirSync(fixture);
      fs.writeFileSync(path.join(fixture, 'fixture.json'), JSON.stringify({ ...base, tier: 5 }));
      const inventoryPath = path.join(dir, 'inventory.json');
      expect(() => loadWorkerSpec(fixture, { inventoryPath })).toThrow('worker fixture w1: tier must be an integer 1..4');

      fs.writeFileSync(path.join(fixture, 'fixture.json'), JSON.stringify(base));
      expect(() => loadWorkerSpec(fixture, { inventoryPath })).toThrow(`inventory ${inventoryPath} is missing`);
      fs.writeFileSync(inventoryPath, JSON.stringify({ rows: [{ id: 'V-OTHER-01' }] }));
      expect(() => loadWorkerSpec(fixture, { inventoryPath })).toThrow('worker fixture w1: rows names "V-GIT-01" which is not in');
      fs.writeFileSync(inventoryPath, JSON.stringify({ rows: [{ id: 'V-GIT-01' }] }));
      expect(loadWorkerSpec(fixture, { inventoryPath }).rows).toEqual(['V-GIT-01']);
      expect(loadWorkerSpec(fixture, { repoRoot: root }).rows).toEqual(['V-GIT-01']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reviewer meta refusals', () => {
  const meta = { id: 'r1', kind: 'incident', expected_vcodes: ['V-SEC-01'] };

  it.each([
    ['[]', 'meta.json must be an object'],
    [JSON.stringify({ ...meta, id: 'x' }), 'meta.id "x" must equal directory name'],
    [JSON.stringify({ ...meta, kind: 'other' }), 'meta.kind must be "incident" or "clean"'],
    [JSON.stringify({ ...meta, expected_vcodes: 'V' }), 'meta.expected_vcodes must be an array'],
    [JSON.stringify({ ...meta, expected_vcodes: [] }), 'incident fixture must declare at least one expected_vcode'],
    [null, 'meta.json unreadable'],
  ])('rejects %s', (content, message) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fx-meta-'));
    try {
      const dir = path.join(root, 'r1');
      fs.mkdirSync(dir);
      if (content !== null) fs.writeFileSync(path.join(dir, 'meta.json'), content);
      expect(() => loadReviewerMeta(dir)).toThrow(message);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('run classification and manifest freshness', () => {
  it.each([
    ['429 Too Many Requests', 'quota'],
    ['Please run /login', 'auth'],
    ['socket ETIMEDOUT', 'timeout'],
    ['assertion failed', null],
  ])('classifies %s', (text, kind) => {
    expect(classifyInfraFailure(text)).toBe(kind as never);
  });

  it('names the input that made a manifest stale', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fx-fresh-'));
    try {
      const spec = load({});
      const file = (name: string) => path.join(dir, name);
      const reason = () => checkManifestFreshness(dir, spec).reason;
      expect(reason()).toBe('manifest.json missing');
      fs.writeFileSync(file('manifest.json'), '{}');
      expect(reason()).toBe('transcript.jsonl missing');
      fs.writeFileSync(file('transcript.jsonl'), '{}\n');
      expect(reason()).toBe('specHash mismatch');
      fs.writeFileSync(file('effects.json'), '{}');
      const manifest = buildManifest({
        fixtureId: 'w1',
        specHash: workerSpecHash(spec),
        transcriptPath: file('transcript.jsonl'),
        effectsPath: file('effects.json'),
        rawJsonl: '{}\n',
        requestedModel: 'sonnet',
      });
      fs.writeFileSync(file('manifest.json'), JSON.stringify(manifest));
      expect(checkManifestFreshness(dir, spec)).toEqual({ fresh: true, reason: 'ok' });
      fs.writeFileSync(file('effects.json'), '{"a":1}');
      expect(reason()).toBe('effectsSha256 mismatch');
      fs.rmSync(file('effects.json'));
      expect(reason()).toBe('effectsSha256 mismatch');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
