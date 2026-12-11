import { createHash } from 'crypto';
import { MERCURE_SEVERITY_TIERS } from './worker-json/constants.ts';

export type VcodeSnapshotEntry = {
  id: string;
  severity: string;
  description: string;
  summary: string;
  semantic_hash: string;
  alias_id?: string;
  local_semantic_hash?: string;
};

export type VcodeSnapshotFile = {
  schema_version?: number;
  source_repo?: 'mercure' | 'blackhole';
  synced_at: string;
  source_version?: string;
  source_commit?: string | null;
  mercure_version?: string;
  mercure_commit?: string | null;
  source_files?: string[];
  codes: Record<string, VcodeSnapshotEntry | { severity: string; description: string; summary?: string; semantic_hash?: string; alias_id?: string; local_semantic_hash?: string }>;
};

export type VcodeDivergenceKind = 'severity' | 'semantic' | 'collision';

export type VcodeParityDivergence = {
  code: string;
  kind: VcodeDivergenceKind;
  reason: string;
  adr: string;
  alias_id?: string;
  severity_diverges?: boolean;
};

export type VcodeParityIssue = {
  code: string;
  kind: VcodeDivergenceKind;
  detail: string;
};

export type LocalVcodeRecord = { severity: string; rule: string };

/** Parses Blackhole's 4-column V-code table into an expanded code -> { severity, rule } map. */
export const parseBlackholeVcodeRecords = (
  vcodesContent: string,
  expandKey: (key: string) => string[],
): Map<string, LocalVcodeRecord> => {
  const map = new Map<string, LocalVcodeRecord>();
  for (const line of vcodesContent.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 6) continue;
    const key = cells[1];
    if (!key.startsWith('V-')) continue;
    for (const code of expandKey(key)) {
      map.set(code, { rule: cells[2], severity: cells[3] });
    }
  }
  return map;
};

/** Cross-repository alias pairs where the same concept lives under different V-code IDs. */
export const KNOWN_MERCURE_TO_BLACKHOLE_ALIASES: Record<string, string> = {
  'V-SEC-08': 'V-SEC-14',
  'V-TEST-06': 'V-TEST-05',
  'V-ADA-09': 'V-RULE-01',
  'V-DOC-02': 'V-DOCSYNC-01',
  'V-TEST-12': 'V-PROOF-01',
};

/**
 * Structured divergence registry for shared V-code IDs between Blackhole and Mercure.
 * Every intentional severity difference, semantic scope shift, or ID collision is recorded here
 * with its kind, rationale, and governing ADR (ADR-021 D5 / ADR-024 D4 forbid renumbering
 * entrenched IDs).
 */
export const KNOWN_VCODE_PARITY_DIVERGENCES: VcodeParityDivergence[] = [
  {
    code: 'V-ADA-05',
    kind: 'collision',
    severity_diverges: true,
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure HIGH ("AGENTS.md -> CLAUDE.md symlink integrity") vs blackhole WARN ("AGENTS.md absent at root") — documented not renumbered',
  },
  {
    code: 'V-DOC-GOV-01',
    kind: 'severity',
    severity_diverges: true,
    adr: 'ADR-013',
    reason: 'mercure HIGH vs blackhole WARN by deliberate design (reviewer judgment audit; table defaults with no per-campaign override)',
  },
  {
    code: 'V-UX-04',
    kind: 'severity',
    severity_diverges: true,
    adr: 'ADR-013',
    reason: 'mercure HIGH vs blackhole WARN: blackhole adopts only the static landmark/heading/accessible-name subset',
  },
  {
    code: 'V-UX-05',
    kind: 'severity',
    severity_diverges: true,
    adr: 'ADR-013',
    reason: 'mercure HIGH vs blackhole WARN: static diff review cannot always confirm data-driven axis config for BLOCK confidence',
  },
  {
    code: 'V-SEC-08',
    kind: 'collision',
    adr: 'ADR-021 / ADR-024',
    alias_id: 'V-SEC-14',
    reason: 'mercure HIGH (destructive non-idempotent operation, carried in blackhole as V-SEC-14) vs blackhole BLOCK (security findings artifact structural validation)',
  },
  {
    code: 'V-BRANCH-03',
    kind: 'collision',
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure MEDIUM (feature-branch.N convention) vs blackhole WARN (${lane}/issue-N convention)',
  },
  {
    code: 'V-PARETO-02',
    kind: 'collision',
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure MEDIUM (gold-plating without user value) vs blackhole WARN (improvement discovery label + Priority formula SSOT)',
  },
  {
    code: 'V-DRY-03',
    kind: 'semantic',
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure MEDIUM (copy-paste with only names changed) vs blackhole WARN (repeated magic values, grouped under V-DRY-02/03)',
  },
  {
    code: 'V-KISS-02',
    kind: 'collision',
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure MEDIUM (over-engineered abstraction for simple problem) vs blackhole WARN (deep nesting >4 levels in changed functions)',
  },
  {
    code: 'V-YAGNI-02',
    kind: 'collision',
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure MEDIUM (premature abstraction without 3+ consumers) vs blackhole WARN (premature optimization without measured hot-path evidence)',
  },
  {
    code: 'V-TEST-05',
    kind: 'collision',
    adr: 'ADR-021 / ADR-024',
    alias_id: 'V-TEST-06',
    reason: 'mercure MEDIUM (missing edge case tests for boundary conditions) vs blackhole WARN (meaningful assertions, which mercure carries as V-TEST-06)',
  },
  {
    code: 'V-INT-04',
    kind: 'semantic',
    adr: 'ADR-021 / ADR-024',
    reason: 'mercure MEDIUM (pattern absent from Codebase Conventions catalog) vs blackhole WARN (no third variant of a solved concern, grouped under V-INT-01/03/04)',
  },
  {
    code: 'V-PARETO-03',
    kind: 'collision',
    adr: 'ADR-024',
    reason: 'mercure HIGH (scope creep beyond stated requirements) vs blackhole BLOCK (Pareto filing gate Priority >= 30)',
  },
];

export const mapMercureSeverityToBlackholeAction = (mercureSeverity: string): 'BLOCK' | 'WARN' =>
  Object.hasOwn(MERCURE_SEVERITY_TIERS, mercureSeverity) ? MERCURE_SEVERITY_TIERS[mercureSeverity] : 'WARN';

/** Produces a canonical plain-text summary suitable for deterministic semantic hashing. */
export const normalizeRuleSummary = (text: string): string =>
  text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/\*([^*]*)\*/g, '$1')
    .replace(/[—–]+/g, ' - ')
    .replace(/→/g, '->')
    .replace(/\s+/g, ' ')
    .trim();

/** Computes a deterministic 16-hex-char SHA-256 semantic fingerprint from a rule description. */
export const computeSemanticHash = (text: string): string => {
  const canonical = normalizeRuleSummary(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'in', 'is', 'it',
  'its', 'must', 'no', 'not', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'when', 'with', 'without',
]);

const tokenizeMeaning = (text: string): Set<string> => {
  const words = normalizeRuleSummary(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .map((w) => (w.length > 5 && w.endsWith('s') ? w.slice(0, -1) : w));
  return new Set(words);
};

/** Checks whether two rule summaries share sufficient lexical meaning for newly-adopted shared IDs. */
export const areSemanticallyAligned = (localSummary: string, siblingSummary: string): boolean => {
  if (computeSemanticHash(localSummary) === computeSemanticHash(siblingSummary)) return true;
  const a = tokenizeMeaning(localSummary);
  const b = tokenizeMeaning(siblingSummary);
  if (a.size === 0 || b.size === 0) return false;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap++;
  return overlap >= 2 || overlap / Math.min(a.size, b.size) >= 0.35;
};

/**
 * Compares local Blackhole V-codes against the vendored Mercure snapshot for severity mismatches,
 * semantic drift on previously-synced shared IDs, and undocumented ID collisions on newly-shared IDs.
 */
export const findVcodeParityIssues = (
  mercureCodes: Record<string, { severity: string; description: string; summary?: string; semantic_hash?: string; local_semantic_hash?: string }>,
  blackholeMap: Map<string, LocalVcodeRecord>,
  registry: VcodeParityDivergence[] = KNOWN_VCODE_PARITY_DIVERGENCES,
): VcodeParityIssue[] => {
  const byCode = new Map(registry.map((d) => [d.code, d]));
  const issues: VcodeParityIssue[] = [];

  for (const [code, sibling] of Object.entries(mercureCodes)) {
    const local = blackholeMap.get(code);
    if (!local) continue;

    const entry = byCode.get(code);
    const mappedAction = mapMercureSeverityToBlackholeAction(sibling.severity);
    const sevAllowed = entry !== undefined && (entry.kind === 'severity' || entry.severity_diverges === true);
    if (mappedAction !== local.severity && !sevAllowed) {
      issues.push({
        code,
        kind: 'severity',
        detail: `${code} [severity]: mercure ${sibling.severity} (maps to ${mappedAction}) vs blackhole ${local.severity} — align severity or add an entry to KNOWN_VCODE_PARITY_DIVERGENCES`,
      });
    }

    const semAllowed = entry !== undefined && (entry.kind === 'semantic' || entry.kind === 'collision');
    if (semAllowed) continue;

    const localSummary = normalizeRuleSummary(local.rule);
    const siblingSummary = sibling.summary ?? normalizeRuleSummary(sibling.description);
    const localHash = computeSemanticHash(localSummary);
    const siblingHash = sibling.semantic_hash ?? computeSemanticHash(siblingSummary);

    if (sibling.local_semantic_hash) {
      if (localHash !== sibling.local_semantic_hash && localHash !== siblingHash) {
        issues.push({
          code,
          kind: 'semantic',
          detail: `${code} [semantic]: local meaning changed ("${localSummary}") vs mercure ("${siblingSummary}") — refresh snapshot if aligned, pick a fresh ID, or record in KNOWN_VCODE_PARITY_DIVERGENCES`,
        });
      }
    } else if (!areSemanticallyAligned(localSummary, siblingSummary)) {
      issues.push({
        code,
        kind: 'collision',
        detail: `${code} [collision]: blackhole ("${localSummary}") collides with mercure ("${siblingSummary}") — pick a fresh ID or record an explicit divergence in KNOWN_VCODE_PARITY_DIVERGENCES`,
      });
    }
  }

  return issues;
};

/** Lists Blackhole-only V-codes absent from Mercure and not excluded as campaign-internal plumbing. */
const INTERNAL_ONLY_PREFIXES = [
  'V-ARGV-', 'V-AUDIT-', 'V-AUTO-', 'V-BLASTRADIUS-', 'V-BRIEF-', 'V-CI-', 'V-CWDPIN-',
  'V-DEFER-', 'V-GATE-', 'V-GITFIX-', 'V-HUNT-', 'V-INCLUDE-', 'V-INVOKE-', 'V-LEDGER-',
  'V-MERGE-', 'V-MPARITY-', 'V-PROSE-', 'V-RELEASE-', 'V-SHAPE-', 'V-STACK-', 'V-TREE-',
  'V-UI-', 'V-WATCH-', 'V-WAVE-',
];

export const findUpstreamingCandidates = (
  mercureCodes: Record<string, unknown>,
  blackholeCodes: Iterable<string>,
): string[] => {
  const mercureSet = new Set(Object.keys(mercureCodes));
  const aliasTargets = new Set(Object.values(KNOWN_MERCURE_TO_BLACKHOLE_ALIASES));
  return [...new Set(blackholeCodes)]
    .filter((code) => !mercureSet.has(code) && !aliasTargets.has(code) && !INTERNAL_ONLY_PREFIXES.some((p) => code.startsWith(p)))
    .sort();
};
