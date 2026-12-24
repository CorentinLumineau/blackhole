import { isTestPath as isJsTestPath } from './merge-gate/merge-risk.ts';

// `isJsTestPath` knows the JS and directory conventions and counts fixtures, which hold no test.
const OTHER_TEST = /(?:_test\.(?:go|py)|(?:^|\/)test_[^/]+\.py|\.(?:test|spec)\.\w+|\.bats)$/;

/** A file that holds tests, whatever the project's language. */
export const holdsTests = (p: string): boolean => OTHER_TEST.test(p) || (isJsTestPath(p) && !/(?:^|\/)fixtures\//i.test(p));
