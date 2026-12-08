import { describe, expect, test } from 'bun:test';
import {
  checkConsumerReleaseImposition,
  findConsumerReleaseImpositions,
  runChecks,
} from './checks/consumer-release-imposition.check.ts';

describe('findConsumerReleaseImpositions', () => {
  test('flags Blackhole-only release strings with file:line coordinates', () => {
    const sample = [
      'Run `bun run release` from root.',
      'Run `bun run release prepare v1.0.0`.',
      'Commit `.github/releases/v1.0.0.md` before tagging.',
      'Follow `.claude/skills/prj-create-release/SKILL.md`.',
      'Use `git-create-release` skill.',
      'Implemented by `scripts/release.ts`.',
      'Also `scripts/release-cadence.ts` and `scripts/lib/release-cadence.ts`.',
    ].join('\n');

    expect(findConsumerReleaseImpositions(sample, 'fixture.md')).toEqual([
      'fixture.md:1',
      'fixture.md:2',
      'fixture.md:3',
      'fixture.md:4',
      'fixture.md:5',
      'fixture.md:6',
      'fixture.md:7',
    ]);
  });

  test('ignores release-claims.ts, forge capabilities, and consumer-neutral release routing', () => {
    const clean = [
      'Release claim labels with `bun run --cwd <root> scripts/release-claims.ts --config <path>`.',
      'The alias `bun run release-claims` is distinct.',
      '| Create release | `gh release create T --notes …` | Forge capability only, never a campaign duty. |',
      'Route release requests to the repository’s own declared release contract or skill if present.',
    ].join('\n');

    expect(findConsumerReleaseImpositions(clean, 'clean.md')).toEqual([]);
  });
});

describe('checkConsumerReleaseImposition', () => {
  test('fails closed when a sweep directory is missing or has zero .md files', () => {
    const res = checkConsumerReleaseImposition(
      ['src/agents', 'src/references'],
      (dir) => (dir === 'src/agents' ? [] : ['src/references/a.md']),
      () => 'clean prose',
    );
    expect(res.id).toBe('V-RELEASE-01');
    expect(res.ok).toBe(false);
    expect(res.detail).toContain('src/agents');
  });

  test('reports V-RELEASE-01 failure when any swept file matches', () => {
    const res = checkConsumerReleaseImposition(
      ['src/agents'],
      () => ['src/agents/coordinator.md'],
      () => 'Use `bun run release prepare v1.0.0`.',
    );
    expect(res).toEqual({
      id: 'V-RELEASE-01',
      ok: false,
      detail: 'src/agents/coordinator.md:1',
    });
  });
});

describe('runChecks (live tree)', () => {
  test('shipped src/agents/** and src/references/** contain zero Blackhole release impositions', () => {
    const results = runChecks();
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({ id: 'V-RELEASE-01', ok: true });
  });
});
