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

function load(extra: Record<string, unknown>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-fx-spec-'));
  try {
    const dir = path.join(root, 'w1');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ ...base, ...extra }), 'utf-8');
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
