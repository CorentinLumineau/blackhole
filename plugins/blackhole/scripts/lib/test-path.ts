import { isTestPath as isJsTestPath } from './merge-gate/merge-risk.ts';

const TEST_FILE = /(?:_test\.(?:go|py)|(?:^|\/)test_[^/]+\.py|\.(?:test|spec)\.\w+|\.bats)$/;

/** A file named as a test, in any language: the narrow rule, for a caller that must refuse what holds no test. */
export const isTestFile = (p: string): boolean => TEST_FILE.test(p);

/** Also any file in a test folder, helpers and data included, except fixtures: the wide rule, for a caller that guards tests. */
export const holdsTests = (p: string): boolean => isTestFile(p) || (isJsTestPath(p) && !/(?:^|\/)fixtures\//i.test(p));
