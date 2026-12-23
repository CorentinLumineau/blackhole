import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { walkMdFilesAbs } from './lib/check-common.ts';
import {
  extractMarkdownLinkTargets,
  findCompiledDeadMarkdownLinks,
  findDeadMarkdownLinks,
  findAdrCrossReferenceErrors,
  findLinkErrors,
} from './checks/links.check.ts';
import { PATHS_OUTSIDE_THIS_REPO } from './lib/cited-paths.ts';
import { makeTempDir } from './lib/fs.ts';

// The recursive walk itself (nested/symlink/hidden/empty cases, incl. the #216 EISDIR
// regression) is exercised against the shared primitive in scripts/lib/fs.test.ts. This suite
// keeps only a thin-wrapper contract check: walkMdFilesAbs still filters to .md files.
describe('walkMdFilesAbs', () => {
  test('filters to .md files only and ignores non-.md siblings', () => {
    const dir = makeTempDir('blackhole-verify-vcode-test');
    try {
      fs.writeFileSync(path.join(dir, 'top-level.md'), '# top\nV-TOP-01\n');
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'not markdown');
      fs.mkdirSync(path.join(dir, 'nested'));
      fs.writeFileSync(path.join(dir, 'nested', 'child.md'), '# nested\nV-NESTED-01\n');

      const files = walkMdFilesAbs(dir);
      expect(files.sort()).toEqual(
        [path.join(dir, 'top-level.md'), path.join(dir, 'nested', 'child.md')].sort()
      );

      const corpus = files.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');
      expect(corpus).toContain('V-TOP-01');
      expect(corpus).toContain('V-NESTED-01');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns [] for a directory that does not exist', () => {
    const dir = makeTempDir('blackhole-verify-vcode-test');
    try {
      expect(walkMdFilesAbs(path.join(dir, 'does-not-exist'))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// V-LINK-01 (ADR-007 T4/R7): markdown cross-reference integrity — src/**/*.md link targets
// resolve on disk, and documentation/decisions/*.md ADR cross-references resolve locally.
describe('extractMarkdownLinkTargets', () => {
  test('extracts relative link targets, skipping fenced code, http(s)/mailto, and anchor-only links', () => {
    const content = [
      'See [a](./a.md) and [b](../hunt/quickwins.md).',
      '```md',
      '[fenced](./should-be-skipped.md)',
      '```',
      'External [site](https://example.com), [mail](mailto:a@b.com), [anchor](#section) are skipped.',
    ].join('\n');

    expect(extractMarkdownLinkTargets(content)).toEqual([
      { line: 1, target: './a.md' },
      { line: 1, target: '../hunt/quickwins.md' },
    ]);
  });
});

describe('findDeadMarkdownLinks', () => {
  test('a same-directory relative link that resolves to an existing file passes', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      fs.writeFileSync(path.join(dir, 'b.md'), '# b');
      expect(findDeadMarkdownLinks(path.join(dir, 'a.md'), '[b](./b.md)')).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a ../hunt/-style relative link that resolves to an existing file passes', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      fs.mkdirSync(path.join(dir, 'hunt'));
      fs.writeFileSync(path.join(dir, 'hunt', 'quickwins.md'), '# quickwins');
      fs.mkdirSync(path.join(dir, 'references'));
      const content = '[quickwins](../hunt/quickwins.md)';
      expect(findDeadMarkdownLinks(path.join(dir, 'references', 'a.md'), content)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a dead link fails naming the exact file and line', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      const content = '# Title\n\n[missing](./does-not-exist.md)';
      const errors = findDeadMarkdownLinks(path.join(dir, 'a.md'), content, 'src/a.md');
      expect(errors).toEqual(['src/a.md:3: dead link -> ./does-not-exist.md']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findLinkErrors', () => {
  test('a dead link is found once in each living document, inside and outside src/, and in no history', () => {
    const dir = makeTempDir('blackhole-verify-living-links-test');
    try {
      const cited = Object.keys(PATHS_OUTSIDE_THIS_REPO).map((p) => `\`${p}\``).join(' ');
      const judged = ['README.md', 'documentation/runbooks/a.md', 'src/references/b.md'];
      for (const rel of [...judged, 'documentation/plans/plan-c.md']) {
        fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), `${cited}\n[gone](./gone.md)\n`);
      }
      expect(findLinkErrors(dir).sort()).toEqual(judged.map((rel) => `${rel}:2: dead link -> ./gone.md`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findAdrCrossReferenceErrors', () => {
  test('a stale related: frontmatter entry fails', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      const decisionsDir = path.join(dir, 'documentation', 'decisions');
      fs.mkdirSync(decisionsDir, { recursive: true });
      fs.writeFileSync(
        path.join(decisionsDir, 'ADR-001-example.md'),
        '---\nrelated:\n  - documentation/decisions/does-not-exist.md\n---\n\n# ADR-001: Example\n',
      );

      expect(findAdrCrossReferenceErrors(dir)).toEqual([
        'documentation/decisions/ADR-001-example.md: related: entry does not exist -> documentation/decisions/does-not-exist.md',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a valid related: entry and a self-resolving inline ADR-NNN mention pass', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      const decisionsDir = path.join(dir, 'documentation', 'decisions');
      fs.mkdirSync(decisionsDir, { recursive: true });
      fs.writeFileSync(path.join(decisionsDir, 'ADR-001-example.md'), '---\n---\n\n# ADR-001: Example\n');
      fs.writeFileSync(
        path.join(decisionsDir, 'ADR-002-example.md'),
        '---\nrelated:\n  - documentation/decisions/ADR-001-example.md\n---\n\nSee [ADR-001](ADR-001-example.md).\n',
      );

      expect(findAdrCrossReferenceErrors(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an inline ADR-NNN mention with no local file fails unless allowlisted', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      const decisionsDir = path.join(dir, 'documentation', 'decisions');
      fs.mkdirSync(decisionsDir, { recursive: true });
      fs.writeFileSync(
        path.join(decisionsDir, 'ADR-001-example.md'),
        '# ADR-001: Example\n\nSee ADR-099 (external) and ADR-100 (unresolved).\n',
      );

      expect(findAdrCrossReferenceErrors(dir, new Set(['099']))).toEqual([
        'documentation/decisions/ADR-001-example.md: inline mention of ADR-100 does not resolve to a local documentation/decisions/ADR-100-*.md file',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns [] when documentation/decisions does not exist (e.g. a repo fixture without ADRs)', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      expect(findAdrCrossReferenceErrors(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Regression guard for the ADR-016 / mercure-ADR-103 cross-repo reference. ADR-016 cites
  // mercure's ADR-103 (a different repo's ADR numbering), which can never resolve to a local
  // documentation/decisions/ADR-103-*.md. Asserted two-directionally so the allowlist entry
  // cannot silently rot: present in the real default set, and still reported without it.
  test("the default allowlist treats mercure's ADR-103 as external, and still reports it when absent", () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      const decisionsDir = path.join(dir, 'documentation', 'decisions');
      fs.mkdirSync(decisionsDir, { recursive: true });
      fs.writeFileSync(
        path.join(decisionsDir, 'ADR-016-example.md'),
        '# ADR-016: Example\n\nAdoption decision for the architecture defined in mercure ADR-103.\n',
      );

      // Direction 1: the real default allowlist (EXTERNAL_ADR_REFS) must carry '103'.
      expect(findAdrCrossReferenceErrors(dir)).toEqual([]);

      // Direction 2: the underlying check still fires when '103' is not allowlisted.
      expect(findAdrCrossReferenceErrors(dir, new Set())).toEqual([
        'documentation/decisions/ADR-016-example.md: inline mention of ADR-103 does not resolve to a local documentation/decisions/ADR-103-*.md file',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a V-ADR-NN vcode id mention is not mistaken for an ADR document reference', () => {
    const dir = makeTempDir('blackhole-verify-adr-link-test');
    try {
      const decisionsDir = path.join(dir, 'documentation', 'decisions');
      fs.mkdirSync(decisionsDir, { recursive: true });
      fs.writeFileSync(
        path.join(decisionsDir, 'ADR-007-example.md'),
        '# ADR-007: Example\n\nSee scripts/checks/adr-supersession.check.ts (V-ADR-06).\n',
      );

      expect(findAdrCrossReferenceErrors(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findCompiledDeadMarkdownLinks', () => {
  test('detects dead links in compiled output trees and passes when all compiled links resolve', () => {
    const dir = makeTempDir('blackhole-verify-compiled-links');
    try {
      fs.mkdirSync(path.join(dir, 'templates', 'companion-files'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'templates', 'companion-files', 'README.md'), '# README\n');
      fs.mkdirSync(path.join(dir, 'skills', 'blackhole'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), 'See [README](../templates/companion-files/README.md).\n');
      fs.writeFileSync(
        path.join(dir, 'skills', 'blackhole', 'SKILL.md'),
        'See [README](../../templates/companion-files/README.md).\n',
      );

      expect(findCompiledDeadMarkdownLinks(dir)).toEqual([
        'SKILL.md:1: dead link -> ../templates/companion-files/README.md',
      ]);

      fs.writeFileSync(path.join(dir, 'SKILL.md'), 'See [README](templates/companion-files/README.md).\n');
      expect(findCompiledDeadMarkdownLinks(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

