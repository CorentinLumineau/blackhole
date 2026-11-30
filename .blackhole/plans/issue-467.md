---
issue: 467
plan_base_commit: 3b229b6
track: standard
task_type: feature
threat_screen_passed: true
ui_gate: null
rulings_checked_at: 4
---

# Plan — Issue #467: ADR-021 D2, implementer carry-step with frontmatter rewrite

## Objective

Implement ADR-021 **D2** (`documentation/decisions/ADR-021-durable-artifact-staging.md`): give
the `implementer` agent a copy-and-commit "carry-step" that reads
`.blackhole/staged/<issue>/manifest.json` (written by `planner`/`investigator` at Phase 2 per
D1, already shipped in PR #475 / commit `3b229b6`) and, at Phase 3 (worktree + PR branch exist),
copies each staged artifact into its `documentation/` target and commits it inside the issue's
own PR — making `artifact-contract.md`'s "the implementer carries the note" sentence literally
true for the first time. The obligation extends the existing 5th delegation field (Stop
condition); it does **not** add a 6th field (PM-074). Working-note frontmatter
(`issue`/`sub_mode`/`confidence`/`computed_at_revision`) must be **rewritten** to the
`doc-governance.md` lifecycle schema (`type`/`status`/`created`/…) during the carry, not copied
verbatim — a verbatim copy would itself violate `V-DOC-GOV-02`.

Out of scope (explicitly, per ADR-021 § Sequencing): D3 (plan/review unconditional promotion,
gated behind D6/#442) and D4 (`V-AUTO-02` WARN→BLOCK reviewer audit, tracked separately as
#468). This plan produces no source for either.

## Touch-Paths

- `src/agents/implementer.md`
- `src/references/phase-implement.md`
- `src/references/artifact-contract.md`
- `src/agents/investigator.md` (stale-pointer fix only — see Task 4)
- `src/agents/planner.md` (stale-pointer fix only — see Task 4)
- `src/references/blackhole-state.md` (stale-pointer fix only — see Task 4)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No other file under `src/` is in scope. `scripts/`, `fixtures/`, and `documentation/` are **not**
Touch-Paths for this issue — the carry-step this plan adds is prose-only agent behavior (ADR-021
Refactoring impact table: "no runtime code changes"), and #482 (the mechanized
`scripts/checks/*` guard on the manifest schema) is a separate, non-blocking issue (see §
Design Decisions, "#482 coupling").

## Critical Files

| File | Why sensitive |
|------|---------------|
| `src/agents/implementer.md` | Sole write-capable worker in the fleet; this issue adds its only filesystem-committing step beyond code — a bug here silently corrupts or drops a durable doc record, or double-writes on re-spawn |
| `src/references/phase-implement.md` | The 5-field delegation contract's Stop condition is dense (ADR-021 post-acceptance amendment A3 already flags this as approaching mercure's V-EXT-02 "4+ conceptual gates" threshold) — a careless edit here risks tripping that threshold or, worse, silently regressing an existing obligation (PR-opened / lint-test-green / branch-pushed / companion-docs / visual-evidence) |
| `.blackhole/staged/<issue>/manifest.json` (read-only input, not a Touch-Path) | Untrusted-shape input from a producer this issue does not control (`planner.md`/`investigator.md`) with no mechanized schema guard yet (#482 open) — the carry-step's defensive validation (Task 2) is the only thing standing between a producer/schema drift and a silent mis-copy or crash |

## Codebase Conventions

| Concern | Convention | Source |
|---|---|---|
| Absolute staging path | Orchestrator passes `.blackhole/staged/<issue>/` as an absolute repo-root path at spawn time — same convention as the plan-file path | `phase-implement.md` § Plan artifact paths; `blackhole-state.md` § Staging (ADR-021 D1) |
| Atomic write | Bash heredoc + atomic `.tmp` + `mv`, never `Write`/`Edit` for campaign-state files | `blackhole-state.md` § Write protocol; `investigator.md` § Tool policy |
| Kill switch phrasing | "`docs_governance.enabled`/`docs_governance.write_governance` absent or `false` ⇒ inert" — verbatim gate phrasing reused everywhere the flag is checked | `doc-governance.md`; `artifact-contract.md`; `blackhole-state.md` § Staging |
| PR-body evidentiary record | A required, falsifiable one-line PR-body entry produced even on the negative case ("none found") — established by the Reuse Check Gate and reused by Scout Check / Bugfix Gate / docs-only Drift-Check Table | `implementer.md` §§ Reuse Check Gate, Scout Check, Bugfix Gate, Execution Mode |
| No 6th delegation field | New worker obligations extend one of the 5 existing fields (usually Stop condition) rather than adding a field; PM-074 records the 5-field shape as structurally baked into every spawn prompt | `mercure-parity-matrix.md` PM-074; ADR-021 D2 |
| Search-before-write / canonical naming / supersede-on-overwrite | Grep the target folder + INDEX.md before creating a new doc; `{concern-slug}.md` naming (ADRs excepted); mark-deprecated-not-delete on substantive replacement | `doc-governance.md` |
| Lifecycle frontmatter schema | `type` (enum) / `status` (enum) required; `created`/`last_updated`/`review_trigger` required; `supersedes`/`related` optional. Extra non-schema keys are not forbidden | `doc-governance.md` § Lifecycle Frontmatter |
| Idempotency on worker re-spawn | Prior gates (Bugfix Gate, docs-only Drift-Check) are written so a re-spawned worker re-derives the same state rather than accumulating duplicate PR-body entries or duplicate edits | `implementer.md` (general pattern across gates) |

## Database/API Schema Changes

None. This issue **consumes** the `.blackhole/staged/<issue>/manifest.json` schema documented at
`blackhole-state.md` § Staging (ADR-021 D1) — `route`, `sub_mode`, `produced_by`, `declared_at`,
`staged_path`, `target_path`, `target_kind` — and does not change it. No `worker-schemas.md`
field is added to the implementer's return JSON (see § Design Decisions, "No new return-schema
field" — deliberate, not an oversight).

## Documentation Impact

`.blackhole/config.json` for this repo has no `docs_governance` block; per `config-template.md`
every sub-flag (`enabled`, `write_governance`, …) then resolves to its documented default of
`true` — the block is effectively fully active for this campaign, not inert. This plan's own
Touch-Paths write no file under `documentation/` directly (it edits `src/` agent prose that
*describes* future `documentation/` writes performed by a later carry-step run). No
search-before-write/canonical-naming obligation applies to this plan's own diff.

## Task Breakdown

1. **Rewrite `artifact-contract.md` § Delivery mechanism.**
   Replace the two bullets describing a mechanism that cannot execute ("the investigator or
   planner writes the artifact at thinking time (the note lands in the same PR branch the route
   is already working)"; "the implementer carries the note into the PR branch when the route
   reaches implement") with the actual D1+D2 flow: thinking-time agents stage to
   `.blackhole/staged/<issue>/` (no PR branch exists yet); the implementer's Carry Staged
   Artifacts step (Task 2) copies, rewrites frontmatter where needed, and commits at Phase 3.
   Point to `implementer.md` § Carry Staged Artifacts for the mechanics rather than restating
   them (`V-DRY`).
   — **AC**: `grep -n "the note lands in the same PR branch" src/references/artifact-contract.md`
   returns zero matches, and `grep -c "Carry Staged Artifacts" src/references/artifact-contract.md`
   is `>= 1`.

2. **Add `## Carry Staged Artifacts (unconditional, ADR-021 D2)` to `implementer.md`.**
   New subsection, referenced from step 6 "Verify & Open PR" (mirrors how the Companion-doc sync
   bullet is referenced there today). Content, in order:
   - **Gate**: `docs_governance.enabled` and `docs_governance.write_governance` both resolve
     `true` (absent config block ⇒ both default `true` per `config-template.md`; an explicit
     `false` on either ⇒ this entire section is inert — skip, do not read the manifest).
   - **Read**: `.blackhole/staged/<issue>/manifest.json` at the absolute repo-root staging path
     the orchestrator passed at spawn time. Absent file ⇒ no-op, nothing was staged for this
     issue.
   - **Defensive shape guard (closes the #482 gap early, runtime-scoped — see § Design
     Decisions)**: `jq empty` for JSON validity, then per-entry: `route`, `sub_mode`,
     `produced_by`, `declared_at`, `staged_path`, `target_path`, `target_kind` all present;
     `target_kind` ∈ `{new_file, append_row}`. A malformed entry is skipped (not fatal to the
     rest): log a `new_findings[]` row (`kind: bug`) citing the manifest path and the offending
     entry's index, and continue with the remaining well-formed entries.
   - **Branch on `target_kind`** (item (a) from the router's dispatch — distinct copy semantics):
     - `new_file`, `produced_by: planner` (design route) → copy `staged_path` → `target_path`
       **verbatim**. `planner.md` §4.8 already renders the ADR in the target doc-governance
       schema via `detect-doc-schema.sh` at staging time — no rewrite needed.
     - `new_file`, `produced_by: investigator` (analyze/investigate routes) → apply the
       **frontmatter rewrite mapping** (item (b), see table below) before writing to
       `target_path`. Apply search-before-write first: if an existing doc at the target
       directory already covers the same concern, update it in place (bump `last_updated`,
       preserve its original `created`) instead of creating a duplicate.
     - `append_row` (any `produced_by`) → read the staged row fragment; check `target_path`
       (e.g. `documentation/decisions/INDEX.md`) for an existing row with the same discriminator
       (ADR number/slug) first — **idempotency guard** against a duplicate row on implementer
       re-spawn. Append only if absent.
   - **Frontmatter rewrite mapping** (investigator `new_file` entries only):

     | Source key | Target key | Rule |
     |---|---|---|
     | `sub_mode` | `type` | `analyze` → `analysis`; `investigate` → `analysis` (`doc-governance.md`'s `type` enum has no dedicated "investigation" value; reusing the closest existing member avoids inventing a new enum value for one route — `V-INT-03`/`V-YAGNI-01`) |
     | *(computed)* | `status` | Always `current` — a freshly promoted evidence doc is never `deprecated`/`archived` at carry time |
     | `manifest entries[].declared_at` (date part) | `created` | Preserves *when the evidence was gathered*, not when it was later committed — historically accurate |
     | *(computed, today's date)* | `last_updated` | Carry-commit date — the most recent edit to the file |
     | *(computed)* | `review_trigger` | `"on file change"` — the doc's staleness trigger is the source code it describes changing |
     | `issue` | `issue` *(retained, non-schema key)* | `doc-governance.md` requires `type`/`status` present; it does not forbid additional keys. Campaign provenance is worth keeping |
     | `confidence` | `confidence` *(retained, non-schema key)* | Provenance: the agent's self-assessed confidence at note-writing time |
     | `computed_at_revision` | `computed_at_revision` *(retained, non-schema key)* | Provenance: which `route.revision` the evidence was computed against |
     | — | `related` | Omitted — the schema's `related` expects doc paths, not issue numbers; `issue` (above) already carries the campaign link |
     | — | `supersedes` | Omitted unless the search-before-write step above found a doc to supersede — then set per `doc-governance.md` § Supersede-on-Overwrite |

   - **Commit**: carried files land in the same PR (same commit as the code change, or a
     dedicated `docs: promote staged artifacts for issue #N` commit within the same PR) — never
     a separate PR, never an orchestrator write.
   - **PR-body record** (mirrors the Reuse Check Gate pattern — falsifiable, produced even on
     the negative case): one line per carried artifact, `Carried Artifact: <target_path>
     (<target_kind>, from <route>)`, or `Carried Artifacts: none (no manifest for this issue)`
     when nothing was staged. **No new `worker-schemas.md` return field** — see § Design
     Decisions.
   - **Do not delete** `.blackhole/staged/<issue>/` after carrying — it remains as campaign
     state so a future reviewer audit (#468) has stable data to diff against, and so a resumed
     session after interruption can re-derive what was already carried via the idempotency
     guards above.
   — **AC**: `grep -n "## Carry Staged Artifacts" src/agents/implementer.md` matches exactly
   once; `grep -c "target_kind" src/agents/implementer.md` is `>= 1`; `grep -c "type: analysis"
   src/agents/implementer.md` is `>= 1`.

3. **Wire the carry-step into the 5-field contract without adding a 6th field.**
   - `implementer.md` step 6 "Verify & Open PR": add one bullet pointing to § Carry Staged
     Artifacts, positioned before the commit/push bullet (carried files must be staged into the
     same commit/PR).
   - `phase-implement.md` field 5 (Stop condition, line ~39): append a clause — "staged
     artifacts for the issue are copied into their `documentation/` targets and committed in the
     PR (`implementer.md` § Carry Staged Artifacts, ADR-021 D2)".
   - `phase-implement.md` field 4 (Tool guidance, line ~38): add a one-line pointer sentence,
     mirroring the existing Visual Evidence Capture / Bugfix Gate pointer pattern in that same
     field.
   — **AC**: `grep -n "Carry Staged Artifacts" src/references/phase-implement.md` returns `>= 1`
   match, and `sed -n '39p' src/references/phase-implement.md | grep -c "staged artifacts"` is
   `1` (the obligation lands on the Stop-condition line specifically, not merely somewhere in
   the file).

4. **Fix the 4 now-stale "not implemented here" pointers.**
   Once this issue ships, the following sentences become factually false and must be updated to
   point at the new `implementer.md` § Carry Staged Artifacts section instead of "#467, not
   implemented here":
   - `investigator.md:58` (`investigate` sub-mode promotion note)
   - `investigator.md:97` (`analyze` sub-mode promotion note — same sentence pattern, second
     occurrence)
   - `planner.md:297` (Design Track §4.8 `ready` branch)
   - `planner.md:344` (Design Track §4.8 `resume_context: design_approved` branch)
   - `blackhole-state.md:132-136` (§ "Not implemented by this section" — update only the D2/#467
     bullet; leave the D4/#468 bullet untouched, that gap is still real)
   — **AC**: `grep -c "not implemented here" src/agents/investigator.md src/agents/planner.md`
   sums to `0` across both files; `grep -n "D2, tracked issue #467" src/references/blackhole-state.md`
   returns zero matches (bullet reworded to reflect the shipped state).

5. **Rebuild.**
   `src/` is the sole edit surface for this issue; regenerate all dist trees.
   — **AC**: `bun run build` exits `0`.

6. **Structural verify.**
   Confirms citation/link/schema integrity across every edited file (this repo's own
   `bun run verify` glob-discovers checks under `scripts/checks/`, including `links.check.ts` and
   `agent-dir-citations.check.ts`, which cover cross-references this plan adds or edits).
   — **AC**: `bun run verify` exits `0`.

## Dependency Blast-Radius

Interface changed: `artifact-contract.md` § Delivery mechanism (the "who writes / who commits"
prose contract) and the 3 "(#467, not implemented here)" pointer sentences it is cited from.
4 consumers found — meets the ≥3 threshold (`V-SCOPE-03`):

| Consumer | Classification | Note |
|---|---|---|
| `src/agents/investigator.md:58` | DEPRECATION | Sentence becomes stale (still functionally correct — evidence notes still stage, not commit — but the "#467, not implemented here" caveat is no longer true); Task 4 fixes it |
| `src/agents/investigator.md:97` | DEPRECATION | Same pattern, second sub-mode's promotion-target paragraph; Task 4 fixes it |
| `src/agents/planner.md:297` | DEPRECATION | Design Track §4.8 `ready` branch's pointer; Task 4 fixes it |
| `src/agents/planner.md:344` | DEPRECATION | Design Track §4.8 `resume_context: design_approved` branch's pointer; Task 4 fixes it |

All four are DEPRECATION (still work, should migrate) rather than BREAKING — none of them
depend on the exact wording of the sentence being rewritten in Task 1, they only cite the
now-obsolete "#467, not implemented here" caveat. `blackhole-state.md` and `hunt/parity.md` also
cite `artifact-contract.md` generically (route table, kill-switch phrasing) but not the specific
Delivery-mechanism sentence being rewritten — TRANSPARENT, no edit needed there beyond the one
`blackhole-state.md` bullet already listed under Task 4.

## Design Decisions

**#482 coupling — does not block this issue, but is not ignored either.** #482 (open, WARN,
Priority 48) asks for a mechanized `scripts/checks/*` guard pinning `planner.md`/`investigator.md`
manifest output to the schema documented in `blackhole-state.md`. That check would run at
`bun run verify` / CI time, against this repo's own source files — it cannot detect drift at
*campaign* time, because it never reads a live `.blackhole/staged/<issue>/manifest.json`. This
issue's carry-step runs precisely at that moment, against a manifest #482's check (once it
exists) will not have inspected. Task 2's **defensive shape guard** is therefore not a
duplicate of #482 (`V-INT-02`) — it is a different lifecycle: a lightweight, per-entry runtime
check inside the implementer's own Bash step, scoped to the one issue's manifest, that degrades
gracefully (skip the bad entry, log a finding, keep going) rather than crashing the carry-step
or silently mis-copying a file. **Plainly: #482 does not need to land before #467.** #467 is
self-defending via Task 2's guard. #482 remains worth doing soon regardless — it closes the
CI-time gap this issue's runtime guard cannot (a producer regression would still pass
`bun run verify` today) — but it is not a blocking dependency for this plan.

**No new `worker-schemas.md` return field for carried artifacts.** ADR-021 D4 (`reviewer.md`
audits the carry "against the staged manifest + the diff") is issue #468's job, not this one's.
Adding a `carried_artifacts[]` return field now would preempt #468's own design of that audit
(it might reasonably choose to diff the manifest against the PR file list directly, needing no
self-report from the implementer at all) — speculative, unrequested-by-AC surface is exactly
what `V-YAGNI-01` flags. The PR-body `Carried Artifact:` text record (Task 2) is sufficient
falsifiable evidence for a human reviewer today, and is a strict superset of the information
#468 could ask for later if it turns out a JSON field is in fact needed.

**Field-mapping citation discrepancy (item (b) — flagging, not papering over).** The issue body
cites both `investigator.md:88-97` **and** `planner.md:368-374` as carrying the
`issue`/`sub_mode`/`confidence`/`computed_at_revision` frontmatter needing rewrite. Verified: only
`investigator.md` § Note schema actually has this 4-field shape (confirmed via
`grep -n "computed_at_revision\|sub_mode:" src/agents/*.md` — zero hits in `planner.md`).
`planner.md`'s own Design Track artifact (the staged ADR) is rendered directly in the target
`doc-governance.md` schema at staging time via `detect-doc-schema.sh` (`planner.md` §4.8) — it
needs no rewrite, only a verbatim copy (Task 2's `produced_by: planner` branch). The
`planner.md:368-374` citation in the issue body is most likely a stale/duplicated line-number
reference from a prior file revision, not a second real rewrite site. This plan implements the
rewrite mapping for `investigator.md`-produced notes only, and documents the discrepancy here
rather than inventing a second mapping table for a site that does not exist in the current
source.

**`docs_governance` resolves active for this campaign.** `.blackhole/config.json` carries no
`docs_governance` block; per `config-template.md` every sub-flag then defaults to `true` — the
staging/carry/kill-switch machinery is **not** inert on this repo's own campaign. This also
resolves ADR-021's recorded ◐ blind spot ("whether a Phase-2 agent has ever actually written
into `documentation/` on a live campaign") for *this* repo going forward: once this issue ships,
a Phase-2 agent staging an artifact here **will** reach `documentation/` via the Phase-3
carry-step, config permitting (which it does, by default).

**`target_kind: append_row` idempotency.** The manifest schema (`blackhole-state.md` § Staging)
has no "already carried" flag on an entry. Without the idempotency guard specified in Task 2, a
re-spawned implementer (e.g. after a crash-recovery per `recovery-protocol.md`) would append a
second duplicate `INDEX.md` row for the same ADR on retry. The guard (check for an existing row
with the same discriminator before appending) closes this without requiring a manifest schema
change — deliberately, since a schema change would itself need #482's not-yet-existing
structural pin to stay honest.

## References

- `documentation/decisions/ADR-021-durable-artifact-staging.md` §§ D1, D2 (Decision), Components,
  Refactoring impact, Consequences/Sequencing — chosen approach: track-scaled promotion via a
  staging area; rejected: "the PR is the record" (Approach A), "full artifact parity" with a 6th
  delegation field (Approach B, partially adopted for the *promotion rule* only, not the
  *delivery mechanism*), and "early worktree" (Mechanism 2)
- `src/references/blackhole-state.md` § Staging (ADR-021 D1) — manifest schema this issue
  consumes, unchanged
- `src/references/artifact-contract.md` — Route → artifact table (unchanged) and § Delivery
  mechanism (rewritten by Task 1)
- `src/references/doc-governance.md` — Lifecycle Frontmatter schema (target of the rewrite
  mapping), Search-Before-Write, Supersede-on-Overwrite
- `src/references/phase-implement.md` § Worker prompt must include (5-Field Delegation Contract)
  — Stop condition extended by Task 3, not replaced
- `src/agents/implementer.md` — carry-step added by Task 2; existing patterns reused: Reuse
  Check Gate (PR-body evidentiary record), Scout Check (unconditional, diff-bounded), Bugfix
  Gate / Execution Mode (Decision Record / Drift-Check Table "no bypass" shape)
- `src/agents/investigator.md` §§ Note schema, `analyze`/`investigate` sub-modes — source
  frontmatter shape being rewritten
- `src/agents/planner.md` §4.8 (Design Track Gate) — the `produced_by: planner` verbatim-copy
  branch's source: artifact already rendered in target schema at staging time
- `documentation/audits/mercure-parity-matrix.md` PM-074 — 5-field contract structurally baked
  into every spawn prompt; basis for "no 6th field"
- Issue #443 (epic, D1/D2/D4), #465 (D1, merged as PR #475 / `3b229b6`), #468 (D4, separate,
  not implemented by this plan), #482 (mechanized manifest-schema guard, not a blocking
  dependency — see § Design Decisions)
- `documentation/reference/product-principles.md` — R-001, R-002, R-003 (all `active`) read;
  none conflict with this plan (`rulings_revision: 4`)
