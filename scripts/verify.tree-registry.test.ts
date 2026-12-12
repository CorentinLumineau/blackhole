import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import {
  extractMarkdownSection,
  findMissingTrees,
  formatTreeRegistryDetail,
  checkTreeRegistry,
  firstColumnCells,
  runChecks,
} from './checks/tree-registry.check.ts';
import {
  COMMITTED_TARGET_TREES,
  CLAUDE_NATIVE_GENERATED_DIRS,
  claudeNativeGeneratedDirs,
  generatedBuildPaths,
  isGeneratedBuildPath,
  listStandaloneSkillNames,
} from './lib/build/paths.ts';

describe('extractMarkdownSection', () => {
  test('returns only the lines between the matching ## heading and the next ## heading', () => {
    const fixture = [
      '# Title',
      '',
      '## Intro',
      'intro body',
      '',
      '## Committed target trees',
      'row one',
      'row two',
      '',
      '## Build & verify',
      'unrelated body',
    ].join('\n');

    const section = extractMarkdownSection(fixture, 'Committed target trees');
    expect(section).toContain('row one');
    expect(section).toContain('row two');
    expect(section).not.toContain('Build & verify');
    expect(section).not.toContain('unrelated body');
    expect(section).not.toContain('intro body');
  });

  test('matches a heading containing the substring even with a leading emoji', () => {
    const fixture = ['## 📦 Installation Paths', 'install body', '', '## Next section', 'other body'].join('\n');

    const section = extractMarkdownSection(fixture, 'Installation Paths');
    expect(section).toContain('install body');
    expect(section).not.toContain('other body');
  });
});

describe('findMissingTrees', () => {
  const trees = [
    { id: 'alpha', paths: ['alpha-a/', 'alpha-b/'] },
    { id: 'beta', paths: ['beta-a/'] },
    { id: 'claude-native', paths: ['.claude/'] },
  ];

  test('requireAll: true returns [] when every path of every entry is present', () => {
    const section = 'has alpha-a/ and alpha-b/ and beta-a/ and .claude/ too';
    expect(findMissingTrees(section, trees, { requireAll: true })).toEqual([]);
  });

  test('requireAll: true returns [entry.id] when one path of one entry is absent', () => {
    const section = 'has alpha-a/ only and beta-a/ and .claude/';
    expect(findMissingTrees(section, trees, { requireAll: true })).toEqual(['alpha']);
  });

  test('requireAll: false with exclude returns [] when at least one path per non-excluded entry is present', () => {
    const section = 'has alpha-a/ only, nothing about beta, nothing about claude-native';
    expect(findMissingTrees(section, trees, { requireAll: false, exclude: ['claude-native'] })).toEqual(['beta']);
  });

  test('requireAll: false excludes entries in exclude regardless of content', () => {
    const section = 'mentions nothing at all';
    const result = findMissingTrees(section, trees, { requireAll: false, exclude: ['claude-native'] });
    expect(result).not.toContain('claude-native');
  });

  test('requireAll: false returns the entry id when none of its paths are present', () => {
    const section = 'mentions nothing relevant';
    const result = findMissingTrees(section, trees, { requireAll: false, exclude: ['claude-native'] });
    expect(result).toContain('alpha');
    expect(result).toContain('beta');
  });
});

describe('formatTreeRegistryDetail', () => {
  test('returns undefined when neither doc is missing a tree', () => {
    expect(formatTreeRegistryDetail([], [])).toBeUndefined();
  });

  test('names only architecture.md when README covers every tree', () => {
    expect(formatTreeRegistryDetail(['codex', 'cursor'], [])).toBe('architecture.md missing: codex, cursor');
  });

  test('names only README.md when architecture.md covers every tree', () => {
    expect(formatTreeRegistryDetail([], ['claude-marketplace'])).toBe('README.md missing: claude-marketplace');
  });

  test('joins both docs with a semicolon, architecture.md first', () => {
    expect(formatTreeRegistryDetail(['cursor'], ['codex'])).toBe(
      'architecture.md missing: cursor; README.md missing: codex'
    );
  });
});

describe('formatTreeRegistryDetail (audit doc)', () => {
  test('names the audit doc when its coverage table lacks a tree id', () => {
    expect(formatTreeRegistryDetail([], [], ['codex'])).toBe('build-tree-install-resolution.md missing: codex');
  });

  test('appends the audit doc after architecture.md and README.md', () => {
    expect(formatTreeRegistryDetail(['cursor'], ['codex'], ['gemini-workspace'])).toBe(
      'architecture.md missing: cursor; README.md missing: codex; build-tree-install-resolution.md missing: gemini-workspace'
    );
  });
});

describe('checkTreeRegistry audit leg', () => {
  const auditPath = 'documentation/audits/build-tree-install-resolution.md';
  const realRead = (rel: string) => readFileSync(rel, 'utf8');

  test('firstColumnCells returns trimmed, unticked first cells only', () => {
    expect(firstColumnCells('| `a` | `.a/` |\n|---|---|\nprose `b`')).toEqual(['a', '---']);
  });

  test('a renamed id cell fails even when its path stays in another column', () => {
    const doc = realRead(auditPath).replace('| `cursor` | `.cursor/` |', '| `cursor-x` | `.cursor/` |');
    expect(doc).toContain('`cursor-x`');
    const result = checkTreeRegistry((rel) => (rel === auditPath ? doc : realRead(rel)));
    expect(result.detail).toContain('build-tree-install-resolution.md missing: cursor');
  });
});

describe('checkTreeRegistry (live repo content)', () => {
  // Calibrated against the live docs: both README § Installation Paths and architecture.md
  // § Committed target trees now name every tree in COMMITTED_TARGET_TREES, so the check
  // returns no `detail` at all. A `detail` reappearing here means a tree was added to
  // paths.ts without a corresponding stanza in one of the two docs — exactly the drift
  // V-TREE-01 exists to name.
  test('calibrated current-state baseline against real documentation/architecture.md and README.md', () => {
    expect(checkTreeRegistry()).toEqual({ id: 'V-TREE-01', ok: true });
  });
});

describe('runChecks', () => {
  test('returns an array of length 1 whose single element has id V-TREE-01', () => {
    const results = runChecks();
    expect(results.length).toBe(1);
    expect(results[0].id).toBe('V-TREE-01');
  });
});

describe('COMMITTED_TARGET_TREES', () => {
  test('has exactly 8 entries', () => {
    expect(COMMITTED_TARGET_TREES.length).toBe(8);
  });
});

describe('standalone skill registry', () => {
  const today = ['agents', 'rules', 'skills/blackhole', 'skills/shadcn', 'hooks', 'workflows'].map((d) => `.claude/${d}`);

  test('with no standalone skills the generated dirs equal today six entries', () => {
    expect(claudeNativeGeneratedDirs([])).toEqual(today);
    expect(CLAUDE_NATIVE_GENERATED_DIRS).toEqual([...today, ...listStandaloneSkillNames().map((n) => `.claude/skills/${n}`)]);
  });

  test('a standalone skill name adds its .claude/skills dir and makes its files generated paths', () => {
    expect(claudeNativeGeneratedDirs(['fixture-skill'])).toEqual([...today, '.claude/skills/fixture-skill']);
    const paths = generatedBuildPaths(['fixture-skill']);
    expect(isGeneratedBuildPath('.claude/skills/fixture-skill/SKILL.md', paths)).toBe(true);
    expect(isGeneratedBuildPath('.claude/skills/fixture-skill/SKILL.md')).toBe(false);
  });
});
