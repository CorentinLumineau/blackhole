import { describe, expect, test } from 'bun:test';
import { PROTECTED_TOP_KEYS } from './config-migrate.ts';
import { decisionsResolve } from './campaign-status/pending-decisions.ts';
import { DEFAULT_MAX_OPEN_AGENT_PRS, readMaxOpenAgentPrs } from './open-pr-cap.ts';
import { readOrchestratorSession } from './orchestrator-session.ts';
import { applyProfile, explainProfile, formatProfile, profileDefaults } from './profile-defaults.ts';
import { DOMAINS, PROFILES } from './profile.ts';
import { readReleaseContract } from './version-bump-model.ts';

type Config = Record<string, unknown>;
const LISTS = { forge_hosts: ['forge.work.example'], forge_accounts: ['work-login'], ai_accounts: ['work'] };
const applied = (config: Config): { config: Config; lines: string[] } => {
  const out = structuredClone(config);
  return { lines: applyProfile(out), config: out };
};
const every = PROFILES.flatMap((p) => DOMAINS.map((d) => ({ profile: p, domain: d, defaults: profileDefaults(p, d) })));

/**
 * What each key a profile may set is allowed to be. A gate key is listed with the values at least as strict as the one in
 * force without a profile, so a profile can only tighten it. A key missing here fails the test: decide its strictness first.
 */
const ALLOWED: Record<string, { gate: boolean; ok: (v: unknown) => boolean }> = {
  parallel_max: { gate: false, ok: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 4 },
  'wave_scheduling.max_open_agent_prs': { gate: false, ok: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= DEFAULT_MAX_OPEN_AGENT_PRS },
  'orchestrator_session.granularity': { gate: false, ok: (v) => v === 'single' || v === 'batch' },
  'autonomy.design_autonomy': { gate: true, ok: (v) => typeof v === 'boolean' },
  'autonomy.plan_critic': { gate: true, ok: (v) => v === true },
  'decisions.resolve': { gate: true, ok: (v) => v === 'ask-user' },
  'release.version_bump': { gate: true, ok: (v) => v === 'at-cut' },
};

describe('profileDefaults keeps every gate', () => {
  test('no profile sets a key off the list or a gate below its value without a profile', () => {
    for (const { profile, domain, defaults } of every) {
      for (const [key, value] of Object.entries(defaults)) {
        expect({ profile, domain, key, value, allowed: ALLOWED[key]?.ok(value) ?? 'not listed' }).toEqual({ profile, domain, key, value, allowed: true });
      }
    }
  });

  test('no profile names the target, the forge or the merge mode', () => {
    for (const { defaults } of every) {
      expect(Object.keys(defaults).filter((k) => (PROTECTED_TOP_KEYS as readonly string[]).includes(k.split('.')[0]))).toEqual([]);
    }
  });

  test('custom and no profile set nothing', () => {
    expect(profileDefaults(null, null)).toEqual({});
    expect(profileDefaults('custom', 'pro')).toEqual({});
  });

  test('pro is at least as strict as perso, and hybride is its domain with fewer workers', () => {
    expect(profileDefaults('pro', null)).toMatchObject({ parallel_max: 2, 'autonomy.design_autonomy': false, 'orchestrator_session.granularity': 'single' });
    expect(profileDefaults('hybride', 'pro')).toEqual({ ...profileDefaults('pro', null), parallel_max: 2 });
    expect(profileDefaults('hybride', 'perso')).toEqual({ ...profileDefaults('perso', null), parallel_max: 2 });
    expect(() => profileDefaults('hybride', null)).toThrow('boundary.domain');
  });

  test('the readers of the campaign accept every value a profile writes', () => {
    for (const { profile, domain } of every) {
      const { config } = applied({ repo: 'acme/widgets', profile, ...(profile === 'hybride' ? { boundary: { domain, ...LISTS } } : {}) });
      expect(() => readOrchestratorSession(config)).not.toThrow();
      expect(() => readReleaseContract(config)).not.toThrow();
      expect(() => readMaxOpenAgentPrs(config)).not.toThrow();
      expect(decisionsResolve(config)).toBe('ask-user');
    }
  });
});

describe('applyProfile', () => {
  test('without a profile, and with custom, a config stays as it is', () => {
    for (const config of [{ parallel_max: 7 }, { profile: 'custom', parallel_max: 7 }]) {
      expect(applied(config)).toEqual({ config, lines: [] });
    }
  });

  test('sets the absent keys, records them, and a second run changes nothing', () => {
    const once = applied({ repo: 'acme/widgets', profile: 'pro' });
    expect(once.config).toMatchObject({ parallel_max: 2, autonomy: { design_autonomy: false }, orchestrator_session: { granularity: 'single' }, release: { version_bump: 'at-cut' } });
    expect(once.lines).toContain('profile pro: set parallel_max=2');
    expect(once.config.profile_applied).toContainEqual({ key: 'autonomy.design_autonomy', value: false });
    expect(applied(once.config)).toEqual({ config: once.config, lines: [] });
  });

  test('an owner value wins, whether set before the profile or changed after it', () => {
    const before = applied({ profile: 'pro', parallel_max: 5 });
    expect(before.config.parallel_max).toBe(5);
    expect(JSON.stringify(before.config.profile_applied)).not.toContain('parallel_max');

    const after = applied({ ...applied({ profile: 'pro' }).config, parallel_max: 3 });
    expect(after.config.parallel_max).toBe(3);
    expect(after.lines).toEqual(['profile pro: kept parallel_max=3, the owner changed it']);
    expect(applied(after.config).lines).toEqual([]);
  });

  test('a switch replaces what the former profile wrote and keeps what the owner set', () => {
    const perso = applied({ profile: 'perso', autonomy: { plan_critic: false } }).config;
    const pro = applied({ ...perso, profile: 'pro' });
    expect(pro.config).toMatchObject({ parallel_max: 2, autonomy: { design_autonomy: false, plan_critic: false }, decisions: { resolve: 'ask-user' } });
    expect(pro.lines).toContain('profile pro: set parallel_max=2 (the former profile set 4)');
    expect(pro.lines.join()).not.toContain('plan_critic');
  });

  test('removing the profile takes back exactly what it wrote', () => {
    const { profile: _gone, ...left } = applied({ repo: 'acme/widgets', profile: 'pro', autonomy: { mode: 'full' } }).config;
    const { config, lines } = applied(left);
    expect(config).toEqual({ repo: 'acme/widgets', autonomy: { mode: 'full' } });
    expect(lines).toContain('no profile: removed parallel_max (the former profile set 2)');
  });

  test('a key the owner deleted gets the profile value back', () => {
    const { parallel_max: _gone, ...left } = applied({ profile: 'pro' }).config;
    expect(applied(left).config.parallel_max).toBe(2);
  });

  test('stops on a config it cannot apply to, rather than leaving a stricter default out', () => {
    expect(() => applied({ profile: 'pro', autonomy: 'full' })).toThrow('autonomy.design_autonomy: profile pro cannot set it');
    expect(() => applied({ profile: 'pro', profile_applied: { parallel_max: 2 } })).toThrow('profile_applied: expected an array');
    expect(() => applied({ profile: 'hybride' })).toThrow('boundary.domain: required');
  });
});

test('explainProfile says who set each value', () => {
  const config = { ...applied({ profile: 'pro' }).config, parallel_max: 3 } as Config;
  delete (config.decisions as Config).resolve;
  const by = Object.fromEntries(explainProfile(config).map((e) => [e.key, e.set_by]));
  expect(by).toMatchObject({ parallel_max: 'owner', 'autonomy.design_autonomy': 'profile', 'decisions.resolve': 'pending' });
  expect(explainProfile({ parallel_max: 3 })).toEqual([]);
});

test('formatProfile names the profile and no host or account', () => {
  expect(formatProfile({})).toBe("none, every key is the owner's");
  const { config } = applied({ profile: 'hybride', boundary: { domain: 'pro', ...LISTS } });
  expect(formatProfile(config)).toBe('hybride (pro), 7 defaults applied');
});

test('a deleted key is restored with one line, and never reported as an owner change', () => {
  const { parallel_max: _gone, ...left } = applied({ profile: 'pro' }).config;
  expect(applied(left).lines).toEqual(['profile pro: set parallel_max=2']);
});

test('a null block reads as absent, so the default replaces it', () => {
  expect(applied({ profile: 'pro', release: null, autonomy: null }).config).toMatchObject({ release: { version_bump: 'at-cut' }, autonomy: { design_autonomy: false } });
});

test('formatProfile counts only what is in force and names what is not written yet', () => {
  const { config } = applied({ profile: 'pro' });
  delete (config.decisions as Config).resolve;
  (config as Config).parallel_max = 4;
  expect(formatProfile(config)).toBe('pro, 5 defaults applied, not applied yet: decisions.resolve, kept from the config: parallel_max');
  expect(formatProfile({ profile: 'pro' })).toStartWith('pro, 0 defaults applied, not applied yet: ');
});

test('formatProfile names the keys the config keeps against the profile', () => {
  const { config } = applied({ profile: 'pro', parallel_max: 4, autonomy: { design_autonomy: true, plan_critic: true } });
  expect(formatProfile(config)).toBe('pro, 4 defaults applied, kept from the config: parallel_max, autonomy.design_autonomy');
});

test('a release model only the profile set is not a declared contract', () => {
  const { config } = applied({ profile: 'pro' });
  expect(readReleaseContract(config)).toMatchObject({ declared: false, versionBump: { model: 'at-cut' } });
  expect(readReleaseContract({ ...config, release: { version_bump: 'per-pr' } }).declared).toBe(true);
  expect(readReleaseContract({ ...config, release: { version_bump: 'at-cut', pr_trailers: [] } }).declared).toBe(true);
});
