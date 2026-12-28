import * as path from 'path';
import { resolveDocContract } from '../lib/doc-contract.ts';
import { evaluateCanonicalNaming, evaluateFrontmatterPresence } from '../lib/doc-health-governance.ts';
import { evaluateIndexDangling, evaluateOrphanFiles, evaluateStaleIndexContent } from '../lib/doc-health-index.ts';
import { evaluateDocTreeHealth } from '../lib/doc-health-tree.ts';
import { root, type CheckResult } from './check-utils.ts';

// Issue #462 (ADR-021 D6 Scope 1) — doc-health.check.ts: matches verify.doc-health.test.ts.
// Delivers owner ruling R-001: INDEX.md upkeep (V-DOCHEALTH-01, V-DOCHEALTH-02, V-DOCHEALTH-04),
// the doc-tree health signal (V-DOCHEALTH-03), and reuse of V-DOC-GOV-02 (frontmatter) and
// V-DOC-GOV-03 (naming). Pure evaluators live in scripts/lib/doc-health-{governance,index,tree}.ts.

const DOCS_DIR = path.join(root, 'documentation');

// Own tree: consumer file or bundled default only, so an installed mercure never changes `verify`.
const CONTRACT = resolveDocContract(root, { mercureContractPaths: [] }).contract;

const checkFrontmatterPresence = (): CheckResult => evaluateFrontmatterPresence(DOCS_DIR, CONTRACT);
const checkCanonicalNaming = (): CheckResult => evaluateCanonicalNaming(DOCS_DIR);
const checkIndexDangling = (): CheckResult => evaluateIndexDangling(DOCS_DIR, CONTRACT.archive);
const checkOrphanFiles = (): CheckResult => evaluateOrphanFiles(DOCS_DIR, CONTRACT.archive);
const checkDocTreeHealth = (): CheckResult => evaluateDocTreeHealth(DOCS_DIR, CONTRACT);
const checkStaleIndexContent = (): CheckResult => evaluateStaleIndexContent(DOCS_DIR, CONTRACT.archive);

// ADR-007 T5/R2': domain entrypoint — see adr-status.check.ts's runChecks doc comment for the
// shared contract (pure, no side effects, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] => [
  checkFrontmatterPresence(),
  checkCanonicalNaming(),
  checkIndexDangling(),
  checkOrphanFiles(),
  checkDocTreeHealth(),
  checkStaleIndexContent(),
];
