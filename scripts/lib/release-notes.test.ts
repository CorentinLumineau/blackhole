import { describe, expect, test } from 'bun:test';
import {
  AREA_BY_SCOPE,
  RELEASE_AREAS,
  areaForPr,
  groupByArea,
  hasJargon,
  isPublicPr,
  publicEntries,
  readChangelogTrailer,
  scanPublicLines,
} from './release-notes.ts';
import {
  NOTES_FOOTER,
  buildAiNotesPrompt,
  buildDeterministicNotes,
  validateAiNotes,
  type MergedPr,
} from './release-cadence.ts';

function pr(number: number, title: string, body = ''): MergedPr {
  return { number, title, body, mergedAt: `2026-11-01T00:${String(number % 60).padStart(2, '0')}:00Z` };
}

describe('readChangelogTrailer', () => {
  test('reads a sentence trailer, case-insensitive, ignoring Changelog-Area', () => {
    expect(readChangelogTrailer('x\nchangelog: Cuts a release every ten merges.\n')).toEqual({
      kind: 'sentence',
      text: 'Cuts a release every ten merges.',
    });
    expect(readChangelogTrailer('Changelog-Area: Releases\n')).toBeNull();
    expect(readChangelogTrailer('no trailer here')).toBeNull();
  });

  test('opt-out vocabulary: none, internal, skip, dash, with an optional reason', () => {
    for (const v of ['none', 'None', 'internal', 'skip', '-', 'none — test-only change', 'none: refactor']) {
      expect(readChangelogTrailer(`Changelog: ${v}`)).toEqual({ kind: 'opt-out' });
    }
    expect(readChangelogTrailer('Changelog: Skip the gate when the run is a replay.')).toEqual({
      kind: 'sentence',
      text: 'Skip the gate when the run is a replay.',
    });
  });
});

describe('isPublicPr', () => {
  test('a feat PR with a trailer sentence is public', () => {
    expect(isPublicPr(pr(1, 'feat: x', 'Changelog: Releases read like a changelog.'))).toBe(true);
  });

  test('Changelog: none and synonyms make a feat PR internal', () => {
    for (const v of ['none', 'internal', 'skip', '-']) {
      expect(isPublicPr(pr(1, 'feat: add thing', `Changelog: ${v}`))).toBe(false);
    }
  });

  test('internal types and bookkeeping titles are never public without a trailer', () => {
    const titles = [
      'perf: faster scan',
      'refactor: split module',
      'docs: fix typo',
      'chore: bump',
      'test: add case',
      'ci: pin runner',
      'build: regenerate',
      'chore(release): v0.39.0 [skip release]',
      'docs(campaign): checkpoint turn 4',
      'memory: record preference',
    ];
    for (const t of titles) expect(isPublicPr(pr(1, t))).toBe(false);
  });

  test('a trailer sentence promotes a refactor PR to public', () => {
    expect(isPublicPr(pr(1, 'refactor: split module', 'Changelog: Status loads faster.'))).toBe(true);
  });

  test('a feat or fix title carrying identifiers is demoted, a plain title stays public', () => {
    for (const t of [
      'feat: close #123',
      'fix: V-HUNT-01 regression',
      'feat: follow ADR-063',
      'fix: handle `null` input',
      'fix: patch scripts/x.ts',
    ]) {
      expect(isPublicPr(pr(1, t))).toBe(false);
    }
    expect(isPublicPr(pr(1, 'feat(launch-gate): stop launching duplicate runs'))).toBe(true);
    expect(isPublicPr(pr(1, 'fix: status page shows the right count (#42)'))).toBe(true);
  });

  test('a trailer sentence that itself carries identifiers is ignored in favour of the title', () => {
    expect(isPublicPr(pr(1, 'feat: plain title', 'Changelog: Fixes #77 via scripts/a.ts.'))).toBe(true);
    expect(publicEntries([pr(1, 'feat: plain title', 'Changelog: Fixes #77 via scripts/a.ts.')])[0].sentence).toBe(
      'Plain title',
    );
    expect(isPublicPr(pr(1, 'refactor: x', 'Changelog: Fixes #77 via scripts/a.ts.'))).toBe(false);
  });
});

describe('areaForPr and groupByArea', () => {
  test('Changelog-Area wins, then the conventional scope, else General', () => {
    expect(areaForPr(pr(1, 'feat(hooks): x', 'Changelog-Area: Releases'))).toBe('Releases');
    expect(areaForPr(pr(1, 'feat(x): y', 'Changelog-Area: releases'))).toBe('Releases');
    expect(areaForPr(pr(1, 'feat(launch-gate): y'))).toBe('Launch gate');
    expect(areaForPr(pr(1, 'fix(merge-gate): y'))).toBe('Merging');
    expect(areaForPr(pr(1, 'fix(stack): y'))).toBe('Merging');
    expect(areaForPr(pr(1, 'fix(status): y'))).toBe('Status page');
    expect(areaForPr(pr(1, 'fix(hooks): y'))).toBe('Hooks and safety');
    expect(areaForPr(pr(1, 'feat(release): y'))).toBe('Releases');
    expect(areaForPr(pr(1, 'feat(decisions): y'))).toBe('Decisions');
    expect(areaForPr(pr(1, 'feat(unknown): y'))).toBe('General');
    expect(areaForPr(pr(1, 'feat: y'))).toBe('General');
    expect(AREA_BY_SCOPE['launch-gate']).toBe('Launch gate');
  });

  test('groups render in RELEASE_AREAS order with General last', () => {
    const groups = groupByArea(
      publicEntries([
        pr(1, 'feat: general one'),
        pr(2, 'feat(release): releases one'),
        pr(3, 'feat(launch-gate): gate one'),
        pr(4, 'feat(release): releases two'),
      ]),
    );
    expect(groups.map((g) => g.area)).toEqual(['Launch gate', 'Releases', 'General']);
    expect(groups[1].entries.map((e) => e.pr.number)).toEqual([2, 4]);
    expect(RELEASE_AREAS[RELEASE_AREAS.length - 1]).toBe('General');
  });

  test('entry sentence is the trailer, else the cleaned title with the first letter upper-cased', () => {
    const [a, b] = publicEntries([
      pr(1, 'feat(release): cut notes people can read (#9)'),
      pr(2, 'fix: x', 'Changelog: Status shows the real count.'),
    ]);
    expect(a.sentence).toBe('Cut notes people can read');
    expect(b.sentence).toBe('Status shows the real count.');
  });
});

describe('hasJargon and scanPublicLines', () => {
  test('flags PR numbers, V-codes, ADR ids, backticks, links and paths', () => {
    for (const t of ['see #12', 'V-INT-02 hit', 'per ADR-063', 'a `thing`', 'https://x.io', '/pull/3', 'edit src/a.ts', 'run foo.md']) {
      expect(hasJargon(t)).toBe(true);
    }
    expect(hasJargon('Releases and/or notes read like a changelog.')).toBe(false);
    expect(hasJargon('#### Releases')).toBe(false);
  });

  test('scanPublicLines returns every offending line', () => {
    const body = ['#### Releases', '', '- **Clear notes.** Reads well.', '- **Bad.** See #5.'].join('\n');
    expect(scanPublicLines(body)).toEqual(['- **Bad.** See #5.']);
    expect(scanPublicLines('- **Fine.** Plain words.')).toEqual([]);
  });
});

describe('deterministic and AI notes use the public format', () => {
  const batch = [
    pr(10, 'feat(launch-gate): stop launching duplicate runs (#10)'),
    pr(11, 'fix(release): notes name what changed', 'Changelog: Release notes now say what changed for you.'),
    pr(12, 'chore(release): v0.39.0 [skip release]'),
    pr(13, 'refactor: split module'),
    pr(14, 'feat: close #123'),
  ];

  test('groups by area, one plain bullet each, no identifiers, no internal PR', () => {
    const notes = buildDeterministicNotes('v0.39.0', batch);
    expect(notes).toContain('#### Launch gate');
    expect(notes).toContain('- Stop launching duplicate runs');
    expect(notes).toContain('#### Releases');
    expect(notes).toContain('- Release notes now say what changed for you.');
    expect(notes).not.toContain('split module');
    expect(notes).not.toContain('v0.39.0 [skip');
    expect(notes).not.toMatch(/#\d/);
    expect(notes).not.toContain('/pull/');
    expect(notes).not.toMatch(/V-[A-Z]+-\d+/);
    expect(notes.indexOf('#### Launch gate')).toBeLessThan(notes.indexOf('#### Releases'));
    expect(notes).toContain(NOTES_FOOTER);
  });

  test('a batch with no public PR renders the maintenance sentence and passes the length floor', () => {
    const notes = buildDeterministicNotes('v0.39.1', [pr(1, 'chore: a'), pr(2, 'ci: b'), pr(3, 'docs: c')]);
    expect(notes).toContain('maintenance and internal work');
    expect(notes.trim().length).toBeGreaterThanOrEqual(100);
    expect(notes).not.toContain('####');
  });

  test('the prompt carries area hints and omits internal PRs and PR numbers', () => {
    const prompt = buildAiNotesPrompt('v0.39.0', batch);
    expect(prompt).toContain('area: Launch gate');
    expect(prompt).not.toContain('split module');
    expect(prompt).not.toContain('v0.39.0 [skip');
    expect(prompt).not.toMatch(/PR #\d/);
    expect(prompt).toContain('- **Short title.**');
  });
});

describe('validateAiNotes output scan', () => {
  const doc = (tag: string, body: string[]): string =>
    [
      `## Release — backlog-campaign ${tag}`,
      '',
      `### ✨ What's new in ${tag}`,
      '',
      ...body,
      '',
      '---',
      '',
      NOTES_FOOTER,
      '',
    ].join('\n');
  const good = ['#### Releases', '', '- **Readable notes.** Each release now explains what changed for you and why it helps.'];

  test('accepts a well-formed grouped document', () => {
    expect(validateAiNotes('v0.39.0', doc('v0.39.0', good))).toContain('**Readable notes.**');
  });

  test('rejects a PR link, V-code, path, number, or backtick in a bullet', () => {
    const bad = [
      '- **Readable notes.** See [#5](https://github.com/CorentinLumineau/blackhole/pull/5) for the change.',
      '- **Readable notes.** Tracked as V-INT-02 in the catalog of rules.',
      '- **Readable notes.** Lives in scripts/lib/release-cadence.ts today and tomorrow.',
      '- **Readable notes.** Closes #5 and makes every future release easier to read.',
      '- **Readable notes.** Uses `claude` to write each release summary for the owner.',
      '- **Readable notes.** Described in ADR-063 and the wider release runbook for you.',
    ];
    for (const line of bad) {
      expect(validateAiNotes('v0.39.0', doc('v0.39.0', ['#### Releases', '', line]))).toBeNull();
    }
  });

  test('rejects a bullet that is not bold-title shaped, a missing group heading, or no bullets', () => {
    expect(validateAiNotes('v0.39.0', doc('v0.39.0', ['#### Releases', '', '- Plain bullet with no bold title at all in it.']))).toBeNull();
    expect(validateAiNotes('v0.39.0', doc('v0.39.0', [good[2]]))).toBeNull();
    expect(
      validateAiNotes('v0.39.0', doc('v0.39.0', ['#### Releases', '', 'Just prose with no bullets, long enough to pass the floor on its own.'])),
    ).toBeNull();
  });

  test('allow-list: rejects markup GitHub renders that no identifier check would catch', () => {
    const t = '- **Readable notes.** ';
    const bad = [
      t + 'Each release now says <b>what</b> changed for you and why it helps.',
      t + 'Read [the details](somewhere) for what changed for you and why.',
      '- **Readable notes.** ![chart](pic) shows what changed for you and why it helps.',
      t + 'See <https://example.org> for what changed for you and why it helps.',
      t + 'Thanks @someone for the change that helps you and every other user.',
      '| a | b |',
      '> Quoted advice that changes nothing for you but still renders as a quote.',
      '```',
      '- **Readable *notes*.** Each release now explains what changed for you and why.',
      t + 'Each release now explains what changed for you at www.example.com today.',
      t + 'Each release now explains what changed for you and why it_helps a lot.',
      '- Plain bullet with no bold title at all, long enough to pass the floor.',
    ];
    for (const line of bad) {
      expect(validateAiNotes('v0.39.0', doc('v0.39.0', ['#### Releases', '', line]))).toBeNull();
    }
    expect(validateAiNotes('v0.39.0', doc('v0.39.0', ['#### Releases & more!', '', good[2]]))).toBeNull();
  });

  test('allow-list: accepts a French sentence with accents and allowed punctuation', () => {
    const fr = [
      '#### Qualité & sécurité',
      '',
      '- **Notes plus claires.** Chaque version explique ce qui change pour vous : l’essentiel, en 3 phrases (50 % plus court) - sans jargon !',
    ];
    expect(validateAiNotes('v0.39.0', doc('v0.39.0', fr))).toContain('Notes plus claires.');
  });
});

describe('deterministic path allow-list', () => {
  test('trailer markup and titles with bare domains are not rendered', () => {
    const batch = [
      pr(1, 'feat: Plain title one', 'Changelog: Thanks @user for the help.'),
      pr(2, 'feat: Plain title two', 'Changelog: <img src=x> shows now.'),
      pr(3, 'feat: Plain title three', 'Changelog: See [x](//host) for more.'),
      pr(4, 'feat: Visit www.evil.example today'),
      pr(5, 'feat: Fixes GH-12 for you'),
      pr(6, 'feat: Cheers :tada: everyone'),
    ];
    const notes = buildDeterministicNotes('v0.39.0', batch);
    for (const bad of ['@user', '<img', '//host', 'www.evil', 'GH-12', ':tada:']) {
      expect(notes).not.toContain(bad);
    }
    expect(publicEntries(batch).map((e) => e.sentence)).toEqual([
      'Plain title one',
      'Plain title two',
      'Plain title three',
    ]);
  });

  test('a bullet with an em dash and quotes passes validation', () => {
    const notes = [
      "## Release — backlog-campaign v0.39.0",
      '',
      "### ✨ What's new in v0.39.0",
      '',
      '#### Releases',
      '',
      '- **Readable notes.** Each release now says “what changed” — and why it helps you.',
      '',
      '---',
      '',
      NOTES_FOOTER,
      '',
    ].join('\n');
    expect(validateAiNotes('v0.39.0', notes)).toContain('“what changed” —');
  });

  test('the prompt asks for single-line bullets without slashes, ampersands or plus signs', () => {
    expect(buildAiNotesPrompt('v0.39.0', [])).toContain('no slashes, ampersands or plus signs');
  });
});
