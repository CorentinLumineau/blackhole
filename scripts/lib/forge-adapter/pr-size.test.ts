import { describe, expect, test } from 'bun:test';
import { mapGiteaApiPr } from './gitea.ts';
import { mapRestPr, type RestPrRow } from './github-rest.ts';

const restRow: RestPrRow = {
  number: 7,
  title: 't',
  body: '',
  head: { ref: 'b', sha: 'abc' },
  state: 'closed',
  merged_at: '2026-12-01T00:00:00Z',
};

describe('PR size facts on the forge mappers', () => {
  test('a GitHub REST row carries additions, deletions and changed files', () => {
    expect(mapRestPr({ ...restRow, additions: 12, deletions: 3, changed_files: 4 })).toMatchObject({ additions: 12, deletions: 3, changedFiles: 4 });
  });

  test('a GitHub REST row without the counts leaves them absent, never zero', () => {
    const pr = mapRestPr(restRow);
    expect(pr.additions).toBeUndefined();
    expect(pr.changedFiles).toBeUndefined();
  });

  test('a Gitea pull row carries additions, deletions and changed files', () => {
    const row = { number: 8, title: 't', head: { ref: 'b', sha: 'abc' }, base: { ref: 'main' }, merged: true, additions: 5, deletions: 1, changed_files: 2 };
    expect(mapGiteaApiPr(row)).toMatchObject({ additions: 5, deletions: 1, changedFiles: 2 });
  });

  test('a Gitea pull row without the counts leaves them absent', () => {
    const pr = mapGiteaApiPr({ number: 8, title: 't', head: { ref: 'b', sha: 'abc' }, base: { ref: 'main' } });
    expect(pr.additions).toBeUndefined();
  });
});
