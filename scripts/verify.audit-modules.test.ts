import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import {
  AUDIT_MODULE_DIR,
  ONDEMAND_AUDIT_MODULE_DIR,
  checkPlannerTracks,
  collectPlannerCitationTexts,
  documentedCodes,
  findTriggerGlobDrift,
  findTriggerTableDrift,
  findAuditModuleCountDrift,
  findAuditRegistryDrift,
  findUncodedSeverityFindings,
  loadAuditModules,
  parseAuditModuleVcodes,
  reviewerSitedCodes,
  runChecks,
} from './checks/audit-modules.check.ts';
import { PLANNER_TRACK_MODULE_COUNT, REVIEWER_AUDIT_MODULE_COUNT, REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT } from './lib/build/facts.ts';
import { PLANNER_TRACK_MODULE_DIR } from './lib/check-common.ts';
import { AUDIT_MODULE_TRIGGERS, DOCS_ONLY_DECLARED_SIGNALS, DOCS_ONLY_GATE_LEAD, type AuditContext } from './lib/audit-module-triggers.ts';
import { findDocsOnlySignalDrift } from './lib/docs-only-signal-drift.ts';
import { makeTempDir } from './lib/fs.ts';
import { findOnDemandStubDrift, findPlannerTrackDrift, findStalePlannerSectionCitations } from './lib/on-demand-stubs.ts';

// ADR-034 / V-AUDIT-01. Every leg below is driven first with a registry that is deliberately
// broken (red) and then with the corresponding healthy shape (green), so the check demonstrates
// it can fail on its own inputs rather than only ever being observed passing (V-UNFALSIFIABLE-01).
// The environment each leg names is the live pair the check reads in production: the audit-module
// directory's `vcodes:` frontmatter and `blackhole-vcodes.md`'s enforcement-site column.

const mod = (file: string, vcodes: string[]) => ({ file, vcodes });

const TABLE = [
  '| Code | Rule | Severity | Primary enforcement site |',
  '|------|------|----------|--------------------------|',
  '| V-ALPHA-01 | Alpha rule | BLOCK | reviewer.md § Alpha Audit |',
  '| V-BETA-01/02 | Beta rule | WARN | reviewer.md § Beta Audit |',
  '| V-GAMMA-01 | Gamma rule | BLOCK | implementer.md § Gamma Gate + reviewer.md § Gamma Backstop |',
  '| V-DELTA-01 | Delta rule | WARN | scripts/checks/delta.check.ts |',
].join('\n');

describe('parseAuditModuleVcodes', () => {
  test('reads a YAML flow sequence out of module frontmatter', () => {
    const content = '---\nsection: Alpha Audit\nvcodes: [V-ALPHA-01, V-BETA-01]\n---\n### Alpha Audit\nbody\n';
    expect(parseAuditModuleVcodes(content)).toEqual(['V-ALPHA-01', 'V-BETA-01']);
  });

  test('an empty list and an absent key both yield no claimed codes', () => {
    expect(parseAuditModuleVcodes('---\nsection: Empty\nvcodes: []\n---\nbody\n')).toEqual([]);
    expect(parseAuditModuleVcodes('### No frontmatter at all\nbody\n')).toEqual([]);
  });
});

describe('reviewerSitedCodes / documentedCodes', () => {
  test('reviewer-sited selection expands combined keys and keeps compound sites', () => {
    expect(reviewerSitedCodes(TABLE)).toEqual(['V-ALPHA-01', 'V-BETA-01', 'V-BETA-02', 'V-GAMMA-01']);
  });

  test('documented set spans every row, reviewer-sited or not', () => {
    expect(documentedCodes(TABLE)).toContain('V-DELTA-01');
  });
});

describe('findAuditRegistryDrift (legs A and B)', () => {
  const sited = reviewerSitedCodes(TABLE);
  const table = documentedCodes(TABLE);
  const healthy = [mod('01-alpha.md', ['V-ALPHA-01']), mod('02-beta.md', ['V-BETA-01', 'V-BETA-02', 'V-GAMMA-01'])];

  test('red — a reviewer-sited code no module claims is reported by name', () => {
    const errors = findAuditRegistryDrift([mod('01-alpha.md', ['V-ALPHA-01'])], sited, table);
    expect(errors.some((e) => e.startsWith('V-GAMMA-01') && e.includes('claimed by no audit module'))).toBe(true);
  });

  test('red — a code claimed by two modules names both files', () => {
    const errors = findAuditRegistryDrift(
      [mod('01-alpha.md', ['V-ALPHA-01']), mod('02-beta.md', ['V-ALPHA-01', 'V-BETA-01', 'V-BETA-02', 'V-GAMMA-01'])],
      sited,
      table,
    );
    const contested = errors.find((e) => e.startsWith('V-ALPHA-01'));
    expect(contested).toContain('01-alpha.md');
    expect(contested).toContain('02-beta.md');
  });

  test('red — a claimed code with no table row is reported as absent from the table', () => {
    const errors = findAuditRegistryDrift([...healthy, mod('03-ghost.md', ['V-GHOST-99'])], sited, table);
    expect(errors.some((e) => e.startsWith('V-GHOST-99') && e.includes('absent from the V-code table'))).toBe(true);
  });

  test('red — an empty registry reports every reviewer-sited code rather than passing vacuously', () => {
    expect(findAuditRegistryDrift([], sited, table)).toHaveLength(sited.length);
  });

  test('green — exactly-once ownership of every reviewer-sited code passes', () => {
    expect(findAuditRegistryDrift(healthy, sited, table)).toEqual([]);
  });
});

describe('findAuditModuleCountDrift (leg C)', () => {
  test('red — a declared count above the directory count names both numbers', () => {
    const errors = findAuditModuleCountDrift(32, 31);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('32');
    expect(errors[0]).toContain('31');
    expect(errors[0]).toContain(AUDIT_MODULE_DIR);
  });

  test('red — a missing or empty module directory scans to zero and fails loudly', () => {
    expect(loadAuditModules(path.join(root, 'src/references/no-such-audits'))).toEqual([]);
    expect(findAuditModuleCountDrift(REVIEWER_AUDIT_MODULE_COUNT, 0)).toHaveLength(1);
  });

  test('green — matching counts pass', () => {
    expect(findAuditModuleCountDrift(32, 32)).toEqual([]);
  });
});

describe('runChecks live tree (V-AUDIT-01)', () => {
  test('every audit module on disk declares a non-empty vcodes list or an explicit empty one', () => {
    const modules = loadAuditModules(path.join(root, AUDIT_MODULE_DIR));
    expect(modules.length).toBe(REVIEWER_AUDIT_MODULE_COUNT);
    expect(loadAuditModules(path.join(root, ONDEMAND_AUDIT_MODULE_DIR)).length).toBe(REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT);
    for (const m of modules) {
      const content = fs.readFileSync(path.join(root, AUDIT_MODULE_DIR, m.file), 'utf-8');
      expect(content.includes('\nvcodes:'), `${m.file} has no vcodes: frontmatter key`).toBe(true);
    }
  });

  test('passes against the live reviewer audit-module registry', () => {
    const results = runChecks();
    expect(results.map((r) => r.id)).toEqual(['V-AUDIT-01', 'V-AUDIT-02']);
    expect(results[0].ok, results[0].detail).toBe(true);
  });

  test('passes against the live planner track-module registry (V-AUDIT-02)', () => {
    const planner = runChecks().find((r) => r.id === 'V-AUDIT-02');
    expect(planner?.ok, planner?.detail).toBe(true);
    expect(fs.readdirSync(path.join(root, PLANNER_TRACK_MODULE_DIR)).filter((f) => f.endsWith('.md')).length).toBe(PLANNER_TRACK_MODULE_COUNT);
  });
});

// Captured from `src/references/audits/` at plan_base_commit 732995fc, before the split: the module
// file names and the V-codes their `vcodes:` frontmatter claimed. A hand-copied snapshot on purpose —
// deriving it from the live tree would make the equality test unfalsifiable (V-UNFALSIFIABLE-01).
const PRE_SPLIT_MODULE_FILES = [
  '01-five-field-contract-plan-compliance.md',
  '02-tdd-testing-baselines.md',
  '03-code-quality-conventions.md',
  '04-security-checks.md',
  '05-integration-coherence.md',
  '06-improvement-discoveries-pareto.md',
  '07-pr-git-hygiene.md',
  '08-docs-only-execution-mode.md',
  '09-public-api-docs-currency.md',
  '10-companion-file-audit.md',
  '11-confidence-filtering-consolidation.md',
  '12-suggestion-proportionality-gate.md',
  '13-recheck-mode-compliance.md',
  '14-information-hierarchy-audit.md',
  '15-decision-record-audit.md',
  '16-threat-model-audit.md',
  '17-performance-budget-audit.md',
  '18-documentation-prose-factual-accuracy.md',
  '19-owner-ruling-violation-audit.md',
  '20-spec-change-gate.md',
  '21-ui-interpretation-gate-audit.md',
  '22-visual-evidence-audit.md',
  '23-test-integrity-audit.md',
  '24-independent-security-verification.md',
  '25-staged-artifact-carry-audit.md',
  '26-comment-discipline-audit.md',
  '27-doc-governance-judgment-audit.md',
  '28-actionman-workclaude-discipline-audit.md',
  '30-v-test09-hooks-claim-audit.md',
  '31-unfalsifiable-control-checklist.md',
  '32-executed-vs-reasoned-disclosure.md',
  '33-runtime-proof-audit.md',
];

const PRE_SPLIT_CLAIMED_VCODES = [
  'V-ADA-01',
  'V-ADA-02',
  'V-ADA-03',
  'V-ADA-04',
  'V-ADA-05',
  'V-ADA-06',
  'V-ADA-07',
  'V-API-01',
  'V-AUTO-02',
  'V-AUTO-03',
  'V-BRANCH-02',
  'V-CONFIG-01',
  'V-DOC-01',
  'V-DOC-03',
  'V-DOC-05',
  'V-DOC-06',
  'V-DOC-07',
  'V-DOC-08',
  'V-DOC-GOV-01',
  'V-DOC-GOV-02',
  'V-DOC-GOV-03',
  'V-DOC-GOV-04',
  'V-DOCFACT-01',
  'V-DOCSYNC-01',
  'V-DRY-01',
  'V-DRY-02',
  'V-DRY-03',
  'V-DRY-04',
  'V-FIX-01',
  'V-GIT-01',
  'V-GITFIX-01',
  'V-INT-01',
  'V-INT-02',
  'V-INT-03',
  'V-INT-04',
  'V-INT-05',
  'V-KISS-01',
  'V-KISS-02',
  'V-KISS-03',
  'V-PARETO-01',
  'V-PARETO-02',
  'V-PAT-01',
  'V-PAT-02',
  'V-PAT-03',
  'V-PAT-04',
  'V-PAT-05',
  'V-PERF-01',
  'V-PERF-02',
  'V-PROOF-01',
  'V-QA-LIVE-01',
  'V-RULE-01',
  'V-SCOPE-01',
  'V-SCOPE-02',
  'V-SCOPE-03',
  'V-SEC-01',
  'V-SEC-02',
  'V-SEC-03',
  'V-SEC-04',
  'V-SEC-11',
  'V-SEC-13',
  'V-SEC-14',
  'V-SOLID-01',
  'V-SOLID-02',
  'V-SOLID-03',
  'V-SOLID-04',
  'V-SOLID-05',
  'V-TEST-01',
  'V-TEST-02',
  'V-TEST-05',
  'V-TEST-09',
  'V-TEST-10',
  'V-TEST-11',
  'V-THREAT-01',
  'V-THREAT-02',
  'V-THREAT-03',
  'V-UI-01',
  'V-UNFALSIFIABLE-01',
  'V-UX-01',
  'V-UX-04',
  'V-UX-05',
  'V-UX-07',
  'V-UX-08',
  'V-UX-09',
  'V-UX-10',
  'V-VIS-01',
  'V-VIS-02',
  'V-YAGNI-01',
  'V-YAGNI-02',
  'V-YAGNI-03',
];

// Issue #1387 — on-demand audit modules. A module whose own first clause is a mechanical gate
// moves out of the inlined `audits/` directory into `audit-modules/`; `reviewer.md` keeps a
// hand-written stub per module. Leg D is what makes those stubs safe: without it a stub could
// lose its Read path or a V-code and the reviewer would silently stop running that audit.
const onDemand = (file: string, section: string, vcodes: string[]) => ({ file, section, vcodes });
const STUB_SRC = [
  '## On-demand audit modules',
  '### Alpha Audit (`V-ALPHA-01`)',
  '*   **Load when**: the plan has an `## Alpha` heading.',
  '*   **Read**: `{{AGENT_DIR}}/skills/blackhole/references/audit-modules/01-alpha.md`',
  '### Beta Audit (`V-BETA-01/02`)',
  '*   **Load when**: the diff touches `beta/**`.',
  '*   **Read**: `{{AGENT_DIR}}/skills/blackhole/references/audit-modules/02-beta.md`',
  '',
].join('\n');
const STUB_MODULES = [
  onDemand('01-alpha.md', 'Alpha Audit', ['V-ALPHA-01']),
  onDemand('02-beta.md', 'Beta Audit', ['V-BETA-01', 'V-BETA-02']),
];

describe('findOnDemandStubDrift (leg D)', () => {
  test('green — every module has one stub that names its codes and its Read path', () => {
    expect(findOnDemandStubDrift(STUB_SRC, STUB_MODULES)).toEqual([]);
  });

  test('green — a stub names codes of a family that ends in a digit', () => {
    const src = STUB_SRC.replace('`V-BETA-01/02`', '`V-S3-01/02`');
    expect(findOnDemandStubDrift(src, [STUB_MODULES[0]!, onDemand('02-beta.md', 'Beta Audit', ['V-S3-01', 'V-S3-02'])])).toEqual([]);
  });

  test('red — a module with no stub heading is reported by file name', () => {
    const errors = findOnDemandStubDrift(STUB_SRC, [...STUB_MODULES, onDemand('03-gamma.md', 'Gamma Audit', [])]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('03-gamma.md');
    expect(errors[0]).toContain('no stub');
  });

  test('red — a stub without the Read path of its module is reported', () => {
    const broken = STUB_SRC.replace('audit-modules/02-beta.md', 'audit-modules/elsewhere.md');
    const errors = findOnDemandStubDrift(broken, STUB_MODULES);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('02-beta.md');
    expect(errors[0]).toContain('Read');
  });

  test('red — a stub that omits one of its module V-codes names the omitted code', () => {
    const broken = STUB_SRC.replace('`V-BETA-01/02`', '`V-BETA-01`');
    const errors = findOnDemandStubDrift(broken, STUB_MODULES);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('V-BETA-02');
  });

  test('red — a stub with no Load-when trigger line is reported', () => {
    const broken = STUB_SRC.replace('*   **Load when**: the diff touches `beta/**`.\n', '');
    const errors = findOnDemandStubDrift(broken, STUB_MODULES);
    expect(errors.some((e) => e.includes('02-beta.md') && e.includes('Load when'))).toBe(true);
  });

  test('red — a duplicated stub heading is reported', () => {
    const errors = findOnDemandStubDrift(`${STUB_SRC}### Alpha Audit (\`V-ALPHA-01\`)\n`, STUB_MODULES);
    expect(errors.some((e) => e.includes('01-alpha.md') && e.includes('2 stubs'))).toBe(true);
  });

  test('red — a module without a section: key cannot be matched and is reported', () => {
    const errors = findOnDemandStubDrift(STUB_SRC, [{ file: '04-nosection.md', vcodes: [] }]);
    expect(errors.some((e) => e.includes('04-nosection.md') && e.includes('section:'))).toBe(true);
  });
});

describe('leg C for the on-demand directory', () => {
  test('red — a wrong on-demand count names the on-demand constant and directory', () => {
    const errors = findAuditModuleCountDrift(17, 16, 'REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT', ONDEMAND_AUDIT_MODULE_DIR);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT');
    expect(errors[0]).toContain(ONDEMAND_AUDIT_MODULE_DIR);
  });
});

describe('live on-demand split (issue #1387)', () => {
  const inline = loadAuditModules(path.join(root, AUDIT_MODULE_DIR));
  const lazy = loadAuditModules(path.join(root, ONDEMAND_AUDIT_MODULE_DIR));
  const reviewerSrc = () => fs.readFileSync(path.join(root, 'src/agents/reviewer.md'), 'utf-8');

  test('no module file lives in both directories', () => {
    const inlineFiles = new Set(inline.map((m) => m.file));
    expect(lazy.filter((m) => inlineFiles.has(m.file)).map((m) => m.file)).toEqual([]);
  });

  test('both directories together hold exactly the pre-split 33 module files', () => {
    expect([...inline, ...lazy].map((m) => m.file).sort()).toEqual(PRE_SPLIT_MODULE_FILES);
  });

  test('both directories together still claim every reviewer-sited V-code exactly once', () => {
    const table = fs.readFileSync(path.join(root, 'src/references/blackhole-vcodes.md'), 'utf-8');
    expect(findAuditRegistryDrift([...inline, ...lazy], reviewerSitedCodes(table), documentedCodes(table))).toEqual([]);
  });

  test('the V-code set claimed after the split equals the set claimed before it', () => {
    expect([...inline, ...lazy].flatMap((m) => m.vcodes).sort()).toEqual(PRE_SPLIT_CLAIMED_VCODES);
  });

  test('every on-demand module has a drift-free stub in the live reviewer source', () => {
    expect(findOnDemandStubDrift(reviewerSrc(), lazy)).toEqual([]);
  });

  test('the fail-open sentence appears exactly once in the reviewer source', () => {
    expect(reviewerSrc().split('When unsure whether a trigger holds, Read the module.').length - 1).toBe(1);
  });

  test('every on-demand module has a predicate in the trigger table and vice versa (Leg E)', () => {
    expect(findTriggerTableDrift(lazy)).toEqual([]);
  });

  test('every path glob a predicate uses is spelled in its reviewer stub (Leg E globs)', () => {
    expect(findTriggerGlobDrift(reviewerSrc(), lazy)).toEqual([]);
  });

  test('no live audit module asks for BLOCK/WARN findings without vcodes or a stated no_vcodes_reason (Leg F)', () => {
    expect(findUncodedSeverityFindings([...inline, ...lazy])).toEqual([]);
  });
});

describe('findUncodedSeverityFindings (leg F)', () => {
  test('red — a module asking for BLOCK with vcodes: [] and no no_vcodes_reason fails', () => {
    const errors = findUncodedSeverityFindings([
      { file: '08-docs.md', vcodes: [], body: 'Missing table — severity `BLOCK`.' },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('08-docs.md');
    expect(errors[0]).toContain('no_vcodes_reason');
  });

  test('red — a module asking for WARN with vcodes: [] and no no_vcodes_reason fails', () => {
    const errors = findUncodedSeverityFindings([
      { file: '99-warn.md', vcodes: [], body: 'Missing note — severity `WARN`.' },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('99-warn.md');
  });

  test.each(['a BLOCK-severity finding', 'a WARN-level finding', 'a BLOCK-tier finding'])('red — "%s" asks for a severity too', (wording) => {
    expect(findUncodedSeverityFindings([{ file: '08-docs.md', vcodes: [], body: `Raise ${wording}.` }])).toHaveLength(1);
  });

  test.each(['NON-BLOCK', 'BLOCKED', 'WARN-ish', 'BLOCK-levels'])('green — "%s" is no severity', (word) => {
    expect(findUncodedSeverityFindings([{ file: '13-recheck.md', vcodes: [], body: `A ${word} item.` }])).toEqual([]);
  });

  const findingsForReason = (reasonLine: string): string[] => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-modules-'));
    try {
      fs.writeFileSync(path.join(dir, '08-docs.md'), `---\nsection: Docs\nvcodes: []\n${reasonLine}\n---\nMismatch — severity \`BLOCK\`.\n`);
      return findUncodedSeverityFindings(loadAuditModules(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  test.each(['no_vcodes_reason:', 'no_vcodes_reason: ""', "no_vcodes_reason: ''", 'no_vcodes_reason: "  "', 'no_vcodes_reason: # todo', 'no_vcodes_reason: "" # todo'])(
    'red — the empty reason `%s` in a module file does not exempt it',
    (line) => expect(findingsForReason(line)).toHaveLength(1),
  );

  test.each(['no_vcodes_reason: filters other modules', 'no_vcodes_reason: "filters other modules" # note'])(
    'green — the stated reason `%s` in a module file exempts it',
    (line) => expect(findingsForReason(line)).toEqual([]),
  );

  test('loadAuditModules preserves # inside quoted no_vcodes_reason values and strips only unquoted trailing comments (#4127)', () => {
    const loadReason = (reasonLine: string): string | undefined => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-modules-'));
      try {
        fs.writeFileSync(path.join(dir, '08-docs.md'), `---\nsection: Docs\nvcodes: []\n${reasonLine}\n---\nMismatch — severity \`BLOCK\`.\n`);
        return loadAuditModules(dir)[0]?.noVcodesReason;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(loadReason('no_vcodes_reason: "delegates to issue #1387"')).toBe('delegates to issue #1387');
    expect(loadReason('no_vcodes_reason: "delegates to issue #1387" # trailing comment')).toBe('delegates to issue #1387');
    expect(loadReason("no_vcodes_reason: 'delegates to issue #1387' # trailing comment")).toBe('delegates to issue #1387');
    expect(loadReason('no_vcodes_reason: " #only"')).toBe('#only');
    expect(loadReason('no_vcodes_reason: "escaped \\"quote\\" #1387" # note')).toBe('escaped "quote" #1387');
    expect(loadReason("no_vcodes_reason: 'it''s #1387' # note")).toBe("it's #1387");
    expect(loadReason('no_vcodes_reason: "   " # trailing')).toBe('');
    expect(findingsForReason('no_vcodes_reason: "   " # trailing')).toHaveLength(1);
    for (const malformed of [
      'no_vcodes_reason: "',
      'no_vcodes_reason: \'',
      'no_vcodes_reason: "   # todo',
      "no_vcodes_reason: ' # todo",
      'no_vcodes_reason: ""#todo',
      "no_vcodes_reason: ''#todo",
      'no_vcodes_reason: "" junk',
      'no_vcodes_reason: "abc\\"',
      'no_vcodes_reason: "\\t"',
      'no_vcodes_reason: "\\n"',
    ]) {
      expect(loadReason(malformed)).toBe('');
      expect(findingsForReason(malformed)).toHaveLength(1);
    }
    expect(loadReason('no_vcodes_reason: "line1\\nline2"')).toBe('line1\nline2');
  });

  test('red — declaring both vcodes and a stale no_vcodes_reason fails', () => {
    const errors = findUncodedSeverityFindings([
      { file: '08-docs.md', vcodes: ['V-DOC-08'], body: 'Missing table — `V-DOC-08`, severity `BLOCK`.', noVcodesReason: 'old reason' },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('both vcodes and no_vcodes_reason');
  });

  test('green — a module with vcodes: [] and a stated no_vcodes_reason passes', () => {
    expect(
      findUncodedSeverityFindings([
        { file: '11-filter.md', vcodes: [], body: 'Downgrade `BLOCK` findings to `WARN`.', noVcodesReason: 'filters other modules' },
      ]),
    ).toEqual([]);
  });

  test('green — a module with vcodes: [] that mentions neither BLOCK nor WARN passes', () => {
    expect(
      findUncodedSeverityFindings([
        { file: '13-recheck.md', vcodes: [], body: 'Report regressions via normal V-codes.' },
      ]),
    ).toEqual([]);
  });

  test('green — a module declaring its V-code passes even when asking for BLOCK/WARN', () => {
    expect(
      findUncodedSeverityFindings([
        { file: '08-docs.md', vcodes: ['V-DOC-08'], body: 'Missing table — `V-DOC-08`, severity `BLOCK`.' },
      ]),
    ).toEqual([]);
  });
});

describe('findTriggerGlobDrift', () => {
  const stubSrc = (load: string) => `### Docs Stub\n*   **Load when**: ${load}\n`;
  const docs = [{ file: 'a.md', vcodes: [], section: 'Docs Stub' }];

  test('red: a stub that omits a predicate glob (config/*.yaml) is reported', () => {
    expect(findTriggerGlobDrift(stubSrc('docs: `**/*.md`, `documentation/**`'), docs, { 'a.md': ['**/*.md', 'documentation/**', 'config/*.yaml'] })).toEqual([
      'a.md: stub does not spell the predicate path glob `config/*.yaml`',
    ]);
  });

  test('red: a predicate whose module has no stub is reported', () => {
    expect(findTriggerGlobDrift('no stubs here', docs, { 'a.md': ['x/**'] })).toEqual(['a.md: no stub to compare against AUDIT_TRIGGER_GLOBS']);
  });

  test('green: a stub spelling every glob reports nothing', () => {
    expect(findTriggerGlobDrift(stubSrc('`**/*.md`, `config/*.yaml`'), docs, { 'a.md': ['**/*.md', 'config/*.yaml'] })).toEqual([]);
  });
});

describe('findDocsOnlySignalDrift', () => {
  const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8');
  const gate = read('src/references/gates/06-execution-mode.md');
  const reviewer = read(`${ONDEMAND_AUDIT_MODULE_DIR}/08-docs-only-execution-mode.md`);

  test('green: the live gate and module 08 state every declared signal', () => {
    expect(findDocsOnlySignalDrift(gate, reviewer)).toEqual([]);
  });

  test.each(DOCS_ONLY_DECLARED_SIGNALS)('red: a gate without $gate is reported', ({ gate: wording }) => {
    expect(gate).toContain(wording);
    expect(findDocsOnlySignalDrift(gate.replaceAll(wording, ''), reviewer).join()).toContain(`does not state the docs-only signal ${wording}`);
  });

  test.each(DOCS_ONLY_DECLARED_SIGNALS)('red: module 08 without $reviewer is reported', ({ reviewer: wording }) => {
    expect(findDocsOnlySignalDrift(gate, reviewer.replaceAll(wording, '')).join()).toContain('Detection no longer declares');
  });

  test('red: a signal stated only inside a mode bullet does not count', () => {
    const moved = ['*   **`standard`** (default):', DOCS_ONLY_GATE_LEAD, ...DOCS_ONLY_DECLARED_SIGNALS.map((s) => s.gate)].join('\n');
    expect(findDocsOnlySignalDrift(moved, reviewer)).toHaveLength(DOCS_ONLY_DECLARED_SIGNALS.length + 1);
  });

  test('red: a gate that drops the plan-frontmatter read location is reported', () => {
    const dropped = gate.replace(/ or in the (plan )?frontmatter[^;]*;/, ';');
    expect(dropped).not.toBe(gate);
    expect(findDocsOnlySignalDrift(dropped, reviewer)).not.toEqual([]);
  });

  test('red: a negated trigger sentence is reported', () => {
    const negated = gate.replace('Work in `docs-only`', 'Never work in `docs-only`');
    expect(negated).not.toBe(gate);
    expect(findDocsOnlySignalDrift(negated, reviewer)).not.toEqual([]);
  });

  test('red: a predicate with a signal the list does not hold is reported', () => {
    const third = (c: AuditContext): boolean =>
      c.route?.task_type === 'docs' || c.route?.ui === true || c.dispatch?.recheck === true || c.planText === undefined;
    expect(findDocsOnlySignalDrift(gate, reviewer, third).join()).toContain('DOCS_ONLY_DECLARED_SIGNALS');
  });

  test('the gate and the spawn contract give the route task_type to the worker', () => {
    expect(gate).toMatch(/route\.task_type.*queue\.json/);
    const contract = read('src/references/phase-implement.md').split('\n').find((line) => line.includes('**Tool guidance**')) ?? '';
    expect(contract).toContain('`task_type: <route.task_type>`');
  });

  test('every declared signal alone makes the module 08 predicate hold', () => {
    const holds = AUDIT_MODULE_TRIGGERS['08-docs-only-execution-mode.md'];
    const base = { changedFiles: ['src/a.ts'] };
    expect(holds({ ...base, planText: '---\ntrack: quick\n---\n' })).toBe(false);
    for (const { context } of DOCS_ONLY_DECLARED_SIGNALS) expect(holds({ ...base, ...context })).toBe(true);
  });
});

describe('findTriggerTableDrift', () => {
  test('red: a module with no predicate and a predicate with no module are both reported', () => {
    const errors = findTriggerTableDrift([mod('a.md', []), mod('b.md', [])], { 'b.md': () => true, 'ghost.md': () => true });
    expect(errors).toEqual([
      'a.md: no predicate in AUDIT_MODULE_TRIGGERS',
      'ghost.md: AUDIT_MODULE_TRIGGERS names a module absent from src/references/audit-modules',
    ]);
  });

  test('green: matching sets report nothing', () => {
    expect(findTriggerTableDrift([mod('a.md', [])], { 'a.md': () => true })).toEqual([]);
  });
});

// Planner track modules. A directive-only track's stub is the one place the
// planner learns which spawn directive loads the module, so it must name that exact directive.
const track = (file: string, section: string, trackName: string) => ({ file, section, vcodes: [], track: trackName });
const PLANNER_STUBS = [
  '### 3. Skip Track',
  '*   **Load when**: the spawn prompt carries an explicit `track: skip` directive.',
  '*   **Read**: `{{AGENT_DIR}}/skills/blackhole/references/planner-tracks/03-skip-track.md`',
  '### 2. Standard Track',
  '*   **Load when**: Step 2 assessed Standard.',
  '*   **Read**: `{{AGENT_DIR}}/skills/blackhole/references/planner-tracks/02-standard-track.md`',
  '',
].join('\n');
const PLANNER_MODULES = [track('03-skip-track.md', '3. Skip Track', 'skip'), track('02-standard-track.md', '2. Standard Track', 'standard')];

describe('findPlannerTrackDrift (V-AUDIT-02)', () => {
  test('green — stubs with a Load when line, a Read path and the track directive report nothing', () => {
    expect(findPlannerTrackDrift(PLANNER_STUBS, PLANNER_MODULES)).toEqual([]);
  });

  test('red — a directive-only stub that drops its `track: skip` directive is reported', () => {
    const broken = PLANNER_STUBS.replace('an explicit `track: skip` directive', 'a skip request');
    expect(findPlannerTrackDrift(broken, PLANNER_MODULES)).toEqual(['03-skip-track.md: stub `Load when` does not name the `track: skip` directive']);
  });

  test('red — a stub pointing at the wrong directory is reported against planner-tracks', () => {
    const broken = PLANNER_STUBS.replace('planner-tracks/02-standard-track.md', 'audit-modules/02-standard-track.md');
    const errors = findPlannerTrackDrift(broken, PLANNER_MODULES);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('references/planner-tracks/02-standard-track.md');
  });

  test('red — a module with no stub names planner.md in the error', () => {
    const errors = findPlannerTrackDrift(PLANNER_STUBS, [...PLANNER_MODULES, track('04-design-track.md', '4. Design Track', 'design')]);
    expect(errors).toEqual(['04-design-track.md: no stub heading for section "4. Design Track" in planner.md']);
  });
});

describe('findStalePlannerSectionCitations (V-AUDIT-02)', () => {
  test('red — a `planner.md` §4.x citation points at a section that now lives in the Design module', () => {
    const errors = findStalePlannerSectionCitations({ 'a.md': 'see `planner.md` §4.8 for gating', 'b.md': 'per planner.md § 4.3 cites it' });
    expect(errors).toEqual([
      'a.md: `planner.md` §4.8 no longer resolves, cite `planner-tracks/04-design-track.md` §4.8',
      'b.md: `planner.md` §4.3 no longer resolves, cite `planner-tracks/04-design-track.md` §4.3',
    ]);
  });

  test('green — the module path citation and a planner.md step citation report nothing', () => {
    expect(findStalePlannerSectionCitations({ 'a.md': '`planner-tracks/04-design-track.md` §4.8 and `planner.md` Step 4 Trigger B' })).toEqual([]);
  });
});

// Issue #4105 — V-AUDIT-02 must recursively walk nested subdirectories under `src/agents` and
// `src/references` and key collected files by repo-root-relative POSIX paths.
const makeCleanPlannerTree = (): string => {
  const tmpRoot = makeTempDir('audit-modules-planner');
  const agentsDir = path.join(tmpRoot, 'src/agents');
  const tracksDir = path.join(tmpRoot, PLANNER_TRACK_MODULE_DIR);
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(tracksDir, { recursive: true });

  const stubs: string[] = ['# Planner'];
  for (let i = 1; i <= PLANNER_TRACK_MODULE_COUNT; i += 1) {
    const file = `${String(i).padStart(2, '0')}-track.md`;
    const section = `${i}. Track ${i}`;
    fs.writeFileSync(path.join(tracksDir, file), `---\nsection: ${section}\nvcodes: []\n---\n### ${section}\nBody.\n`);
    stubs.push(
      `### ${section}`,
      `*   **Load when**: Track ${i} applies.`,
      `*   **Read**: \`{{AGENT_DIR}}/skills/blackhole/references/planner-tracks/${file}\``,
    );
  }
  fs.writeFileSync(path.join(agentsDir, 'planner.md'), `${stubs.join('\n')}\n`);
  return tmpRoot;
};

describe('collectPlannerCitationTexts / checkPlannerTracks nested scan (V-AUDIT-02, #4105)', () => {
  test('recursively collects markdown files with repo-root-relative POSIX paths and skips non-md files', () => {
    const tmpRoot = makeCleanPlannerTree();
    try {
      const nestedAuditModule = path.join(tmpRoot, 'src/references/audit-modules/foo.md');
      const deepRef = path.join(tmpRoot, 'src/references/hunt/nested/bar.md');
      const nestedAgent = path.join(tmpRoot, 'src/agents/sub/extra.md');
      const ignoredTxt = path.join(tmpRoot, 'src/references/audit-modules/notes.txt');
      fs.mkdirSync(path.dirname(nestedAuditModule), { recursive: true });
      fs.mkdirSync(path.dirname(deepRef), { recursive: true });
      fs.mkdirSync(path.dirname(nestedAgent), { recursive: true });
      fs.writeFileSync(nestedAuditModule, 'nested audit module\n');
      fs.writeFileSync(deepRef, 'deep reference\n');
      fs.writeFileSync(nestedAgent, 'nested agent\n');
      fs.writeFileSync(ignoredTxt, '`planner.md` §4.8 ignored non-markdown\n');

      const texts = collectPlannerCitationTexts(tmpRoot);
      const keys = Object.keys(texts);
      expect(keys).toContain('src/agents/planner.md');
      expect(keys).toContain('src/agents/sub/extra.md');
      expect(keys).toContain('src/references/audit-modules/foo.md');
      expect(keys).toContain('src/references/hunt/nested/bar.md');
      expect(keys).not.toContain('src/references/audit-modules/notes.txt');
      expect(keys.every((k) => !k.includes('\\') && !path.isAbsolute(k))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('red — a stale `planner.md` §4.8 citation in a nested reference subdirectory fails V-AUDIT-02', () => {
    const tmpRoot = makeCleanPlannerTree();
    try {
      const nestedFile = path.join(tmpRoot, 'src/references/audit-modules/foo.md');
      fs.mkdirSync(path.dirname(nestedFile), { recursive: true });
      fs.writeFileSync(nestedFile, 'See `planner.md` §4.8 for the gating rule.\n');

      const result = checkPlannerTracks(tmpRoot);
      expect(result.id).toBe('V-AUDIT-02');
      expect(result.ok).toBe(false);
      expect(result.detail).toContain('src/references/audit-modules/foo.md');
      expect(result.detail).toContain('`planner.md` §4.8');
      expect(result.detail).toContain('`planner-tracks/04-design-track.md` §4.8');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('green — a clean temp tree with nested reference markdown files passes V-AUDIT-02', () => {
    const tmpRoot = makeCleanPlannerTree();
    try {
      const nestedFile = path.join(tmpRoot, 'src/references/audit-modules/foo.md');
      fs.mkdirSync(path.dirname(nestedFile), { recursive: true });
      fs.writeFileSync(nestedFile, 'See `planner-tracks/04-design-track.md` §4.8 for the gating rule.\n');

      expect(checkPlannerTracks(tmpRoot)).toEqual({ id: 'V-AUDIT-02', ok: true });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('live tree collection includes nested src/references subdirectories', () => {
    const keys = Object.keys(collectPlannerCitationTexts(root));
    expect(keys.some((k) => k.startsWith('src/references/audit-modules/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('src/references/planner-tracks/'))).toBe(true);
  });
});
