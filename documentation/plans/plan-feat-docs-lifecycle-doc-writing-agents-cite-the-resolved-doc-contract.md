---
type: plan
summary: "Plan for doc-writing agents citing the resolved doc contract instead of restating lifecycle keys (slice 3 of #1402)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1741"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/decisions/ADR-077-doc-contract-resolved-per-campaign.md]
---

# Plan - Issue #1741

## Objective

Slice 3 of #1402 (ADR-077). The doc-writing agent sources cite the resolved doc contract (`doc_contract` in `.blackhole/doc-health.json`, published by slice 2 / #1740) instead of restating the lifecycle key list in prose, and `doc-governance.md` names the contract JSON as the SSOT for those lists.

Pareto: Gain 4, Effort 3, Priority 32 (gate >= 30 passes).

Dependency: slice 2 (#1740, PR #1892) must be merged first; the new citation points at the `doc_contract` field it adds. Implement only on a base that contains it; if it is not merged, return blocked on that dependency.

## Touch-Paths

- `src/agents/planner.md` (Step 7 durable-plan staging: the lifecycle key list)
- `src/agents/implementer.md` (the companion-doc frontmatter obligation sentence)
- `src/references/audit-modules/27-doc-governance-judgment-audit.md` (the `V-DOC-GOV-02` row, the reviewer's Doc-Governance Judgment Audit; `reviewer.md` only carries a stub naming the codes and needs no edit)
- `src/references/doc-governance.md` (§ Lifecycle Frontmatter "Five lifecycle keys" paragraph, § Doc Contract)
- `scripts/doc-contract-citation.test.ts` (new)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build` once; `src/**` is a build input)

No owner-gated paths: the repo has no `contributor-contract.json`.

## Documentation Impact

- `src/references/doc-governance.md`: § Doc Contract states that the resolved contract, published as `doc_contract` in `.blackhole/doc-health.json` (source, path) with its file as the SSOT for `lifecycle.required_keys`, is what agents read; the bundled default file `scripts/lib/doc-contract.default.json` is the fallback when no signal exists. The parenthesized key list in § Lifecycle Frontmatter is replaced by that pointer; the YAML example and field table stay (they document the schema's values, not the required set).
- `ARCHITECTURE.md`, ADR-077: None, the decision already covers agent citation (slice 3).

## Codebase Conventions

- One citation wording, defined once in `doc-governance.md` § Doc Contract and referenced by symbol elsewhere (`V-DRY-01`, Comment Discipline: rationale once). Agents say "the required lifecycle keys of the resolved doc contract (`doc-governance.md` § Doc Contract)" and never enumerate them.
- Read path for an agent: `jq '.doc_contract' .blackhole/doc-health.json` gives `source` and `path`; a `null` path means the bundled `scripts/lib/doc-contract.default.json`; an absent file or field means the same bundled default. No new script (V-INT-02: `resolveDocContract` and the signal already exist).
- Planner keeps the plan-specific VALUES (`type: plan`, `status: current`, `summary`, the `on issue-close #N` rule) since they are not the required-key list; only the enumeration of keys goes.
- Prose-regression tests live as `bun:test` readers of the `src/` markdown, same pattern as `scripts/architecture-constraints-carry-dedup.test.ts`. Gated by `docs_governance.write_governance`; semantics unchanged when governance is off.
- Content gates: net line change is about zero, no `CONTENT_GATE_BUDGETS` ceiling is approached; `V-AUDIT-01` module registry is untouched (no module added or re-coded).

## Task Steps

1. **Red first** (written before the edits; not executed locally per the no-local-tests rule, CI verifies). `scripts/doc-contract-citation.test.ts` reads the four source files and asserts: (a) none of `planner.md`, `implementer.md`, `27-doc-governance-judgment-audit.md` contains a line holding all of `review_trigger`, `created` and `last_updated` together; (b) each of the three contains `doc_contract` or `§ Doc Contract`; (c) `doc-governance.md` § Doc Contract names `doc-health.json` and `lifecycle.required_keys` as the SSOT and its § Lifecycle Frontmatter no longer contains the "Five lifecycle keys (" enumeration.
2. **planner.md**: in Step 7 item 2 replace "(`type: plan`, `summary`, `status: current`, `review_trigger`, `created`, `last_updated`)" with a citation of the resolved contract's required keys, keeping the values rule for `type`, `status` and `summary`.
3. **implementer.md**: extend the existing frontmatter-obligations sentence to cite the resolved contract's required keys.
4. **27-doc-governance-judgment-audit.md**: the `V-DOC-GOV-02` row becomes "Added/modified doc missing a key listed in the resolved contract's `lifecycle.required_keys` (read `doc_contract` from `.blackhole/doc-health.json`, else the bundled default)", trigger and resolution cells unchanged.
5. **doc-governance.md**: reword the "Five lifecycle keys" paragraph to cite § Doc Contract, and add to § Doc Contract the one sentence naming `.blackhole/doc-health.json` `doc_contract` and its file as the SSOT agents read.
6. `bun run build` (generation only), run twice; the second run must produce no diff.
7. Scout Check: one improvement inside the diff, recorded in the PR body ("code already clean" counts).

## Acceptance Criteria (machine-verifiable)

- **AC1** (no restated list): `scripts/doc-contract-citation.test.ts` case (a) passes for `planner.md`, `implementer.md` and the audit module 27 file. Equivalent grep: `grep -nE "review_trigger.*created.*last_updated" src/agents/planner.md src/agents/implementer.md src/references/audit-modules/27-doc-governance-judgment-audit.md` returns no line. Verified by the CI test job on the pushed head.
- **AC2** (citation present): case (b) passes: each of the three files cites `doc_contract` or `§ Doc Contract`.
- **AC3** (SSOT named): case (c) passes: `doc-governance.md` names `doc-health.json` and `lifecycle.required_keys` as the SSOT, and the enumeration paragraph is gone.
- **AC4** (idempotent build): `bun run build` twice leaves `git status --porcelain` listing only touch-path files and generated trees, with no change between the first and second run; CI build/drift and `V-TREE-01` checks green.
- **AC5** (no regression): existing audit-module registry tests (`scripts/verify.audit-modules.test.ts`) and content-gate checks stay green, since module 27 keeps its `vcodes:` list and file name.

## Execution Strategy & Stop Conditions

- Single concern, one PR, after #1892 merges. Stop condition: if `origin/main` lacks `doc_contract` in `scripts/doc-health-signal.ts` at implement time, then halt and return blocked on #1740 rather than citing a field that does not exist.
- Stop condition: if a restated key list is found in another agent source outside the three named files (for example `investigator.md`), then add it to the same PR only if inside Touch-Paths, otherwise file a follow-up issue.
