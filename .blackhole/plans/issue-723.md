---
issue: 723
plan_base_commit: 09f2ef3
track: quick
task_type: null
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 5
ruling_conflicts: []
---

# Plan - Issue #723 — gate-resolution SSOT line per block + V-GATE-02 scan

## Objective

`src/references/config-template.md`'s gate-resolution clause — "absent block, absent field, or
explicit `false`" — is copy-pasted prose at 9 call sites across 6 files (not 8; the grep below
found one more than the issue body enumerated, all citing the same `docs_governance.enabled`
row), and one of the nine already drifted (`reviewer.md`'s §25 copy silently dropped its
`, issue #477` suffix while the other eight kept it — the exact defect class this issue exists to
prevent). Give each nested config block a single, explicitly labeled `**Resolution**:` sentence
in `config-template.md`, point every consumption site at it instead of restating it, and add a
mechanical `V-GATE-02` (WARN) check so a tenth future duplicate fails `bun run verify` by name
instead of silently drifting a second time.

Gate semantics (which flags gate which feature, and their defaults) are unchanged end to end —
this is a citation/DRY refactor only (`V-DRY-01`), never a behavior change.

## Touch-Paths

- `src/references/config-template.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/SKILL.md` (source; plus all generated dist trees per `scripts/lib/build/targets.ts`)
- `src/agents/implementer.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/agents/reviewer.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/agents/orchestrator.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/references/orchestrator-delegation.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/references/doc-governance.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`)
- `src/references/blackhole-vcodes.md` (source; plus all generated dist trees per
  `scripts/lib/build/targets.ts`) — **HOT FILE**, see below
- `scripts/checks/gate-resolution-citation.check.ts` (new)
- `scripts/verify.gate-resolution-citation.test.ts` (new)

**Hot-file warning**: `src/references/blackhole-vcodes.md` is wave-locked to one worker at a
time (only a one-row table append here — low collision risk, but the orchestrator must still
sequence this issue's worker so it does not overlap another in-flight worker touching the same
file).

## Documentation Impact

None — `config-template.md` is itself the living reference for this convention (already a
Touch-Path); no separate `documentation/` companion doc describes the gate-resolution clause, so
there is nothing else to update and nothing to stage under `.blackhole/staged/723/`.

## Codebase Conventions

| Concern | Existing pattern | Citation |
|---|---|---|
| Marker-based content-drift check module shape | A `checkX(): CheckResult` pure function returning `{ id: 'V-CODE', ok, detail? }`, with a `runChecks(): CheckResult[]` entrypoint glob-discovered by `verify.ts` — no manual registration | `scripts/checks/gate-content-contract.check.ts:8-22` (closest analog: scans N files for a required marker, fails naming each missing file) |
| Injectable-content test shape | Pure function takes optional `Record<string, string>`/string params (defaults to `read()` of the real file) so tests can pass literal fixture strings without touching disk; a second `describe` block runs `runChecks()` against the live tree as a regression guard | `scripts/verify.gate-content-contract.test.ts:1-41` |
| Repo-relative file read / root resolution | `read(rel)` and `root` from `check-utils.ts` — never a local `fs.readFileSync(path.join(...))` reimplementation | `scripts/checks/check-utils.ts:6-9` |
| Multi-file tree scan helper | `walkMdFiles(dir)` returns repo-relative `.md` paths under a directory — reuse for "every file under `src/`" rather than a new glob | `scripts/lib/check-common.ts:55-56` |
| Shared missing-marker filter | `findMissingGateMarkers(content, required[])` — reused by 4 existing checks; not needed here since this check looks for a *banned* pattern rather than *required* markers, but its "reuse, don't reimplement a filter" precedent applies to the new `findDuplicatedResolutionClauses` helper (export it for direct unit coverage, same rationale) | `scripts/lib/check-common.ts:16-17` |
| V-code table row shape | `\| Code \| Rule \| Severity \| Primary enforcement site \|` pipe table, one row per code, `WARN` severity rows already present (e.g. `V-DOC-GOV-02`) | `src/references/blackhole-vcodes.md` (grep `\| V-DOC-GOV-02 \|` for the exact column shape to match) |
| Existing "structural self-consistency" V-codes precedent | `V-GATE-01` (`agents.check.ts`), `V-GATECONTENT-01` (`gate-content-contract.check.ts`), `V-CONFGATE-01` (`config-gate.check.ts`) are all `bun run verify`-only checks with **no row in `blackhole-vcodes.md`** — a real precedent for leaving `V-GATE-02` out of the table too, but issue #723's own AC explicitly scopes `blackhole-vcodes.md` as a touch path, so the row is added per that explicit instruction (noted as a discovery below, not acted on beyond this issue) | `src/references/blackhole-vcodes.md` (absence confirmed by grep for `GATE`/`CONFGATE`) |
| Content-gate LOC budgets (must not regress) | `src/agents/orchestrator.md`: maxSectionLoc 18 / maxFileLoc 185 (razor-thin); `reviewer.md`: 804/902; `implementer.md`: 371/755; `orchestrator-delegation.md`: 213/213 (single-section file). `config-template.md`, `doc-governance.md`, `SKILL.md`, `blackhole-vcodes.md` carry **no** budget entry | `scripts/lib/build/facts.ts:118-129` (`CONTENT_GATE_BUDGETS`) |

## Execution Strategy & Stop Conditions

- Edits to `orchestrator.md`, `orchestrator-delegation.md`, `implementer.md`, and `reviewer.md`
  (task 4 below) are **in-place text shortenings within existing lines/bullets**, never new
  lines — this is what keeps the razor-thin `orchestrator.md` budget (18/185) safe. If a diff on
  any of these four files adds a net new line versus its current line count, stop before running
  `bun run build` and rewrite the replacement text to fit on the existing line(s) instead of
  raising a budget in `facts.ts`.
- After task 4's edits, run `grep -rn "absent block, absent field\|absent \`docs_governance\` block, absent \`enabled\` field" src/` — if it returns any match outside `src/references/config-template.md`, stop: a tenth site exists that this plan's citation list did not enumerate, and it must be fixed in the same task before moving on (never leave a known-drifted site for a later issue).
- After `bun run build`, run `bun run verify` and read the `V-CONTENTGATE-01` result specifically for the four budgeted files above — if any of them fails, revert that file's task-4 edit and retry with a shorter citation string (e.g. drop the "local effect" parenthetical) rather than proceeding to commit a budget-breaking diff.
- If the new check's real-tree regression test (`runChecks()` against the live tree) reports `ok: false` after tasks 3-4 land, read its `detail` field for the exact `file:line` before touching anything further — do not re-run the same edit twice on a guess; the detail names the miss precisely.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test scripts/verify.gate-content-contract.test.ts scripts/verify.config-gate.test.ts` to confirm the sibling gate-check test harness is green before any edit. — **AC**: both test files report 0 failures; pass counts quoted in the completion evidence.

- [ ] **Write Failing Tests**: Create `scripts/verify.gate-resolution-citation.test.ts`, importing `findDuplicatedResolutionClauses` and `runChecks` from `./checks/gate-resolution-citation.check.ts` (module does not exist yet). Cover, with literal fixture strings (mirroring `scripts/verify.gate-content-contract.test.ts`'s injectable-param pattern): (a) the single-line clause `"(absent block, absent field, or explicit \`false\` — SSOT: ...)"` is detected; (b) the backtick-wrapped variant `"(absent \`docs_governance\` block, absent \`enabled\` field, or explicit \`enabled: false\`"` is detected; (c) the same clause **wrapped across two lines** (e.g. `"absent block, absent\n    field, or explicit"`) is still detected, with the correct 1-indexed line number; (d) a clean file with no clause produces zero hits; (e) `src/references/config-template.md` itself is exempt even when it contains the phrase; (f) `hunt/parity.md`'s existing shorter phrasing `"absent block/\`false\` ⇒ this heuristic is inapplicable"` (no "field") produces **no** false-positive hit; (g) a `runChecks()`-against-the-live-tree regression test asserting `{ id: 'V-GATE-02', ok: true }` (this assertion is expected to fail — RED — until tasks 3-4 land). — **AC**: `bun test scripts/verify.gate-resolution-citation.test.ts` run now fails with a module-resolution error on the `./checks/gate-resolution-citation.check.ts` import (RED), confirmed in the completion evidence.

- [ ] **Add `**Resolution**:` sentences to `config-template.md`**: insert one bolded, labeled `**Resolution**: ...` sentence into each of the 9 nested-block sites: the 6 existing contract-note paragraphs at lines 112 (`docs_governance`), 127 (`kaizen`), 134 (`incident_mode`), 142 (`autonomy`), 152 (`merge_mode`), 163 (`display_targets`) — each sentence stated first, before the note's existing explanatory prose, which stays otherwise unchanged — and the 3 field-table one-line cells at lines 83 (`wave_scheduling`), 94 (`resource_policy`), 106 (`issue_484_disposition`), where the existing `absent block = X` fragment is relabeled `**Resolution**: absent block ⇒ X` in place. Exact wording per block: `docs_governance` — "absent block, absent field, or explicit `false` ⇒ inert."; `kaizen` — "absent block, or `kaizen.enabled` explicitly `false` ⇒ inert."; `incident_mode` — "absent block, or `incident_mode.enabled` explicitly `false` ⇒ inert."; `autonomy` — "never inert as a whole (ADR-014) — absent block or an unset sub-field falls back to that sub-field's own default; there is no master off switch." (deliberately diverges from the block/field/false shape, per the block's own existing note); `merge_mode` — "no default (ruling R-002) — absent or invalid ⇒ bootstrap-blocking, never a silent fallback." (also deliberately diverges); `display_targets` — "absent or empty array ⇒ inert (visual evidence gate is a no-op end to end)." — **AC**: `grep -c '\*\*Resolution\*\*:' src/references/config-template.md` returns exactly `9`; `bun run build` still succeeds (file carries no content-gate budget entry, so no LOC ceiling to check, but a broken table/markdown would still fail the build's markdown-shape passes).

- [ ] **Replace the 9 duplicated citations with short-form references**: in each of the 6 files below, replace the full "(absent block, absent field, or explicit `false` — SSOT: `config-template.md`'s `docs_governance.enabled` row[, issue #477])" clause with the short form `` per `config-template.md` § `docs_governance` resolution `` plus a brief same-clause local-effect note, leaving every other condition in the sentence (e.g. `companion_files === false`, `write_governance === false`) untouched. Sites: `src/SKILL.md:56-60` (Companion-file scaffold gate); `src/references/doc-governance.md:8-12` (top intro paragraph); `src/agents/orchestrator.md:135` (Ruling Re-Check Gate bullet); `src/references/orchestrator-delegation.md:79-83` (`docs_impact` confidence-gate sentence); `src/agents/implementer.md:294-297` (Write-governance docs-only bullet); `src/agents/reviewer.md:187` (§10 Config gate), `:387` (§19 Config gate), `:572` (§25 Config gate — this is the drifted site missing `, issue #477`; it gets the same short-form fix as the other three, closing the drift for good rather than patching the missing suffix), `:662` (§27 Config gate). — **AC**: `grep -rn "absent block, absent field\|absent \`docs_governance\` block, absent \`enabled\` field" src/` returns **zero** matches; `grep -rc 'config-template.md\x60 § \x60docs_governance\x60 resolution' src/SKILL.md src/references/doc-governance.md src/agents/orchestrator.md src/references/orchestrator-delegation.md src/agents/implementer.md src/agents/reviewer.md` sums to `9` (4 in `reviewer.md`, 1 each elsewhere); `bun run verify`'s `V-CONTENTGATE-01` result for `orchestrator.md`/`reviewer.md`/`implementer.md`/`orchestrator-delegation.md` still shows `ok: true` (no budget regression, per the Execution Strategy note above).

- [ ] **Implement `scripts/checks/gate-resolution-citation.check.ts` (`V-GATE-02`)**: export `findDuplicatedResolutionClauses(files: Record<string,string>): {file:string; line:number}[]` using a regex equivalent to `/absent\s+(?:\`[^\`]+\`\s+)?block,\s*absent\s+(?:\`[^\`]+\`\s+)?field,\s*or\s+explicit/gi` run against each file's full content (not line-by-line, so the two-line-wrapped variant from task 2's fixture (c) is caught — `\s+` matches the newline), excluding `src/references/config-template.md`; compute the match's line number by counting `\n` before its index. `checkGateResolutionCitation(files = Object.fromEntries(walkMdFiles('src').map(f => [f, read(f)])))` returns `{ id: 'V-GATE-02', ok: false, detail: <one 'file:line' entry per hit, joined '; '> }` when hits exist, else `{ id: 'V-GATE-02', ok: true }`. `runChecks = () => [checkGateResolutionCitation()]`. — **AC**: `bun test scripts/verify.gate-resolution-citation.test.ts` passes all 7 sub-tests from task 2 (GREEN), including the live-tree regression test now reporting `ok: true` because tasks 3-4 already landed.

- [ ] **Add the `V-GATE-02` row to `blackhole-vcodes.md`**: one new pipe-table row, `| V-GATE-02 | Gate-resolution clause restated outside its config-template.md \`**Resolution**\` sentence instead of cited by reference | WARN | scripts/checks/gate-resolution-citation.check.ts |`, placed near the other structural/self-consistency-style rows (e.g. adjacent to `V-CONFIG-02`). — **AC**: `grep -c '| V-GATE-02 |' src/references/blackhole-vcodes.md` returns `1`.

- [ ] **Full verification**: run `bun run build` then `bun run verify`. — **AC**: both commands exit `0`; `bun run verify`'s output includes a `V-GATE-02: ok: true` line; no other check's `ok` value regresses from its pre-change baseline (spot-check `V-CONTENTGATE-01`, `V-CONFIG-02`, `V-ADR-01/02/03` unaffected).

## Sprint Contract

Every task above carries its own `— **AC**: ...` acceptance criterion; there is no task in this
plan relying on the blanket "all tests and linters pass" fallback. Definition of done for the
issue as a whole: `bun run verify` green, `V-GATE-02` present and `ok: true`, zero remaining
occurrences of the duplicated clause outside `config-template.md`, and 9 `**Resolution**:`
sentences present in `config-template.md`.

## Comment Discipline (V-DOC-06)

None of the edits above introduce source-code comments referencing issue #723 or PR numbers —
this is prose-only markdown content. If the new check module's header comment cites this issue
for context (permitted, matching `gate-content-contract.check.ts`'s own `#483` self-citation
precedent), keep it to the module header only, never repeated at the function/call-site level; a
regression test may additionally carry `#723`-style context in its **test name** only, never in
a body comment.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no DB/API schema in scope |
| `ac_mapping` | PASS — every task carries a machine-verifiable `— **AC**:` |
| `critical_files_exist` | PASS — no `## Critical Files` section on Quick Track (none of the touched files are pre-existing sensitive touchpoints in the database-client/auth-config sense) |
| `mitigation_concrete` | PASS — no `## Execution Strategy & Stop Conditions` bullet uses "monitor"/"watch"/"be careful"/"check periodically" without a paired testable stop condition |

## References

- Issue #723; parent epic #703; `documentation/plans/plan-retrospective-v0.21.0-remediation.md`
  § R-16 (evidence + AC source)
- Blocking dependency #707 (R-04) — merged; `docs_governance.enabled` row already carries the
  full SSOT sentence this plan builds on
- Codebase precedent: `scripts/checks/gate-content-contract.check.ts`,
  `scripts/verify.gate-content-contract.test.ts`
