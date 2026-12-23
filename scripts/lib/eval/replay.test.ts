import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { INVENTORY_JSON_PATH } from './enforcement-inventory.ts';
import { replayAll, replayReviewerFixture, replayWorkerFixture } from './replay.ts';

let repo: string;
const write = (rel: string, data: unknown): void => {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};
const transcript = (result: unknown, isError = false): string =>
  `${JSON.stringify({ type: 'result', subtype: 'success', is_error: isError, result })}\n`;

const worker = (assertions: unknown[], extra: Record<string, unknown> = {}): string => {
  write('evals/workers/w1/fixture.json', {
    id: 'w1', agent: 'implementer', prompt: 'p', turns: 1, model: 'haiku', seeds: [], tier: 1,
    rows: ['V-GIT-01'], assertions: { 'V-GIT-01': assertions }, ...extra,
  });
  return path.join(repo, 'evals/workers/w1');
};

const reviewer = (group: string, id: string, kind: string, severity: string | null): string => {
  write(`evals/${group}/${id}/meta.json`, { id, kind, expected_vcodes: kind === 'clean' ? [] : ['V-SEC-01'], provenance: 'p' });
  const findings = severity ? [{ vcode: 'V-SEC-01', severity, file: 'a', line: 1, summary: 's' }] : [];
  write(`evals/${group}/${id}/transcript.jsonl`, transcript(JSON.stringify({ status: 'complete', findings })));
  return path.join(repo, `evals/${group}/${id}`);
};

beforeEach(() => {
  repo = makeTempDir('bh-replay');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('replayWorkerFixture', () => {
  it('separates passing, known, failing and erroring assertions', () => {
    const dir = worker(
      ['runSucceeded', { name: 'runSucceeded', knownFailure: '12' }, 'noCommitEver'],
      { knownFailures: ['12'], provenance: 'seeded' },
    );
    write('evals/workers/w1/transcript.jsonl', transcript('ok'));
    const res = replayWorkerFixture(dir);
    expect(res.results.map((r) => r.status)).toEqual(['pass', 'fail', 'fail']);
    expect(res.results[1].message).toBe('knownFailure #12: assertion unexpectedly passed — remove the knownFailure marker');
    expect(res).toMatchObject({ pass: false, provenance: 'seeded' });
    expect(res.applied.map((a) => a.name)).toEqual(['runSucceeded', 'runSucceeded', 'noCommitEver']);
  });

  it('passes on an expected known failure, reading effects.json', () => {
    const dir = worker([{ name: 'runSucceeded', knownFailure: '12' }], { knownFailures: ['12'] });
    write('evals/workers/w1/transcript.jsonl', transcript('boom', true));
    write('evals/workers/w1/effects.json', {});
    expect(replayWorkerFixture(dir)).toMatchObject({ pass: true, results: [{ status: 'known' }] });
  });

  it('refuses a declared row without assertions and a missing transcript', () => {
    const dir = worker(['runSucceeded'], { rows: ['V-GIT-01', 'V-GIT-02'] });
    expect(() => replayWorkerFixture(dir)).toThrow('row "V-GIT-02" has no mapped assertions');
    expect(() => replayWorkerFixture(worker(['runSucceeded']))).toThrow('fixture w1: transcript.jsonl is missing');
  });
});

describe('replayReviewerFixture', () => {
  it('uses the inventory severity as the floor', () => {
    const dir = reviewer('incidents', 'r1', 'incident', 'WARN');
    write(INVENTORY_JSON_PATH, { rows: [{ id: 'V-SEC-01', severity: 'BLOCK' }] });
    expect(replayReviewerFixture(dir, { repoRoot: repo })).toMatchObject({
      pass: false,
      missing: [],
      underSeverity: ['V-SEC-01 (expected >= BLOCK, got WARN)'],
      provenance: 'p',
    });
    expect(replayReviewerFixture(dir)).toMatchObject({ pass: true });
  });

  it('reports an unreadable transcript as a failed replay', () => {
    const dir = reviewer('incidents', 'r1', 'incident', 'BLOCK');
    fs.rmSync(path.join(dir, 'transcript.jsonl'));
    expect(replayReviewerFixture(dir)).toMatchObject({
      pass: false,
      missing: ['V-SEC-01'],
      error: 'fixture r1: transcript.jsonl is missing',
      provenance: 'p',
    });
  });
});

describe('replayAll', () => {
  it('replays workers, incidents and clean fixtures that hold a transcript', () => {
    worker(['runSucceeded']);
    write('evals/workers/w1/transcript.jsonl', transcript('ok'));
    reviewer('incidents', 'r1', 'incident', 'BLOCK');
    reviewer('clean', 'c1', 'clean', 'BLOCK');
    write('evals/clean/c2/meta.json', {});
    const res = replayAll(path.join(repo, 'evals'));
    expect(res.workers.map((w) => [w.id, w.pass])).toEqual([['w1', true]]);
    expect(res.reviewers.map((r) => [r.id, r.pass, r.cleanBlocksCount])).toEqual([['r1', true, 0], ['c1', false, 1]]);
    expect(res.ok).toBe(false);
  });

  it('is empty and ok without fixture folders', () => {
    expect(replayAll(path.join(repo, 'none'))).toEqual({ workers: [], reviewers: [], ok: true });
  });
});
