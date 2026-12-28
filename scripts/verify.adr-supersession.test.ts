import { describe, expect, test, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import {
  collectDeclaredSupersessionViolations,
  collectPhraseScanViolations,
  extractPhraseScanCitations,
  extractSupersedesAdrDeclaration,
  findDeclaredSupersessionViolations,
  findPhraseScanViolations,
  hasPostAcceptanceAmendmentCitingIssue,
  hasPostAcceptanceAmendmentSection,
  runChecks,
} from './checks/adr-supersession.check.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { root } from './checks/check-utils.ts';

// V-ADR-06: two legs closing the RC-E self-disclosure gap — an ADR reversal accepted in
// practice but recorded only in a gitignored plan file. Pure extraction/comparison functions are
// tested against synthetic string fixtures (matching verify.vocabulary.test.ts's convention);
// the filesystem-backed collectors use withTempDir (matching adr-status/doc-health's own
// existence-gate and end-to-end coverage).

const AMENDED_ADR = `---
type: adr
status: accepted
---

# ADR-007: Fixture

## References

## Post-acceptance amendments

- 2026-09-02 — #712 reverses R3′, splitting orchestrator.md (accepted, condition: budgeted).
`;

const UNAMENDED_ADR = `---
type: adr
status: accepted
---

# ADR-007: Fixture

## References
`;

describe('extractSupersedesAdrDeclaration', () => {
  test('parses a bracketed ADR list', () => {
    const plan = `---\nissue: #712\nsupersedes_adr: [ADR-007, ADR-009]\n---\n`;
    expect(extractSupersedesAdrDeclaration(plan)).toEqual(['ADR-007', 'ADR-009']);
  });

  test('null value declares nothing', () => {
    const plan = `---\nissue: #712\nsupersedes_adr: null\n---\n`;
    expect(extractSupersedesAdrDeclaration(plan)).toEqual([]);
  });

  test('absent key declares nothing', () => {
    const plan = `---\nissue: #712\n---\n`;
    expect(extractSupersedesAdrDeclaration(plan)).toEqual([]);
  });

  test('single-entry list', () => {
    const plan = `---\nissue: #712\nsupersedes_adr: [ADR-007]\n---\n`;
    expect(extractSupersedesAdrDeclaration(plan)).toEqual(['ADR-007']);
  });
});

describe('hasPostAcceptanceAmendmentSection / hasPostAcceptanceAmendmentCitingIssue', () => {
  test('detects the section', () => {
    expect(hasPostAcceptanceAmendmentSection(AMENDED_ADR)).toBe(true);
    expect(hasPostAcceptanceAmendmentSection(UNAMENDED_ADR)).toBe(false);
  });

  test('a mention of the heading in prose is not the section', () => {
    const adr = `${UNAMENDED_ADR}\nLog it as a dated \`## Post-acceptance amendments\` entry on ADR-009 (#712).\n`;
    expect(hasPostAcceptanceAmendmentSection(adr)).toBe(false);
    expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#712')).toBe(false);
  });

  test('a heading inside a fenced code block is not the section', () => {
    const adr = `${UNAMENDED_ADR}\n\`\`\`markdown\n## Post-acceptance amendments\n\n- #712\n\`\`\`\n`;
    expect(hasPostAcceptanceAmendmentSection(adr)).toBe(false);
    expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#712')).toBe(false);
  });

  test('a prose mention before the real section does not hide the section', () => {
    const adr = AMENDED_ADR.replace(
      '## References',
      'ADR-009 has no `## Post-acceptance amendments` section (#999).\n\n## References',
    );
    expect(hasPostAcceptanceAmendmentSection(adr)).toBe(true);
    expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#712')).toBe(true);
    expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#999')).toBe(false);
  });

  test('an issue cited after the section ends does not count', () => {
    const adr = `${AMENDED_ADR}\n## Notes\n\n- #999\n`;
    expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#712')).toBe(true);
    expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#999')).toBe(false);
  });

  test('a section heading with CRLF line endings is found', () => {
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR.replaceAll('\n', '\r\n'), '#712')).toBe(true);
  });

  test('citing issue matches when the section names the issue', () => {
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, '#712')).toBe(true);
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, '712')).toBe(true);
  });

  test('a section present but citing a different issue does not match', () => {
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, '#999')).toBe(false);
  });

  test('no section at all does not match', () => {
    expect(hasPostAcceptanceAmendmentCitingIssue(UNAMENDED_ADR, '#712')).toBe(false);
  });

  test('prefix-match discriminator: #7120 does not satisfy a check for #712', () => {
    const adrCiting7120 = `---\ntype: adr\nstatus: accepted\n---\n\n# ADR-007: Fixture\n\n## Post-acceptance amendments\n\n- 2026-09-02 — #7120 reverses R3′, splitting orchestrator.md.\n`;
    expect(hasPostAcceptanceAmendmentCitingIssue(adrCiting7120, '#712')).toBe(false);
    expect(hasPostAcceptanceAmendmentCitingIssue(adrCiting7120, '712')).toBe(false);
    expect(hasPostAcceptanceAmendmentCitingIssue(adrCiting7120, '#7120')).toBe(true);
    expect(hasPostAcceptanceAmendmentCitingIssue(adrCiting7120, '7120')).toBe(true);
  });

  test('matches #712 followed by punctuation or end of text in both #712 and 712 forms', () => {
    for (const citation of ['#712', '(#712)', '#712.', '#712:']) {
      const adr = `---\ntype: adr\nstatus: accepted\n---\n\n# ADR-007: Fixture\n\n## Post-acceptance amendments\n\n- 2026-09-02 — ${citation}\n`;
      expect(hasPostAcceptanceAmendmentCitingIssue(adr, '#712')).toBe(true);
      expect(hasPostAcceptanceAmendmentCitingIssue(adr, '712')).toBe(true);
    }
  });

  test('an issueRef padded with spaces matches like the bare one', () => {
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, ' 712 ')).toBe(true);
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, ' #712')).toBe(true);
  });

  test('empty, blank, or bare-# issueRef does not match', () => {
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, '')).toBe(false);
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, '   ')).toBe(false);
    expect(hasPostAcceptanceAmendmentCitingIssue(AMENDED_ADR, '#')).toBe(false);
  });
});

describe('findDeclaredSupersessionViolations (leg 1)', () => {
  test('a declared ADR with a matching, issue-citing amendment passes', () => {
    const entries = [{ issueRef: '#712', declaredAdrs: ['ADR-007'] }];
    const adrContents = new Map([['ADR-007', AMENDED_ADR]]);
    expect(findDeclaredSupersessionViolations(entries, adrContents)).toEqual([]);
  });

  test('a declared ADR with no amendments section fails, naming plan and ADR', () => {
    const entries = [{ issueRef: '#712', declaredAdrs: ['ADR-007'] }];
    const adrContents = new Map([['ADR-007', UNAMENDED_ADR]]);
    expect(findDeclaredSupersessionViolations(entries, adrContents)).toEqual([{ issueRef: '#712', adr: 'ADR-007' }]);
  });

  test('a declared ADR whose file could not be resolved fails', () => {
    const entries = [{ issueRef: '#712', declaredAdrs: ['ADR-999'] }];
    const adrContents = new Map<string, string | undefined>([['ADR-999', undefined]]);
    expect(findDeclaredSupersessionViolations(entries, adrContents)).toEqual([{ issueRef: '#712', adr: 'ADR-999' }]);
  });
});

describe('extractPhraseScanCitations (leg 2)', () => {
  test('a prose reversal announcement is captured with its line number', () => {
    const content = 'line one\nintentionally supersedes ADR-007 for reasons\nline three';
    expect(extractPhraseScanCitations(content)).toEqual([{ line: 2, adr: 'ADR-007' }]);
  });

  test('"do not amend ADR-NNN" is captured', () => {
    expect(extractPhraseScanCitations('please do not amend ADR-012 going forward')).toEqual([
      { line: 1, adr: 'ADR-012' },
    ]);
  });

  test('the frontmatter key form `supersedes: <path>` is not captured', () => {
    expect(extractPhraseScanCitations('supersedes: decisions/ADR-009-old.md')).toEqual([]);
  });

  test('a trigger word with no ADR reference on the line is not captured', () => {
    expect(extractPhraseScanCitations('this supersedes the old approach entirely.')).toEqual([]);
  });

  test('the ADR reference must be in the same sentence as the trigger word', () => {
    const content = 'this reverses an old decision. ADR-020 is unrelated to that sentence.';
    expect(extractPhraseScanCitations(content)).toEqual([]);
  });

  test('this check\'s own vcode id is not mistaken for an ADR document reference', () => {
    const content = 'this plan reverses a decision, triggering V-ADR-06 leg 2.';
    expect(extractPhraseScanCitations(content)).toEqual([]);
  });
});

describe('findPhraseScanViolations (leg 2)', () => {
  test('a citation whose ADR has the amendments section passes', () => {
    const citations = [{ relPath: 'src/x.md', line: 5, adr: 'ADR-007' }];
    const adrHasAmendment = new Map([['ADR-007', true]]);
    expect(findPhraseScanViolations(citations, adrHasAmendment)).toEqual([]);
  });

  test('a citation whose ADR lacks the section fails, naming file:line', () => {
    const citations = [{ relPath: 'src/x.md', line: 5, adr: 'ADR-007' }];
    const adrHasAmendment = new Map([['ADR-007', false]]);
    expect(findPhraseScanViolations(citations, adrHasAmendment)).toEqual(citations);
  });
});

describe('collectDeclaredSupersessionViolations (leg 1, filesystem-backed)', () => {
  test('absent .blackhole/plans/ directory is a logged no-op, not a failure', () => {
    withTempDir('adr-supersession-', (dir) => {
      expect(collectDeclaredSupersessionViolations(dir)).toEqual([]);
    });
  });

  test('a declared ADR with a matching amendment produces no violation', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'plans', 'issue-712.md'),
        `---\nissue: #712\nsupersedes_adr: [ADR-007]\n---\n`,
      );
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'), AMENDED_ADR);
      expect(collectDeclaredSupersessionViolations(dir)).toEqual([]);
    });
  });

  test('a declared ADR with no matching amendment produces a violation', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'plans', 'issue-712.md'),
        `---\nissue: #712\nsupersedes_adr: [ADR-007]\n---\n`,
      );
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'), UNAMENDED_ADR);
      expect(collectDeclaredSupersessionViolations(dir)).toEqual([{ issueRef: '#712', adr: 'ADR-007' }]);
    });
  });

  // Characterization tests for the private findAdrFileByNumber lookup, exercised indirectly
  // through collectDeclaredSupersessionViolations — pinned baseline before issue #903 extracts
  // it into lib/check-common.ts (must reproduce all three cases unchanged).
  test('a not-found ADR reference produces a violation (undefined content), never throws (findAdrFileByNumber characterization)', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'plans', 'issue-712.md'),
        `---\nissue: #712\nsupersedes_adr: [ADR-042]\n---\n`,
      );
      expect(collectDeclaredSupersessionViolations(dir)).toEqual([{ issueRef: '#712', adr: 'ADR-042' }]);
    });
  });

  test('prefix-match discriminator: ADR-007 resolves only ADR-007-foo.md, never ADR-0071-bar.md (findAdrFileByNumber characterization)', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'plans', 'issue-712.md'),
        `---\nissue: #712\nsupersedes_adr: [ADR-007]\n---\n`,
      );
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-foo.md'), AMENDED_ADR);
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-0071-bar.md'), UNAMENDED_ADR);
      // AMENDED_ADR (ADR-007-foo.md) cites #712 — must resolve with zero violations. A naive
      // .startsWith(adrRef)/.includes(adrRef) match could instead resolve ADR-0071-bar.md
      // (UNAMENDED_ADR, no citation), which would incorrectly report a violation.
      expect(collectDeclaredSupersessionViolations(dir)).toEqual([]);
    });
  });

  test('a missing documentation/decisions/ directory produces a violation, never an ENOENT throw (findAdrFileByNumber characterization)', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, '.blackhole', 'plans'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.blackhole', 'plans', 'issue-712.md'),
        `---\nissue: #712\nsupersedes_adr: [ADR-007]\n---\n`,
      );
      expect(collectDeclaredSupersessionViolations(dir)).toEqual([{ issueRef: '#712', adr: 'ADR-007' }]);
    });
  });
});

describe('collectPhraseScanViolations (leg 2, filesystem-backed)', () => {
  test('a tracked file outside documentation/decisions/ with an undisclosed reversal fails', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, 'src', 'references'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'src', 'references', 'note.md'),
        'This PR intentionally supersedes ADR-007 without a recorded amendment.',
      );
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'), UNAMENDED_ADR);
      const violations = collectPhraseScanViolations(dir);
      expect(violations).toEqual([{ relPath: 'src/references/note.md', line: 1, adr: 'ADR-007' }]);
    });
  });

  test('the same file passes once the ADR carries the amendments section', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, 'src', 'references'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'src', 'references', 'note.md'),
        'This PR intentionally supersedes ADR-007, recorded below.',
      );
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'), AMENDED_ADR);
      expect(collectPhraseScanViolations(dir)).toEqual([]);
    });
  });

  test('documentation/decisions/ files are excluded even when they contain the phrase', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'),
        'ADR-007 intentionally supersedes ADR-003 in this very file.',
      );
      expect(collectPhraseScanViolations(dir)).toEqual([]);
    });
  });

  // Issue #766: root companion files (ARCHITECTURE.md, AGENTS.md, README.md) sit outside both
  // src/**/*.md and documentation/**/*.md, so pre-fix they are never scanned at all — this test
  // must fail against the pre-fix collectPhraseScanViolations (no violation returned).
  test('an undisclosed reversal in root ARCHITECTURE.md is scanned', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'ARCHITECTURE.md'),
        'This constraint intentionally supersedes ADR-007 without a recorded amendment.',
      );
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'), UNAMENDED_ADR);
      const violations = collectPhraseScanViolations(dir);
      expect(violations).toEqual([{ relPath: 'ARCHITECTURE.md', line: 1, adr: 'ADR-007' }]);
    });
  });

  // Proves the explicit-file-list approach (not a repo-root walk) — a build-output dist copy of
  // ARCHITECTURE.md under .claude/ must not be double-counted alongside the root original.
  test('a .claude/ dist copy of ARCHITECTURE.md is not double-counted', () => {
    withTempDir('adr-supersession-', (dir) => {
      fs.mkdirSync(path.join(dir, 'documentation', 'decisions'), { recursive: true });
      fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
      const phrase = 'This constraint intentionally supersedes ADR-007 without a recorded amendment.';
      fs.writeFileSync(path.join(dir, 'ARCHITECTURE.md'), phrase);
      fs.writeFileSync(path.join(dir, '.claude', 'ARCHITECTURE.md'), phrase);
      fs.writeFileSync(path.join(dir, 'documentation', 'decisions', 'ADR-007-fixture.md'), UNAMENDED_ADR);
      const violations = collectPhraseScanViolations(dir);
      expect(violations).toEqual([{ relPath: 'ARCHITECTURE.md', line: 1, adr: 'ADR-007' }]);
    });
  });
});

describe('checkAdrSupersession / runChecks (V-ADR-06, live tree)', () => {
  test('the live repo tree passes both legs', () => {
    const results = runChecks();
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('V-ADR-06');
    expect(results[0].ok).toBe(true);
  });

  // Risk 6 (plan § Execution Strategy) — the new blackhole-vcodes.md V-ADR-06 row describes the
  // check's own trigger phrases; guard against it self-triggering leg 2.
  test('blackhole-vcodes.md is scanned and produces no self-triggering citation', () => {
    const content = fs.readFileSync(path.join(root, 'src', 'references', 'blackhole-vcodes.md'), 'utf-8');
    expect(extractPhraseScanCitations(content)).toEqual([]);
  });
});

describe('runChecks refusal', () => {
  test('reports the file, line and ADR of a reversal that no amendment records', () => {
    const real = fs.readFileSync.bind(fs);
    const spy = spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      const content = (real as (...args: unknown[]) => unknown)(file, ...rest);
      return String(file) === path.join(root, 'ARCHITECTURE.md')
        ? `This supersedes ADR-9999 without a record.\n${String(content)}`
        : content;
    }) as typeof fs.readFileSync);
    try {
      expect(runChecks()).toEqual([
        { id: 'V-ADR-06', ok: false, detail: 'undisclosed ADR reversal phrasing: ARCHITECTURE.md:1 (ADR-9999)' },
      ]);
    } finally {
      spy.mockRestore();
    }
  });
});
