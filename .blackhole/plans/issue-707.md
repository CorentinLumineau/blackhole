---
issue: #707
plan_base_commit: f28dcee5
track: quick
task_type: bugfix
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #707

## Objective

Fix `V-CONFIG-02`'s coverage gap for nested config blocks that are documented as a single
parent-block row instead of one row per leaf, so a config carrying `router_confidence_thresholds`
passes registration checking. This is item R-04 of
`documentation/plans/plan-retrospective-v0.21.0-remediation.md`.

**Root cause.** `flattenConfigKeys` (`scripts/checks/config-registration.check.ts`) recursively
flattens nested objects into dot-path leaf keys (`router_confidence_thresholds.split`,
`.design`, …). `parseConfigTemplateKeys` only registers a key when it finds a literal `Field`
column entry in `src/references/config-template.md`'s table. For `docs_governance`, `kaizen`,
`incident_mode`, and `autonomy`, the template already carries one row per leaf (e.g.
`docs_governance.enabled`), so those blocks' flattened keys match one-to-one. `config-template.md:47`
documents `router_confidence_thresholds` as a **single parent row** whose Description prose lists
the leaf names in English ("keyed by `split`, `design`, …") — never as individual `Field` rows.
`findUnregisteredConfigKeys` therefore reports every `router_confidence_thresholds.*` leaf as
unregistered even though the block **is** documented, just not in a shape the parser can see.

**Live-failure verification (do not re-run `bun run verify` — read the files instead, per Tool
guidance).** `.blackhole/config.json` at `plan_base_commit` does **not** contain
`router_confidence_thresholds` at all (`grep -n router_confidence_thresholds .blackhole/config.json`
returns zero matches) — `bun run verify` passes `V-CONFIG-02` on this repo's current committed
config, contrary to the issue evidence's framing ("`bun run verify` fails … when
`.blackhole/config.json` is present"). `fixtures/config.example.json` also omits the block, so it
already passes trivially. The defect is real but **latent**: it fires the moment any config
(committed or a campaign's own) sets the documented `router_confidence_thresholds` field, which
is a legitimate, already-documented field — not a hypothetical. Task 2 below adds a test that
exercises this with the live `config-template.md` content plus a synthesized
`router_confidence_thresholds` object carrying all 8 documented sub-keys, proving the fix against
the real file rather than only a fixture.

**Approach decision (Hard Choice Protocol).** Two approaches satisfy the AC: (a) teach the check
to treat a documented parent row that names its sub-keys as covering them, or (b) add one
`Field` row per leaf to `config-template.md` (mirroring `docs_governance`/`kaizen`). **Chosen:
(a).** Rationale: R-16 (`#723`, blocked on this issue) is about to add a `resolution:` sentence
"per nested block row" to `config-template.md` — i.e. it treats each nested block's **single
row** as the canonical SSOT anchor for that block's gating semantics. Adding 8 new per-leaf rows
for `router_confidence_thresholds` (approach b) would leave R-16 with an ambiguous target (the
parent row? every leaf row?) and would not fix the underlying defect class — a future nested
block documented only in prose would reproduce the same gap. Approach (a) fixes the general case:
any nested block may be documented as a single row carrying a machine-parseable
`(sub-keys: a, b, c)` marker in its Description cell, and the check registers `<parent>.<leaf>`
for each named leaf. This is the harder, more scalable fix — it costs one parser extension today
in exchange for never needing per-leaf template rows again. `docs_governance`/`kaizen`/
`incident_mode`/`autonomy` are unaffected (their leaves already have individual rows) and are not
touched by this plan. Confidence: High.

## Touch-Paths
- `scripts/checks/config-registration.check.ts`
- `scripts/verify.config-registration.test.ts`
- `src/references/config-template.md` plus all generated dist trees per `scripts/lib/build/targets.ts`

## [If docs_governance.enabled] Documentation Impact

- `src/references/config-template.md` is itself the field-registration reference this issue
  fixes — already listed under Touch-Paths, not a separate consumer doc.
- `bun run build` regenerates the mirrored copies of `config-template.md` across the committed
  dist trees (`scripts/lib/build/targets.ts` is the SSOT for which trees — do not hand-enumerate,
  Ground rule 3 of the remediation plan); these are committed in the same PR as generated output,
  not hand-edited.
- No `documentation/` tree file is touched directly by the code change. Per the durable-plan-
  staging obligation (ADR-021 D3), this plan itself is staged for promotion into
  `documentation/plans/plan-fix-config-registration-parent-key-coverage-for-nested-config-blocks-router-conf.md`
  plus a `documentation/INDEX.md` row — both staged under `.blackhole/staged/707/` for the
  implementer's carry-step, not written directly (no branch exists yet at plan time).

## Task Steps

1. **TDD Baseline Verification** — run `bun test scripts/verify.config-registration.test.ts` and
   record the pass/fail count before any edit. **AC**: baseline count quoted in the completion
   evidence; all existing tests pass (this is a pre-existing green file, not a regression fix).

2. **Write Failing Tests** — in `scripts/verify.config-registration.test.ts`, add:
   - A `parseConfigTemplateKeys` unit test: given a template snippet row
     `` | `router_confidence_thresholds` | no | Per-flag thresholds (sub-keys: split, design) | ``,
     assert the returned key set contains `router_confidence_thresholds`,
     `router_confidence_thresholds.split`, and `router_confidence_thresholds.design`.
   - A `findUnregisteredConfigKeys` regression-guard test: using the same snippet, flatten a
     config object `{ router_confidence_thresholds: { split: 70, undocumented_leaf: 1 } }` and
     assert the result equals `['router_confidence_thresholds.undocumented_leaf']` — proves a
     sub-key not named in the marker still fails (issue AC item 3).
   - A live-tree integration test: `parseConfigTemplateKeys(read('src/references/config-template.md'))`
     against a flattened `router_confidence_thresholds` object carrying exactly the 8 documented
     sub-keys (`split`, `design`, `plan_mode`, `security`, `docs`, `brainstorm`, `analysis`,
     `ui`) — assert `findUnregisteredConfigKeys` returns `[]`. This is the "passes … with the
     live `router_confidence_thresholds` block" AC, proven against the real file content.
   **AC**: all three new tests exist and fail for the expected reason (`bun test
   scripts/verify.config-registration.test.ts` shows them red) before Task 3 lands — the marker
   doesn't exist yet in `config-template.md` and the parser doesn't recognize it.

3. **Implement Minimal Logic** — restricted strictly to the Touch-Paths:
   - `scripts/checks/config-registration.check.ts`: add a header comment (near the existing
     `V-CONFIG-02` comment block) documenting the chosen convention — a nested block is
     registered either as one `Field` row per leaf (existing convention, unchanged for
     `docs_governance`/`kaizen`/`incident_mode`/`autonomy`) or as a single parent row whose
     Description cell ends with a `(sub-keys: a, b, c)` marker, citing issue #707. Extend
     `parseConfigTemplateKeys` to read the Description cell (`cols[3]`) for each row, match
     `/\(sub-keys:\s*([^)]+)\)/`, split the captured group on `,`, strip backticks/whitespace via
     the existing `stripCell` helper, and add `${field}.${subKey}` to the returned key set for
     each named leaf (in addition to the existing `field` entry).
   - `src/references/config-template.md`: append `` (sub-keys: split, design, plan_mode,
     security, docs, brainstorm, analysis, ui)`` to the end of the `router_confidence_thresholds`
     row's Description cell (line 47) — no other row changes.
   - Run `bun run build` to regenerate the mirrored dist trees for the touched `src/references/`
     file, then `git status --porcelain` to confirm only generated-tree files changed outside the
     three declared Touch-Paths.
   **AC**: the three tests from Task 2 now pass; `git diff --stat` shows no file outside the
   declared Touch-Paths and their build-generated mirrors.

4. **Verify Integrity**:
   - `bun test scripts/verify.config-registration.test.ts` — full file green, count quoted.
   - `bun run verify` — `V-CONFIG-02` passes; no new failures introduced by the `bun run build`
     regeneration (content-gate/doc-sync checks on the touched `src/references/config-template.md`
     mirrors). Quote the full pass/fail tally.
   **AC**: both commands' output quoted in the completion evidence with zero failures.

5. **Documentation Impact carry** — the implementer's carry-step
   (`implementer.md` § Carry Staged Artifacts) copies the two entries staged at
   `.blackhole/staged/707/` (durable plan body + `documentation/INDEX.md` row) into the PR per
   the `manifest.json` written alongside this plan. **AC**: PR diff includes
   `documentation/plans/plan-fix-config-registration-parent-key-coverage-for-nested-config-blocks-router-conf.md`
   (new file) and the corresponding `documentation/INDEX.md` row append.

## Rollback
Revert the three-file diff (check, test, template) plus the `bun run build` regeneration; no
schema, data, or state migration is introduced.
