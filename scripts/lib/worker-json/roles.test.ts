import { describe, expect, test } from 'bun:test';
import { ROLE_FROM_TYPE, ROLE_PATTERN, ROLES } from './constants.ts';
import type { Role } from './types.ts';
import { VALIDATORS, validateWorker } from './validate.ts';

describe('ROLES SSOT and derived role tables', () => {
  test('ROLES declares all seven worker roles in canonical order', () => {
    expect(ROLES).toEqual([
      'planner',
      'implementer',
      'reviewer',
      'router',
      'investigator',
      'hunter',
      'auditor',
    ]);
  });

  test('ROLE_FROM_TYPE derives bare and blackhole:-prefixed entries for every role', () => {
    expect(ROLE_FROM_TYPE).toEqual({
      planner: 'planner',
      implementer: 'implementer',
      reviewer: 'reviewer',
      router: 'router',
      investigator: 'investigator',
      hunter: 'hunter',
      auditor: 'auditor',
      'blackhole:planner': 'planner',
      'blackhole:implementer': 'implementer',
      'blackhole:reviewer': 'reviewer',
      'blackhole:router': 'router',
      'blackhole:investigator': 'investigator',
      'blackhole:hunter': 'hunter',
      'blackhole:auditor': 'auditor',
    });
    expect(Object.keys(ROLE_FROM_TYPE)).toEqual([
      ...ROLES,
      ...ROLES.map((role) => `blackhole:${role}`),
    ]);
  });

  test('ROLE_PATTERN derives exact case-insensitive word-boundary alternation from ROLES', () => {
    expect(ROLE_PATTERN.source).toBe(
      '\\b(?:blackhole:)?(planner|implementer|reviewer|router|investigator|hunter|auditor)\\b',
    );
    expect(ROLE_PATTERN.flags).toBe('i');

    for (const role of ROLES) {
      expect(`Run ${role} now`.match(ROLE_PATTERN)?.[1]).toBe(role);
      expect(`Run blackhole:${role} now`.match(ROLE_PATTERN)?.[1]).toBe(role);
      expect(`Run ${role.toUpperCase()} now`.match(ROLE_PATTERN)?.[1]).toBe(role.toUpperCase());
    }
    expect('coordinator task'.match(ROLE_PATTERN)).toBeNull();
    expect('preplanner suffix'.match(ROLE_PATTERN)).toBeNull();
  });
});

describe('VALIDATORS map and validateWorker runtime guard', () => {
  test('VALIDATORS covers every role in ROLES with a validator function and no extra keys', () => {
    const exhaustive: Record<Role, (data: unknown) => string[]> = VALIDATORS;
    expect(Object.keys(exhaustive)).toEqual([...ROLES]);
    for (const role of ROLES) {
      expect(typeof exhaustive[role]).toBe('function');
      expect(validateWorker(role, null)).toEqual(exhaustive[role](null));
    }
  });

  test('validateWorker rejects unknown runtime role strings with exact unsupported-role message', () => {
    for (const bogus of ['unknown', '', 'coordinator', 'orchestrator', 'blackhole:planner']) {
      expect(validateWorker(bogus as Role, {})).toEqual([`role: unsupported role "${bogus}"`]);
    }
  });

  test('validateWorker rejects inherited Object.prototype property names via Object.hasOwn guard', () => {
    for (const protoKey of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(validateWorker(protoKey as Role, {})).toEqual([`role: unsupported role "${protoKey}"`]);
    }
  });
});
