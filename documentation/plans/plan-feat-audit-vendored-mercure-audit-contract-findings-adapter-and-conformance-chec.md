---
type: plan
summary: "Plan for vendoring the Mercure audit contract, a findings adapter with three-way dedup and an audit conformance check (epic 1518)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1859"
created: 2026-12-03
last_updated: 2026-12-03
---
# Plan - Issue #1859

## Objective

Vendor a versioned snapshot of the Mercure-owned audit contract (AI/mercure#1088), add a pure adapter that validates a contract `findings.json` and maps it to ledger rows and remediation issue drafts with three-way dedup, and add a conformance check wired into `bun run verify`. Part of epic #1518; child 3 of 4, consumed by #1860 (auditor agent). Pareto: Gain 7, Effort 5, Priority 7 x 6 = 42 (>= 30, plan proceeds). No behaviour change for non-audit campaigns: nothing here is imported by an existing runtime path.

Pinned decisions (confidence >= 80, no owner question):
- **D1 Snapshot content.** Mercure has not yet published a machine-readable contract artifact; the only source is the body of AI/mercure#1088 (read via `gt issue view 1088`). The snapshot therefore records exactly what that body fixes: envelope fields `id, dimension, severity, title, file, evidence, remediation, dedup_key`; labels `audit`, `audit/remediation`; issue title format `[audit] <skill> <mode> — <repo> …`; report path pattern `documentation/audits/<dimension>/run-<N>/`; report frontmatter keys `type, skill, mode, created, target, status: draft` plus `category: audit`; the dimension list from the issue's coverage map; severity scale = Mercure's four tiers `CRITICAL|HIGH|MEDIUM|LOW` (the same vocabulary `MERCURE_SEVERITY_TIERS` in `scripts/lib/worker-json/constants.ts` already maps). It carries `contract_version: "1.0.0"`, `synced_at`, `source: "AI/mercure#1088"` and `source_status: "issue-body"` so a later maintainer sync from a real Mercure artifact replaces it without a schema change. The contract is never edited here; a Mercure change is a re-sync.
- **D2 Fail closed.** `loadContract` accepts only major `1`; an unknown or malformed `contract_version` throws. A findings envelope carrying `contract_version` with another major is rejected the same way.
- **D3 Ledger mapping.** Two new V-code rows: `V-AUDIT-03` (conformance check, BLOCK, enforced by `scripts/checks/audit-conformance.check.ts`) and `V-AUDIT-04` (an audit-contract finding recorded in the ledger by the adapter, WARN in the table). Ledger row `severity` is the existing documented tier collapse (`CRITICAL|HIGH` -> `BLOCK`, `MEDIUM|LOW` -> `WARN`, via `MERCURE_SEVERITY_TIERS`, as `findings-ledger.md` already allows); the row `summary` carries the token `[audit:<dedup-key>]` so the ledger needs no new field and the write guard is unaffected.
- **D4 Dedup key.** `computeDedupKey = sha256(dimension | file | normalized(rule ?? title))` truncated to 16 hex chars (normalization: trim, lowercase, collapse whitespace). A finding is dropped when its computed key, or its contract `dedup_key`, appears in: a prior-run findings array, an open issue (marker `<!-- audit-dedup: <key> -->` in the body, which the remediation draft emits), or a ledger row (`[audit:<key>]` in `summary`). No new network call: the adapter takes the three corpora as plain inputs; fetching is #1860's job.
- **D5 PHILOSOPHY leg is skip-when-absent.** #1857 (PHILOSOPHY.md) holds its PR open for owner approval; failing the check when the file is absent would turn `main` red until then. So: absent file -> that leg is a documented SKIP (precedent `parity-matrix.check.ts`); present file missing a required section -> FAIL. Required sections are matched by keyword regex, not exact heading, so #1857's wording can differ: version marker (`^Version: \d+\.\d+\.\d+`), role, why, features, coding procedures, goals/scope/non-goals, Mercure boundary, consumer boundary. Hence `depends_on` is empty; #1857 is a soft ordering only.
- **D6 Auto-mode coupling scope.** Scan `src/**`, `scripts/**`, `documentation/**` (except `documentation/audits/**`, historical analysis snapshots that discuss Mercure's old `--auto`), `PHILOSOPHY.md`, `README.md`, `AGENTS.md`, `ARCHITECTURE.md`. A line is a violation when it matches `AUTO_MODE` or `--auto` and does not carry a non-dependency marker (`no|never|without|not|non-dependency|does not|sans|jamais`). Exemptions (one declared list `AUDIT_CONFORMANCE_EXEMPT_PATHS` in the check): the check file, its test, the snapshot JSON, and the reference doc's own non-dependency sentence is covered by the marker rule. Live main currently has zero hits outside `documentation/audits/**` (verified with `git grep -nE "AUTO_MODE|--auto"`).

## Touch-Paths
- `scripts/lib/audit-findings.ts` (new)
- `scripts/lib/audit-findings.test.ts` (new)
- `scripts/checks/audit-conformance.check.ts` (new)
- `scripts/verify.audit-conformance.test.ts` (new; sibling convention `scripts/checks/<n>.check.ts` <-> `scripts/verify.<n>.test.ts`, see `new-file-test-pairing.check.ts`)
- `documentation/audits/mercure-audit-contract.json` (new vendored snapshot, beside `mercure-vcode-snapshot.json`)
- `documentation/reference/mercure-audit-contract.md` (new)
- `documentation/INDEX.md` (regenerated by `bun run scripts/generate-doc-index.ts --write`, never hand-edited)
- `scripts/lib/build/facts.ts` (`VCODE_TABLE_ROW_COUNT` only, plus a snapshot-staleness constant if D1's `synced_at` advisory is added)
- `src/references/blackhole-vcodes.md` (two rows: `V-AUDIT-03`, `V-AUDIT-04`)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the vcodes reference is a build source)

Not touched: any agent, `queue.json` handling, forge-sync (#1858) or the auditor runner (#1860).

## Documentation Impact
New `documentation/reference/mercure-audit-contract.md` (lifecycle frontmatter: `type: reference`, `status: current`, `review_trigger: "on release"`, `summary`, dates) documenting snapshot shape, version policy, re-sync procedure, adapter API, dedup rules and the conformance check; a one-line non-dependency statement ("Blackhole consumes this contract and has no dependency on any Mercure auto mode"). Search-before-write done: `documentation/reference/` holds only `check-utils-blast-radius.md`, `decision-log.md`, `product-principles.md`; `documentation/audits/` has no contract doc. `documentation/INDEX.md` row is regenerated. `blackhole-vcodes.md` rows are the V-code documentation. Check `product-principles.md` for an `active` ruling touching audit/auto before writing (none found affecting this plan).

## Critical Files
- `scripts/checks/vcode-parity.check.ts`
- `scripts/lib/mercure-vcode-snapshot.ts`
- `scripts/lib/worker-json/constants.ts`
- `src/references/blackhole-vcodes.md`
- `scripts/lib/build/facts.ts`
- `documentation/audits/mercure-vcode-snapshot.json`

## Codebase Conventions
- Snapshot pattern: `documentation/audits/mercure-vcode-snapshot.json` with `synced_at`, version, `source_files`; loader via `readJsonFile` from `scripts/lib/fs.ts` (V-INT-02, no new JSON reader). Snapshot staleness is advisory-only `ok: true` (precedent `V-MPARITY-02`), since CI cannot reach Mercure.
- Checks: `scripts/checks/<name>.check.ts` exports `runChecks = (): CheckResult[]`, glob-discovered by `scripts/verify.ts` (sorted `*.check.ts`); `EXPECTED_CHECK_COUNT` no longer exists (retired, R-01 #704), so no check-count bump is needed and none may be reintroduced. Result type `CheckResult` and `root` from `scripts/checks/check-utils.ts`. Check test pairing: `scripts/verify.<name>.test.ts`.
- Pure, unit-tested exported functions plus a thin `runChecks` (see `vcode-parity.check.ts`: `findVcodeParityMismatches`, `checkVcodeParity*`).
- Severity tier map: `MERCURE_SEVERITY_TIERS` in `scripts/lib/worker-json/constants.ts` (reuse, do not restate). V-code row count: `VCODE_TABLE_ROW_COUNT` is re-derived at implement time, never frozen at plan time (issue #769): read the live value via `parseVcodeTableRows` on the live `blackhole-vcodes.md` and set it to live count + 2. Look up severity per row with `grep -nF 'V-AUDIT-' src/references/blackhole-vcodes.md`.
- Hashing: reuse `createHash` style already in `scripts/lib/body-hash.ts`; do not add a dependency.
- Ledger row shape: `findings-ledger.md` field rules (`F-NNNNN` id assigned by the orchestrator, not by the adapter, so the adapter returns rows without `id`/`created_at` ordering concerns: it returns `LedgerRowDraft` objects; the single-writer invariant in `blackhole-state.md` keeps the orchestrator the only writer).
- Comment discipline: rationale lives once at the definition site; no issue numbers in source comments (V-DOC-05/06).
- Frontmatter for the new doc per `doc-governance.md` § Lifecycle Frontmatter; ref-doc filename `{concern-slug}.md`, no date suffix.

## Database/API Schema Changes
Public interface of `scripts/lib/audit-findings.ts` (V-API-01 baseline, additive only):
- `type AuditContract` (snapshot file shape): `contract_version`, `synced_at`, `source`, `source_status`, `envelope.required_fields`, `severity_scale`, `dimensions`, `labels {audit, remediation}`, `issue_title_format`, `report_path_pattern`, `report_frontmatter_keys`, `category`.
- `loadContract(path?: string): AuditContract` — throws on malformed JSON or version not matching `^1\.\d+\.\d+$`.
- `validateFindingsEnvelope(input: unknown, contract: AuditContract): { ok: true; findings: AuditFinding[] } | { ok: false; errors: string[] }` — requires every envelope field, `severity` in scale, `dimension` in contract dimensions, rejects unknown major.
- `computeDedupKey(f: Pick<AuditFinding,'dimension'|'file'|'title'> & { rule?: string }): string`.
- `mapToLedgerRows(findings, ctx: { issue_ref: number; pr_ref: number | null; phase: 'hunt'|'review'; now: Date }): LedgerRowDraft[]` (`vcode: 'V-AUDIT-04'`, tier-mapped severity, `status: 'open'`, summary with `[audit:<key>]`).
- `mapToIssueDrafts(findings, ctx: { skill: string; mode: string; repo: string }): IssueDraft[]` (title per contract format, labels `['audit/remediation']`, body with `<!-- audit-dedup: <key> -->` marker, `category: audit`).
- `dedupFindings(findings, corpora: { priorRuns: AuditFinding[][]; openIssueBodies: string[]; ledgerSummaries: string[] }): { kept: AuditFinding[]; dropped: { finding: AuditFinding; reason: 'prior-run'|'open-issue'|'ledger' }[] }`.
No change to `queue.json`, `findings-ledger.json` schema, config keys or any worker JSON schema.

## Execution Strategy & Stop Conditions
- If the live `blackhole-vcodes.md` already contains a `V-AUDIT-03` or `V-AUDIT-04` row (another PR landed first), then stop and take the next free numbers instead of overwriting.
- If `git grep -nE "AUTO_MODE|--auto"` over the D6 scope shows more than the three known `documentation/audits/**` files plus new ones from this PR, then stop and add each to the exempt list with a one-line reason only if it is a historical analysis; otherwise reword it, never weaken the matcher.
- If `scripts/checks/content-gates.check.ts` reports a new file or `facts.ts`/`blackhole-vcodes.md` over its ceiling, then stop and shrink the addition rather than raise a ceiling.
- If #1857 has merged and `PHILOSOPHY.md` fails the required-section regexes, then stop and align the regexes to its headings (a regex edit, not a PHILOSOPHY edit), and record the pairing in the reference doc.
- If a red-before-green test cannot be shown failing against an unfixed fixture first, then stop: the check is unfalsifiable (V-UNFALSIFIABLE-01).
- Do not run the suite locally; push and read the CI result (ci-first). Local runs limited to one scoped spec through `with-test-lock`.

## Task Breakdown
- [ ] **Vendor snapshot**: create `documentation/audits/mercure-audit-contract.json` per D1. — **AC**: `jq -e '.contract_version|test("^1\\.[0-9]+\\.[0-9]+$")' documentation/audits/mercure-audit-contract.json` exits 0 and the file has keys `synced_at`, `source`, `envelope`, `severity_scale`, `dimensions`, `labels`, `issue_title_format`, `report_path_pattern`, `report_frontmatter_keys`, `category`.
- [ ] **Adapter tests first** (`scripts/lib/audit-findings.test.ts`, V-TEST-01/02): valid envelope, unknown-major reject, missing-field reject, bad severity reject, ledger mapping, issue-draft mapping, three dedup corpora. — **AC**: each listed case is an `it()`; run before the implementation and observed failing for the expected reason (module missing / assertion), then passing in CI.
- [ ] **Adapter** (`scripts/lib/audit-findings.ts`): implement the API above, reusing `readJsonFile` and `MERCURE_SEVERITY_TIERS`. — **AC**: the test `valid envelope maps to ledger rows` asserts `vcode === 'V-AUDIT-04'`, tier-mapped severity and `[audit:` token; `duplicates against ledger, open issues and a prior run are dropped` asserts all three `dropped[].reason` values; `loadContract` on a `2.0.0` fixture throws.
- [ ] **Conformance check tests first** (`scripts/verify.audit-conformance.test.ts`): red-before-green for each failure mode on temp-dir fixtures. — **AC**: three named tests (`auto-mode coupling`, `bad contract version`, `missing PHILOSOPHY section`) each assert `ok === false` on the broken fixture and `ok === true` on the fixed one; a fourth asserts absent `PHILOSOPHY.md` yields `ok: true` with a SKIP detail; a fifth asserts a non-dependency line (`no --auto dependency`) passes.
- [ ] **Conformance check** (`scripts/checks/audit-conformance.check.ts`): pure functions `findAutoModeCoupling(files)`, `checkContractVersion(contract)`, `findMissingPhilosophySections(text)`, wired in `runChecks`, ids `V-AUDIT-03`, `ok:false` on a failure (blocking, unlike the advisory parity checks, because every input is in-repo and fixable by the diff). — **AC**: `bun run scripts/verify.ts` (CI) lists `V-AUDIT-03` ok on main with zero violations; the three failure fixtures fail.
- [ ] **V-code rows**: add `V-AUDIT-03` (BLOCK, site `scripts/checks/audit-conformance.check.ts`) and `V-AUDIT-04` (WARN, site `scripts/lib/audit-findings.ts`) to `src/references/blackhole-vcodes.md`; set `VCODE_TABLE_ROW_COUNT` to live count + 2 (derive at implement time). — **AC**: `grep -nF 'V-AUDIT-0' src/references/blackhole-vcodes.md` shows both rows with the stated severities, and `V-GROUND-01` (ground-truth check) passes in CI.
- [ ] **Reference doc + index**: write `documentation/reference/mercure-audit-contract.md`, run `bun run scripts/generate-doc-index.ts --write`. — **AC**: `bun run scripts/generate-doc-index.ts --check` exits 0 (V-DOCHEALTH-01/02/04) and the doc has the five lifecycle keys.
- [ ] **Rebuild**: `bun run build` to regenerate dist trees. — **AC**: `bun run build --check`-equivalent drift checks (`build.check.ts`, `claude-dist.check.ts`) pass in CI.
- [ ] **Non-audit regression guard**: confirm no existing file imports the new modules. — **AC**: `git grep -n "audit-findings" -- scripts src ':!scripts/lib/audit-findings*' ':!scripts/verify.audit-conformance.test.ts' ':!scripts/checks/audit-conformance.check.ts'` returns nothing.

## Sprint Contract
Every task above carries its own AC. Delivery is complete when CI is green on the pushed head (job names and statuses quoted as evidence), the snapshot, adapter, check, tests, reference doc and V-code rows are present, and the PR body has `Closes #1859` and `Part of #1518`.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | ADVISORY: new `.check.ts` implies its `scripts/verify.<n>.test.ts` pair (declared) and a V-code row plus `VCODE_TABLE_ROW_COUNT` (declared) |
| `ac_facts_literal_bump` | PASS (count derived live, not frozen) |
