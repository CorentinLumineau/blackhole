import { describe, expect, test } from 'bun:test';
import { latestReviewMark, renderReviewComment } from './review-comment.ts';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const finding = { severity: 'WARN', vcode: 'V-DRY-01', file: 'a.ts', line: 3, summary: 'accepts an unsigned token' };
const comment = (body: string, authorAssociation: string | null = 'OWNER') => ({ id: 1, body, createdAt: null, authorAssociation });
const render = (over: Partial<Parameters<typeof renderReviewComment>[0]> = {}) =>
  renderReviewComment({ head: HEAD, status: 'approved', reviewerAgent: 'blackhole:reviewer', findings: [], ...over });

describe('renderReviewComment', () => {
  test('the first line is the marker, and the reader sees the verdict and the open findings by severity', () => {
    const lines = render({ status: 'changes_requested', findings: [finding, finding, { ...finding, severity: 'BLOCK', status: 'open' }] }).split('\n');
    expect(lines[0]).toBe(`<!-- blackhole:review head=${HEAD} status=changes_requested reviewer=blackhole:reviewer -->`);
    expect(lines[1]).toBe(`**Review: changes requested** at \`${HEAD}\``);
    expect(lines).toContain('Open findings: 1 BLOCK, 2 WARN.');
  });

  test('a finding is never quoted: not its text, code or place', () => {
    const out = render({ findings: [{ ...finding, vcode: 'V-SEC-04' }] });
    for (const text of ['unsigned token', 'V-SEC-04', 'a.ts']) expect(out).not.toContain(text);
  });

  test.each(['deferred', 'wrong', 'intentional', 'not-worth', 'resolved'])('a %s finding is not counted as open', (status) => {
    expect(render({ findings: [{ ...finding, severity: 'BLOCK', status }] })).toContain('Open findings: none.');
  });

  test('an agent name that would break the marker is written as unknown', () => {
    expect(latestReviewMark([comment(render({ reviewerAgent: 'x --> y' }))])).toEqual({ head_sha: HEAD, status: 'approved', reviewer: null });
  });
});

describe('latestReviewMark', () => {
  test('reads back what was rendered', () => {
    expect(latestReviewMark([comment(render())])).toEqual({ head_sha: HEAD, status: 'approved', reviewer: 'blackhole:reviewer' });
  });

  test('the newest mark wins, so a later refusal replaces an approval', () => {
    const marks = [comment(render()), comment('thanks'), comment(render({ head: OTHER, status: 'changes_requested' }))];
    expect(latestReviewMark(marks)).toMatchObject({ head_sha: OTHER, status: 'changes_requested' });
  });

  test.each(['NONE', 'CONTRIBUTOR', null])('a mark by an author with association %p does not count', (association) => {
    expect(latestReviewMark([comment(render(), association)])).toBeNull();
  });

  test('a mark that is quoted, or not on the first line, does not count', () => {
    expect(latestReviewMark([comment(`> ${render()}`), comment(`hello\n${render()}`)])).toBeNull();
  });
});
