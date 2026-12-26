import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { VCODES_PATH } from './enforcement-inventory.ts';
import { sha256Text } from './fixture-spec.ts';
import {
  type AuditModuleMeta,
  INLINED_AUDITS_DIR,
  ONDEMAND_AUDITS_DIR,
  composeAgentDoc,
  createLockBuildCache,
  extractScopedComposedSections,
  hashFile,
  owningModulesForRow,
  readVcodeRowLines,
  resolveGlob,
  scanAuditModules,
} from './lock-inputs.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function withTempRepo<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-lock-inputs-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('readVcodeRowLines', () => {
  it('extracts trimmed V-code rows and skips headers, short rows, and non-V rows', () => {
    withTempRepo((dir) => {
      const table = [
        '# V-Code Registry',
        '',
        '| Code | Rule | Severity | Enforcement site |',
        '|---|---|---|---|',
        '| V-SEC-01 | No SQL injection | BLOCK | `src/references/audits/security.md` |',
        '  | V-UX-01..02 | No slop values | WARN | `src/references/audits/ux.md` |  ',
        '| OTHER-01 | Ignored non-V row | WARN | `src/foo.md` |',
        '| V-SHORT-01 | Too few columns |',
        'Not a table line',
      ].join('\n');
      writeFile(dir, VCODES_PATH, table);

      const cache = createLockBuildCache();
      const lines = readVcodeRowLines(dir, cache);

      expect([...lines.keys()]).toEqual(['V-SEC-01', 'V-UX-01..02']);
      expect(lines.get('V-SEC-01')).toBe('| V-SEC-01 | No SQL injection | BLOCK | `src/references/audits/security.md` |');
      expect(lines.get('V-UX-01..02')).toBe('| V-UX-01..02 | No slop values | WARN | `src/references/audits/ux.md` |');
      expect(cache.vcodeLines).toBe(lines);
      expect(cache.fileHashes.get(path.resolve(dir, VCODES_PATH))).toBe(sha256Text(table));

      // Cached result is returned without re-reading disk
      writeFile(dir, VCODES_PATH, '| Code | Rule | Severity | Site |\n|---|---|---|---|\n');
      expect(readVcodeRowLines(dir, cache)).toBe(lines);
    });
  });

  it('throws FixtureError when the V-code table file is missing', () => {
    withTempRepo((dir) => {
      expect(() => readVcodeRowLines(dir)).toThrow(/V-code table.*is missing/);
    });
  });
});

describe('scanAuditModules & owningModulesForRow', () => {
  it('scans both inlined and on-demand audit directories sorted by filename and parses frontmatter', () => {
    withTempRepo((dir) => {
      writeFile(
        dir,
        `${INLINED_AUDITS_DIR}/z-sec.md`,
        '---\nsection: Security Audit\nvcodes: [V-SEC-01, V-SEC-02]\n---\nBody\n',
      );
      writeFile(
        dir,
        `${INLINED_AUDITS_DIR}/a-ux.md`,
        '---\nsection: UX Audit\nvcodes: [V-UX-01]\n---\nBody\n',
      );
      writeFile(dir, `${INLINED_AUDITS_DIR}/ignore.txt`, 'not markdown');
      writeFile(
        dir,
        `${ONDEMAND_AUDITS_DIR}/perf.md`,
        '---\nsection: Perf Module\nvcodes: [V-PERF-01]\n---\nBody\n',
      );

      const cache = createLockBuildCache();
      const modules = scanAuditModules(dir, cache);

      expect(modules).toEqual([
        { relPath: `${INLINED_AUDITS_DIR}/a-ux.md`, vcodes: ['V-UX-01'], section: 'UX Audit' },
        { relPath: `${INLINED_AUDITS_DIR}/z-sec.md`, vcodes: ['V-SEC-01', 'V-SEC-02'], section: 'Security Audit' },
        { relPath: `${ONDEMAND_AUDITS_DIR}/perf.md`, vcodes: ['V-PERF-01'], section: 'Perf Module' },
      ]);
      expect(cache.auditModules).toBe(modules);
      expect(cache.fileHashes.has(path.resolve(dir, `${INLINED_AUDITS_DIR}/a-ux.md`))).toBe(true);
      expect(cache.fileHashes.has(path.resolve(dir, `${ONDEMAND_AUDITS_DIR}/perf.md`))).toBe(true);

      // Returns empty list cleanly when neither directory exists
      withTempRepo((emptyDir) => {
        expect(scanAuditModules(emptyDir)).toEqual([]);
      });
    });
  });

  it('matches owning modules by direct V-code and expanded range keys', () => {
    const modules: AuditModuleMeta[] = [
      { relPath: 'src/references/audits/sec.md', vcodes: ['V-SEC-01', 'V-SEC-02'], section: 'Security' },
      { relPath: 'src/references/audits/ux.md', vcodes: ['V-UX-03'], section: 'UX' },
    ];

    expect(owningModulesForRow('V-SEC-01', modules).map((m) => m.relPath)).toEqual([
      'src/references/audits/sec.md',
    ]);
    expect(owningModulesForRow('V-SEC-01/02', modules).map((m) => m.relPath)).toEqual([
      'src/references/audits/sec.md',
    ]);
    expect(owningModulesForRow('V-NONE-99', modules)).toEqual([]);
  });
});

describe('extractScopedComposedSections', () => {
  const composed = [
    '# Reviewer',
    '',
    '## Overview',
    'Mentions V-SEC-01 in overview, not an h3 section.',
    '',
    '### `Security Audit` — Core',
    'Enforce parameterized queries.',
    '',
    '### UX Audit',
    'Check V-UX-01 placeholder strings.',
    '',
    '### Unrelated Checks',
    'Only covers V-OTHER-01.',
    '',
    '### Range Section',
    'Checks V-RANGE-02 specifically.',
    '',
  ].join('\n');

  it('extracts matching h3 sections by owning section title prefix or V-code token (including bundled keys)', () => {
    const owning: AuditModuleMeta[] = [
      { relPath: 'src/references/audits/sec.md', vcodes: ['V-SEC-01'], section: 'Security Audit' },
    ];

    const scoped = extractScopedComposedSections(composed, ['V-SEC-01', 'V-RANGE-01/02'], owning);
    expect(scoped).toContain('### `Security Audit` — Core');
    expect(scoped).toContain('### Range Section');
    expect(scoped).toContain('\n---\n');
    expect(scoped).not.toContain('### UX Audit');
    expect(scoped).not.toContain('### Unrelated Checks');
    expect(scoped).not.toContain('## Overview');
  });

  it('returns an empty string when no h3 section matches', () => {
    expect(extractScopedComposedSections(composed, ['V-MISSING-99'], [])).toBe('');
  });
});

describe('resolveGlob', () => {
  it('resolves exact files, wildcard patterns, regex-special characters, missing paths, and caches results', () => {
    withTempRepo((dir) => {
      writeFile(dir, 'src/references/audits/b.md', 'b');
      writeFile(dir, 'src/references/audits/a.md', 'a');
      writeFile(dir, 'src/references/audits/notes.txt', 'txt');
      fs.mkdirSync(path.join(dir, 'src/references/audits/subdir.md'), { recursive: true });
      writeFile(dir, 'docs/v1.0+draft.md', 'special');

      const cache = createLockBuildCache();
      expect(resolveGlob(dir, 'src/references/audits/*.md', cache)).toEqual([
        'src/references/audits/a.md',
        'src/references/audits/b.md',
      ]);
      expect(resolveGlob(dir, 'docs/v1.0+*.md', cache)).toEqual(['docs/v1.0+draft.md']);
      expect(resolveGlob(dir, 'src/references/audits/a.md', cache)).toEqual(['src/references/audits/a.md']);
      expect(resolveGlob(dir, 'src/references/audits/missing.md', cache)).toEqual([]);
      expect(resolveGlob(dir, 'does-not-exist/*.md', cache)).toEqual([]);

      // Cache prevents re-scanning after filesystem change
      writeFile(dir, 'src/references/audits/c.md', 'c');
      expect(resolveGlob(dir, 'src/references/audits/*.md', cache)).toEqual([
        'src/references/audits/a.md',
        'src/references/audits/b.md',
      ]);
    });
  });
});

describe('hashFile & composeAgentDoc', () => {
  it('hashes files with caching and loads agent docs under an external repoRoot', () => {
    withTempRepo((dir) => {
      writeFile(dir, 'src/references/part.md', 'Included rule body');
      writeFile(dir, 'src/agents/worker.md', '# Worker\nFollow V-SEC-01.\n');

      const cache = createLockBuildCache();
      const absPart = path.join(dir, 'src/references/part.md');
      const digest = hashFile(absPart, cache);
      expect(digest).toBe(sha256Text('Included rule body'));
      expect(cache.fileHashes.get(path.resolve(absPart))).toBe(digest);

      const composed = composeAgentDoc(dir, 'src/agents/worker.md', cache);
      expect(composed).toBe('# Worker\nFollow V-SEC-01.\n');
      expect(cache.composedAgents.get('src/agents/worker.md')).toBe(composed);

      // Cached value is served without re-reading disk
      writeFile(dir, 'src/agents/worker.md', '# Worker\nChanged\n');
      expect(composeAgentDoc(dir, 'src/agents/worker.md', cache)).toBe(composed);

      expect(() => composeAgentDoc(dir, 'src/agents/missing.md')).toThrow(/does not exist/);
    });
  });

  it('expands includes for the real repository root via readComposedAgentDoc and caches the result', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
    const cache = createLockBuildCache();
    const composed = composeAgentDoc(repoRoot, 'src/agents/reviewer.md', cache);
    expect(composed.length).toBeGreaterThan(0);
    expect(composed).not.toContain('{{INCLUDE:');
    expect(cache.composedAgents.get('src/agents/reviewer.md')).toBe(composed);
  });

  it('expands {{INCLUDE:<dir>/*}} markers for declared sites under an external repoRoot (#3529)', () => {
    withTempRepo((dir) => {
      writeFile(
        dir,
        `${INLINED_AUDITS_DIR}/02-ux.md`,
        '---\nsection: UX Audit\nvcodes: [V-UX-01]\n---\n### UX Audit\nFlag placeholder copy (V-UX-01).\n',
      );
      writeFile(
        dir,
        `${INLINED_AUDITS_DIR}/01-security.md`,
        '---\nsection: Security Audit\nvcodes: [V-SEC-01]\n---\n### Security Audit\nReject raw SQL (V-SEC-01).\n',
      );
      writeFile(
        dir,
        'src/agents/reviewer.md',
        '# Reviewer\n\n## Audits\n{{INCLUDE:references/audits/*}}\n',
      );

      const composed = composeAgentDoc(dir, 'src/agents/reviewer.md');
      expect(composed).not.toContain('{{INCLUDE:');
      expect(composed).not.toContain('vcodes: [V-SEC-01]');
      expect(composed).toContain('### Security Audit\nReject raw SQL (V-SEC-01).');
      expect(composed).toContain('### UX Audit\nFlag placeholder copy (V-UX-01).');
      expect(composed.indexOf('### Security Audit')).toBeLessThan(composed.indexOf('### UX Audit'));

      // Downstream scoped section extraction sees the inlined h3 sections and detects edits
      const owning = owningModulesForRow('V-SEC-01', scanAuditModules(dir));
      const scopedBefore = extractScopedComposedSections(composed, ['V-SEC-01'], owning);
      expect(scopedBefore).toContain('### Security Audit');
      expect(scopedBefore).toContain('Reject raw SQL (V-SEC-01).');
      expect(scopedBefore).not.toContain('### UX Audit');

      writeFile(
        dir,
        `${INLINED_AUDITS_DIR}/01-security.md`,
        '---\nsection: Security Audit\nvcodes: [V-SEC-01]\n---\n### Security Audit\nReject raw SQL and string interpolation (V-SEC-01).\n',
      );
      const composedAfter = composeAgentDoc(dir, 'src/agents/reviewer.md');
      const scopedAfter = extractScopedComposedSections(composedAfter, ['V-SEC-01'], owning);
      expect(scopedAfter).not.toBe(scopedBefore);
      expect(scopedAfter).toContain('string interpolation');

      // Relative repoRoot path also resolves and expands identically
      const relRepoRoot = path.relative(process.cwd(), dir);
      expect(composeAgentDoc(relRepoRoot, 'src/agents/reviewer.md')).toBe(composedAfter);
    });
  });

  it('keeps the declared-site gate and fail-loud missing-dir behavior for external repoRoots (#3529)', () => {
    withTempRepo((dir) => {
      writeFile(
        dir,
        `${INLINED_AUDITS_DIR}/01-security.md`,
        '### Security Audit\nReject raw SQL (V-SEC-01).\n',
      );
      // Undeclared site must NOT expand even when the target directory exists
      const rawWorker = '# Worker\n{{INCLUDE:references/audits/*}}\n';
      writeFile(dir, 'src/agents/worker.md', rawWorker);
      expect(composeAgentDoc(dir, 'src/agents/worker.md')).toBe(rawWorker);

      // Declared site pointing at a missing include directory must throw loudly with external-root-relative path
      writeFile(dir, 'src/agents/reviewer.md', '# Reviewer\n{{INCLUDE:references/missing-dir/*}}\n');
      expect(() => composeAgentDoc(dir, 'src/agents/reviewer.md')).toThrow(
        /in src\/agents\/reviewer\.md names a directory that does not exist or has zero \.md files: references\/missing-dir/,
      );
    });
  });
});
