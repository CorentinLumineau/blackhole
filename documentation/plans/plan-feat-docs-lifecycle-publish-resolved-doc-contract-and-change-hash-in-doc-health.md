---
type: plan
summary: "Slice 2 of the doc contract (issue 1740): publish the resolved contract and its hash in doc-health.json and emit an advisory V-DOCHEALTH-03 line when the hash changes"
status: archived
outcome: implemented
review_trigger: "on issue-close #1740"
created: 2026-12-03
last_updated: 2026-12-03
related:
  - documentation/decisions/ADR-077-doc-contract-resolved-per-campaign.md
---


# Plan - Issue #1740

## Objective

Slice 2 of #1402 (ADR-077; slice 1 is merged as `scripts/lib/doc-contract.ts`). Publish the resolved doc contract and a content hash of it in `.blackhole/doc-health.json`, and surface one advisory `V-DOCHEALTH-03` line when the hash differs from the last-seen one, so a contract edit by a consumer or a mercure upgrade is visible instead of silent.

Pareto: Gain 4, Effort 3, Priority 32 (gate >= 30 passes).

## Touch-Paths

- `scripts/lib/doc-contract.ts` (new export `hashDocContract`)
- `scripts/lib/doc-contract.test.ts`
- `scripts/doc-health-signal.ts` (`DocHealthSignal` type, `computeDocHealthSignal`, `runDocHealthSignal`, `main` output)
- `scripts/doc-health-signal.test.ts`
- `src/references/blackhole-state.md` (§ Doc-Health Signal, and the `doc-health.json` row in § Paths)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build` once; `scripts/**` and `src/references/**` are build inputs)

No owner-gated paths: the repo has no `contributor-contract.json`.

## Documentation Impact

- `src/references/blackhole-state.md`: § Doc-Health Signal documents the two new fields (`doc_contract`, `doc_contract_hash`), the last-seen-hash rule (the previous `doc-health.json` is the store) and the advisory change line; § Paths row for `doc-health.json` mentions the contract. `V-DOCHEALTH-03` stays advisory.
- `src/references/doc-governance.md` § Doc Contract: None, it already says resolution is per campaign; no behavior change there.
- ADR-077: None (slice 2 is already named in its Decision 5). `ARCHITECTURE.md`: None, no module boundary changes.

## Codebase Conventions

- Reuse `resolveDocContract(repoRoot, opts)` and its `ResolvedDocContract` (`scripts/lib/doc-contract.ts`); no second resolver (`V-INT-02`). The repo root is `path.dirname(docsDir)`, the same derivation `computeDocHealthSignal` already uses for the sweep.
- Hash: sha256 (`crypto.createHash`) over key-sorted canonical JSON of `contract` only (not `source`/`path`), so moving the same content between sources does not read as a change; the source is reported in `doc_contract` separately. One helper, exported from `doc-contract.ts` (the loader's home), not inlined in the signal.
- Field naming follows the issue text: `doc_contract: { source, path, schema_version, fellBackBecause }` (`path` and `fellBackBecause` `null` when absent); last-seen hash is `doc_contract_hash` (hex string).
- Last-seen store: the previous `.blackhole/doc-health.json`, read via `readJsonFile`-style tolerant read (missing, unparseable or no `doc_contract_hash` means "no prior hash", never a change line, so first run is silent). The file is already fully rewritten each turn by `writeDocHealthSignalAtomic`; no new file.
- The change line is appended to `detail` as `V-DOCHEALTH-03: doc contract changed (<old12> -> <new12>, source <source>)` and counts toward `doc_debt: "yes"` for that one turn only (the next run's previous hash equals the current one). `ok` stays advisory; no ledger append, no gate (`blackhole-state.md` § Doc-Health Signal).
- Tests need determinism: `computeDocHealthSignal` gains an options arg `{ previousContractHash?: string | null; contractOptions?: ResolveDocContractOptions }`; tests pass `contractOptions: { mercureContractPaths: [] }` so the machine's installed mercure never leaks in. Existing exact `toEqual` cases are updated for the new keys.
- Tests are `bun:test`, fixtures via `makeTempDir`. Comments: rationale once, no issue numbers in source (`V-DOC-05/06`).

## Task Steps

1. **Red first** (tests written before code; not executed locally per the no-local-tests rule, CI verifies).
   - `doc-contract.test.ts`: `hashDocContract` is stable under key order, differs when `required_keys` differs, equal for equal content.
   - `doc-health-signal.test.ts`: (a) clean bundled fixture has `doc_contract.source === 'bundled'`, `path === null`, `fellBackBecause === null`, `schema_version === 1`, a 64-char `doc_contract_hash`, `doc_debt: no`; (b) a consumer `documentation/schema/doc-contract.json` with changed `required_keys` yields `source: 'consumer'`, a different hash, and, given the bundled hash as `previousContractHash`, a `detail` containing `V-DOCHEALTH-03: doc contract changed` and `doc_debt: yes`; (c) same hash as previous gives no change line; (d) no previous hash gives no change line; (e) an invalid consumer file yields `source: 'bundled'` and `fellBackBecause` naming the consumer file; (f) `runDocHealthSignal` twice on one temp repo: run 1 silent, edit the consumer contract, run 2 emits the line, run 3 silent again.
2. **Implement** `hashDocContract(contract: DocContract): string` in `doc-contract.ts` (recursive key sort, `JSON.stringify`, sha256 hex).
3. **Implement** in `doc-health-signal.ts`: extend `DocHealthSignal` with `doc_contract` and `doc_contract_hash`; `computeDocHealthSignal` resolves the contract for `path.dirname(docsDir)`, builds the fields, appends the change line to `detail` when `previousContractHash` is a non-empty string different from the new hash, and derives `doc_debt` from the merged detail with the existing `FOREIGN_INDEX_NOTE` exemption; `runDocHealthSignal` reads the prior `doc_contract_hash` from the existing file before overwriting; `main` prints `doc_contract=<source> doc_contract_hash=<first 12>`.
4. **Docs**: update `src/references/blackhole-state.md` as listed; then `bun run build` (generation only) so committed trees match.
5. Scout Check: one improvement inside the diff, recorded in the PR body ("code already clean" counts).

## Acceptance Criteria (machine-verifiable)

- **AC1** (signal carries the field): `scripts/doc-health-signal.test.ts` case (a) asserts `doc_contract` equals `{ source: 'bundled', path: null, schema_version: 1, fellBackBecause: null }` and `doc_contract_hash` matches `/^[0-9a-f]{64}$/`. Verified by the CI test job on the pushed head.
- **AC2** (test covers a changed consumer file): cases (b) and (f) assert the `V-DOCHEALTH-03: doc contract changed` line appears exactly once after the consumer file edit and is absent on the following run.
- **AC3** (hash semantics): `doc-contract.test.ts` asserts key-order invariance and sensitivity to `lifecycle.required_keys`.
- **AC4** (fallback visible): case (e) asserts `fellBackBecause` is non-null and contains the consumer path.
- **AC5** (docs): `grep -n "doc_contract_hash" src/references/blackhole-state.md` returns at least one line, and `bun run build` leaves `git status --porcelain` showing only the touch-path files and generated trees; CI `V-TREE-01`/drift checks green.
- **AC6** (no regression): existing `doc-health-signal.test.ts` cases still pass with updated expected objects; `doc_debt` for a tree with no prior hash is unchanged.

## Execution Strategy & Stop Conditions

- Small, single concern; one PR. If `doc-health-signal.ts` has been changed on `main` by a concurrent PR, rebase and re-read both sides before editing.
- Stop condition: if CI shows a failing test in `doc-health-signal.test.ts` caused by a machine-dependent mercure contract, then pass `contractOptions` in that call site instead of loosening the assertion.
