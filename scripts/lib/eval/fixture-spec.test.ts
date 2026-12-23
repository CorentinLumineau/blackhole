import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadWorkerSpec, workerSpecHash } from './fixture-spec.ts';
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
