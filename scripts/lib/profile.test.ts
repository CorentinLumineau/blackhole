import { describe, expect, test } from 'bun:test';
import { readBoundary, readProfile } from './profile.ts';

const LISTS = { forge_hosts: ['forge.work.example'], forge_accounts: ['work-login'], ai_accounts: ['work'] };

describe('readProfile', () => {
  test('is null when absent and refuses an unknown name', () => {
    expect(readProfile({})).toBeNull();
    expect(readProfile({ profile: 'custom' })).toBe('custom');
    expect(() => readProfile({ profile: 'hybrid' })).toThrow('profile: expected one of "perso", "pro", "hybride", "custom", got "hybrid"');
    expect(() => readProfile({ profile: null })).toThrow('profile: expected one of');
  });
});

describe('readBoundary', () => {
  test('a config that declares nothing has no boundary, and neither has custom', () => {
    expect(readBoundary({})).toBeNull();
    expect(readBoundary({ profile: 'custom' })).toBeNull();
  });

  test('perso and pro name their own domain and restrict nothing more by themselves', () => {
    expect(readBoundary({ profile: 'pro' })).toEqual({ domain: 'pro', forge_hosts: null, forge_accounts: null, ai_accounts: null });
    expect(readBoundary({ profile: 'perso', boundary: { ai_accounts: ['home'] } })).toEqual({ domain: 'perso', forge_hosts: null, forge_accounts: null, ai_accounts: ['home'] });
  });

  test('a declared list counts without a profile', () => {
    expect(readBoundary({ boundary: LISTS })).toEqual({ domain: null, ...LISTS });
  });

  test('hybride requires the domain and every list', () => {
    expect(readBoundary({ profile: 'hybride', boundary: { domain: 'pro', ...LISTS } })).toEqual({ domain: 'pro', ...LISTS });
    expect(() => readBoundary({ profile: 'hybride' })).toThrow('boundary.domain: required by profile "hybride" (missing: domain, forge_hosts, forge_accounts, ai_accounts)');
    for (const key of ['domain', 'forge_hosts', 'forge_accounts', 'ai_accounts']) {
      const boundary: Record<string, unknown> = { domain: 'pro', ...LISTS };
      delete boundary[key];
      expect(() => readBoundary({ profile: 'hybride', boundary })).toThrow(`boundary.${key}: required by profile "hybride"`);
    }
  });

  test.each<[string, Record<string, unknown>, string]>([
    ['a block that is no object', { boundary: [] }, 'boundary: expected an object'],
    ['an unknown key', { boundary: { hosts: ['x'] } }, 'boundary.hosts: unknown key'],
    ['an unknown domain', { boundary: { domain: 'work' } }, 'boundary.domain: expected one of "perso", "pro", got "work"'],
    ['a domain against the profile', { profile: 'pro', boundary: { domain: 'perso' } }, 'boundary.domain: "perso" contradicts profile "pro"'],
    ['an empty list', { boundary: { forge_hosts: [] } }, 'boundary.forge_hosts: expected a non-empty array'],
    ['a URL for a host', { boundary: { forge_hosts: ['https://forge.work.example'] } }, 'boundary.forge_hosts[0]: expected a host name'],
    ['a wildcard host', { boundary: { forge_hosts: ['*.example'] } }, 'boundary.forge_hosts[0]'],
    ['a login with a space', { boundary: { forge_accounts: ['ok', 'a b'] } }, 'boundary.forge_accounts[1]: expected a forge login'],
    ['a null list', { boundary: { ai_accounts: null } }, 'boundary.ai_accounts: expected a non-empty array'],
  ])('%s is refused with its key path', (_name, config, message) => {
    expect(() => readBoundary(config)).toThrow(message);
  });
});
