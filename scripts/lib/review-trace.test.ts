import { describe, expect, test } from 'bun:test';
import { missingReviewTrace } from './review-trace.ts';

const issue = (number: number, title: string) => ({ number, title });
const DOC = 'documentation/reviews/review-fix-a-b.md';

describe('missingReviewTrace', () => {
  test('names the document of every linked issue when the PR has none of them', () => {
    const missing = missingReviewTrace(['scripts/a.ts', 'documentation/reviews/review-other.md'], 'Closes #1, closes #2', [issue(1, 'fix(a): b'), issue(2, 'c')]);
    expect(missing).toContain(`(${DOC} or documentation/reviews/review-c.md)`);
  });

  test('one document is enough for a PR that closes several issues', () => {
    expect(missingReviewTrace([DOC], '', [issue(1, 'fix(a): b'), issue(2, 'c')])).toBeNull();
  });

  test('a PR that links no readable issue has no document to look for', () => {
    expect(missingReviewTrace(['scripts/a.ts'], '', [])).toBeNull();
  });

  test.each([
    ['Text\r\nReview: skipped, a typo\r\n', true],
    ['Review: skipped', false],
    ['Review: skipped, ', false],
    ['Review: skipped, <reason>', false],
    ['See `Review: skipped, a typo`', false],
    ['Review: skipped, ...', false],
    ['<!-- a template\nReview: skipped, a typo\n-->', false],
    ['```\nReview: skipped, a typo\n```', false],
    ['~~~\nnever closed\nReview: skipped, a typo', false],
    ['````\n```\nReview: skipped, a typo\n````', false],
    ['```\n```sh\nReview: skipped, a typo\n```', false],
    ['```foo``` is code\nReview: skipped, a typo', true],
    ['```\r\nls\r\n```\r\nReview: skipped, a typo\r\n', true],
    ['<!-- note -->\n```sh\nls\n```\nReview: skipped, a typo', true],
  ])('body %j counts as a stated skip: %p', (body, isSkipped) => {
    expect(missingReviewTrace([], body, [issue(1, 'fix(a): b')]) === null).toBe(isSkipped);
  });
});
