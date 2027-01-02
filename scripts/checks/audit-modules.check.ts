import * as fs from 'fs';
import * as path from 'path';
import { root, read, type CheckResult } from './check-utils.ts';
import { expandVcodeTableKey, parseVcodeTableRows, PLANNER_TRACK_MODULE_DIR, walkMdFilesAbs } from '../lib/check-common.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from '../lib/build/content.ts';
import { PLANNER_TRACK_MODULE_COUNT, REVIEWER_AUDIT_MODULE_COUNT, REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT } from '../lib/build/facts.ts';
import { markdownHeadings } from '../lib/markdown-headings.ts';
import { findOnDemandStubDrift, findPlannerTrackDrift, findStalePlannerSectionCitations, stubBody, stubMatchesSection, type StubModule } from '../lib/on-demand-stubs.ts';
import { AUDIT_MODULE_TRIGGERS, AUDIT_TRIGGER_GLOBS, DOCS_ONLY_DECLARED_SIGNALS } from '../lib/audit-module-triggers.ts';
import { parseYamlScalar } from '../lib/doc-status-vocabulary.ts';

// ADR-034 — audit-modules.check.ts: V-AUDIT-01 keeps the reviewer's audit-module registry and
// the `blackhole-vcodes.md` table honest about each other, now that `src/agents/reviewer.md` is
// a shell whose checklist arrives through an `{{INCLUDE:<dir>/*}}` marker naming this
// directory. Each
// module declares the codes it enforces in `vcodes:` frontmatter; nothing else in the build
// reads that field, so without this check a code could be renamed, retired, or moved between
// modules and no compiled artifact would change. Seven independently-fallible legs:
//   Leg A (coverage): every code whose table row names `reviewer.md` as its primary enforcement
//   site is claimed by exactly one module — an unclaimed code is an audit that silently stopped
//   being anybody's job; a twice-claimed one is two modules disagreeing about ownership.
//   Leg B (existence): every code a module claims has a row in the table — catches a typo'd or
//   retired id that would otherwise sit in frontmatter looking authoritative forever.
//   Leg C (count): the module directory's file count matches `REVIEWER_AUDIT_MODULE_COUNT`, the
//   declared side of the same declared-fact / independent-scan pair `VCODE_TABLE_ROW_COUNT`
//   uses. This is the leg that fires loudly when the directory is missing or empty rather than
//   letting an absent input read as "nothing to check".
//   Leg D (stub drift, issue #1387): modules whose own first clause is a mechanical gate live in
//   `ONDEMAND_AUDIT_MODULE_DIR` and are NOT inlined; `src/agents/reviewer.md` carries one
//   hand-written stub per module instead. Legs A-C scan both directories, so an on-demand module
//   still owns its codes; Leg D proves each stub names the module's codes, a trigger and the Read
//   path, because a stub that loses any of them silently turns that audit off.
//   Leg E (trigger table, issue #1387): `scripts/lib/audit-module-triggers.ts` holds one script
//   predicate per on-demand module, which `review-aggregate.ts --audit-context-file` compares
//   against the reviewer's `loaded_modules[]`. Leg E proves the table and the directory name the
//   same files, so a module added without a predicate cannot be skipped unnoticed.
//   Leg F (uncoded findings): a module that asks for BLOCK or WARN findings declares a V-code, or
//   states in `no_vcodes_reason:` why it has none.
//   Leg G (docs-only signals): the implementer gate states every signal module 08 declares
//   docs-only by (`DOCS_ONLY_DECLARED_SIGNALS`), so no declared signal blocks a pull request whose
//   worker never learned it was in docs-only mode.

export const AUDIT_MODULE_DIR = 'src/references/audits';
export const ONDEMAND_AUDIT_MODULE_DIR = 'src/references/audit-modules';

// `section` is the module's `section:` frontmatter, the key Leg D matches a stub heading on.
export type AuditModule = StubModule & { body?: string; noVcodesReason?: string };

// Matches `BLOCK`, `WARN` and their `BLOCK-severity` / `WARN-level` / `BLOCK-tier` forms.
const SEVERITY_FINDING_RE = /(?<![\w-])(?:BLOCK|WARN)(?:-(?:severity|level|tier))?(?![\w-])/;

// Leg F — an audit module that asks for a BLOCK or WARN finding without declaring a V-code
// would cause `review-aggregate.ts` to reject the reviewer's finding; modules that only delegate
// to other modules' codes (or repo-local codes) must state `no_vcodes_reason:` in frontmatter.
export const findUncodedSeverityFindings = (modules: AuditModule[]): string[] =>
  modules.flatMap((m) => {
    const reason = m.noVcodesReason?.trim() ?? '';
    if (m.vcodes.length > 0) return reason ? [`${m.file}: declares both vcodes and no_vcodes_reason`] : [];
    return SEVERITY_FINDING_RE.test(m.body ?? '') && !reason
      ? [`${m.file}: asks for BLOCK/WARN finding(s) with vcodes: [] and no \`no_vcodes_reason:\` frontmatter`]
      : [];
  });

// `vcodes: [V-A-01, V-B-02]` — a YAML flow sequence, parsed with the same trim-and-split idiom
// the rest of the check layer uses for inline lists rather than pulling in a YAML dependency for
// one field shape. A module with no `vcodes:` key yields an empty list, which Leg A then reports
// as unclaimed codes rather than passing vacuously.
export const parseAuditModuleVcodes = (content: string): string[] => {
  const raw = parseFrontmatterFields(parseMdFrontmatter(content).frontmatter)['vcodes'] ?? '';
  return raw.replace(/^\[/, '').replace(/\]$/, '').split(',').map((c) => c.trim()).filter(Boolean);
};

// The reviewer-sited half of the table: a row whose `Primary enforcement site` cell names
// `reviewer.md` anywhere, so a compound site (`implementer.md § … + reviewer.md § …`) counts —
// the reviewer still owns a leg of it and a module still has to declare it.
export const reviewerSitedCodes = (vcodesContent: string): string[] =>
  parseVcodeTableRows(vcodesContent)
    .filter((r) => r.site.includes('reviewer.md'))
    .flatMap((r) => expandVcodeTableKey(r.code));

export const documentedCodes = (vcodesContent: string): string[] =>
  parseVcodeTableRows(vcodesContent).flatMap((r) => expandVcodeTableKey(r.code));

// Leg A + Leg B over an already-parsed module set, kept pure so the fixture tests can drive it
// with a deliberately broken registry the live tree would never contain.
export const findAuditRegistryDrift = (
  modules: AuditModule[],
  sitedCodes: string[],
  tableCodes: string[],
): string[] => {
  const owners = new Map<string, string[]>();
  for (const m of modules) {
    for (const code of m.vcodes) owners.set(code, [...(owners.get(code) ?? []), m.file]);
  }
  const known = new Set(tableCodes);

  const unclaimed = sitedCodes
    .filter((c) => !owners.has(c))
    .map((c) => `${c}: reviewer-sited but claimed by no audit module`);
  const contested = [...owners.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([c, files]) => `${c}: claimed by ${files.length} modules (${files.join(', ')})`);
  const unknown = [...owners.entries()]
    .filter(([c]) => !known.has(c))
    .map(([c, files]) => `${c}: listed by ${files.join(', ')} but absent from the V-code table`);

  return [...unclaimed, ...contested, ...unknown];
};

// Leg C — declared module count vs. the directory's own file count. The default arguments name
// the inlined directory; the on-demand directory passes its own constant and path.
export const findAuditModuleCountDrift = (
  declared: number,
  actual: number,
  constName = 'REVIEWER_AUDIT_MODULE_COUNT',
  dir = AUDIT_MODULE_DIR,
): string[] =>
  declared === actual ? [] : [`${constName} declares ${declared} audit modules, ${dir} holds ${actual}`];

export const loadAuditModules = (absDir: string): AuditModule[] =>
  fs.existsSync(absDir)
    ? fs
        .readdirSync(absDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => {
          const content = fs.readFileSync(path.join(absDir, f), 'utf-8');
          const { frontmatter, body } = parseMdFrontmatter(content);
          const fields = parseFrontmatterFields(frontmatter);
          return {
            file: f,
            vcodes: parseAuditModuleVcodes(content),
            section: fields['section'],
            track: fields['track'],
            body,
            // `""` and a lone comment are empty YAML values, so neither counts as a stated reason.
            noVcodesReason: parseYamlScalar(fields['no_vcodes_reason'] ?? ''),
          };
        })
    : [];

export const findTriggerTableDrift = (modules: AuditModule[], triggers: Record<string, unknown> = AUDIT_MODULE_TRIGGERS): string[] => {
  const files = new Set(modules.map((m) => m.file));
  return [
    ...modules.filter((m) => !(m.file in triggers)).map((m) => `${m.file}: no predicate in AUDIT_MODULE_TRIGGERS`),
    ...Object.keys(triggers).filter((f) => !files.has(f)).map((f) => `${f}: AUDIT_MODULE_TRIGGERS names a module absent from ${ONDEMAND_AUDIT_MODULE_DIR}`),
  ];
};

// Leg E, second half — every path glob a predicate uses (`AUDIT_TRIGGER_GLOBS`) is spelled out in
// that module's stub, so the reviewer-facing `Load when` line and the script predicate share one
// path set. A glob added to a predicate without the stub (or the reverse) fails here.
export const findTriggerGlobDrift = (
  reviewerSrc: string,
  modules: AuditModule[],
  globs: Record<string, readonly string[]> = AUDIT_TRIGGER_GLOBS,
): string[] => {
  const lines = reviewerSrc.split('\n');
  const headings = markdownHeadings(lines).filter((h) => h.level === 3);
  return Object.entries(globs).flatMap(([file, wanted]) => {
    const section = modules.find((m) => m.file === file)?.section;
    const stub = section ? headings.find((h) => stubMatchesSection(h.text.replace(/`/g, ''), section)) : undefined;
    if (!stub) return [`${file}: no stub to compare against AUDIT_TRIGGER_GLOBS`];
    const body = stubBody(lines, stub);
    return wanted.filter((g) => !body.includes(g)).map((g) => `${file}: stub does not spell the predicate path glob \`${g}\``);
  });
};

const DOCS_ONLY_GATE = 'src/references/gates/06-execution-mode.md';
const DOCS_ONLY_MODULE_FILE = '08-docs-only-execution-mode.md';

// Leg G. Only the gate's text before its first mode bullet counts: that is where the trigger is
// stated, and a mention inside a mode's own rules triggers nothing.
export const findDocsOnlySignalDrift = (gateSrc: string, moduleSrc: string): string[] => {
  const trigger = gateSrc.split(/^\*\s+\*\*`standard`\*\*/m)[0];
  const detection = moduleSrc.split('\n').find((line) => line.includes('**Detection')) ?? '';
  return [
    ...(trigger.includes(DOCS_ONLY_MODULE_FILE) ? [] : [`${DOCS_ONLY_GATE}: trigger does not name ${DOCS_ONLY_MODULE_FILE}`]),
    ...DOCS_ONLY_DECLARED_SIGNALS.flatMap((s) => [
      ...(trigger.includes(s.gate) ? [] : [`${DOCS_ONLY_GATE}: trigger does not state the docs-only signal ${s.gate}`]),
      ...(detection.includes(s.reviewer) ? [] : [`${DOCS_ONLY_MODULE_FILE}: § Detection no longer declares ${s.reviewer}`]),
    ]),
  ];
};

const checkAuditModules = (): CheckResult => {
  const inline = loadAuditModules(path.join(root, AUDIT_MODULE_DIR));
  const onDemand = loadAuditModules(path.join(root, ONDEMAND_AUDIT_MODULE_DIR));
  const vcodesContent = read('src/references/blackhole-vcodes.md');
  const errors = [
    ...findAuditRegistryDrift([...inline, ...onDemand], reviewerSitedCodes(vcodesContent), documentedCodes(vcodesContent)),
    ...findUncodedSeverityFindings([...inline, ...onDemand]),
    ...findAuditModuleCountDrift(REVIEWER_AUDIT_MODULE_COUNT, inline.length),
    ...findAuditModuleCountDrift(REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT, onDemand.length, 'REVIEWER_ONDEMAND_AUDIT_MODULE_COUNT', ONDEMAND_AUDIT_MODULE_DIR),
    ...findOnDemandStubDrift(fs.readFileSync(path.join(root, 'src/agents/reviewer.md'), 'utf-8'), onDemand),
    ...findTriggerTableDrift(onDemand),
    ...findTriggerGlobDrift(fs.readFileSync(path.join(root, 'src/agents/reviewer.md'), 'utf-8'), onDemand),
    ...findDocsOnlySignalDrift(read(DOCS_ONLY_GATE), read(`${ONDEMAND_AUDIT_MODULE_DIR}/${DOCS_ONLY_MODULE_FILE}`)),
  ];
  return errors.length ? { id: 'V-AUDIT-01', ok: false, detail: errors.join('; ') } : { id: 'V-AUDIT-01', ok: true };
};

const PLANNER_CITATION_DIRS = ['src/agents', 'src/references'] as const;

export const collectPlannerCitationTexts = (repoRoot = root): Record<string, string> =>
  Object.fromEntries(
    PLANNER_CITATION_DIRS.flatMap((d) =>
      walkMdFilesAbs(path.join(repoRoot, d))
        .sort()
        .map((abs) => [path.relative(repoRoot, abs).split(path.sep).join('/'), fs.readFileSync(abs, 'utf-8')]),
    ),
  );

// V-AUDIT-02 — planner track modules, stub drift in `lib/on-demand-stubs.ts`.
export const checkPlannerTracks = (repoRoot = root): CheckResult => {
  const modules = loadAuditModules(path.join(repoRoot, PLANNER_TRACK_MODULE_DIR));
  const errors = [
    ...findAuditModuleCountDrift(PLANNER_TRACK_MODULE_COUNT, modules.length, 'PLANNER_TRACK_MODULE_COUNT', PLANNER_TRACK_MODULE_DIR),
    ...findPlannerTrackDrift(fs.readFileSync(path.join(repoRoot, 'src/agents/planner.md'), 'utf-8'), modules),
    ...findStalePlannerSectionCitations(collectPlannerCitationTexts(repoRoot)),
  ];
  return errors.length ? { id: 'V-AUDIT-02', ok: false, detail: errors.join('; ') } : { id: 'V-AUDIT-02', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared
// contract (pure, no side effects, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] => [checkAuditModules(), checkPlannerTracks()];
