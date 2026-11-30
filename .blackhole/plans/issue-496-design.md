---
issue: 496
plan_base_commit: db21a34
track: design
task_type: refactor
ui_gate: null
rulings_checked_at: 4
---

# Design: Issue #496 — V-code namespace leg B (severity judgments + a home and enforcement site for structural staleness)

## 1. Requirements Framing

**Routing context (R-00022)**: `needs_design: TRUE` at confidence **58**, below the 70
threshold. Per ruling R-003 (`documentation/reference/product-principles.md`, `rulings_revision:
4`), this must be stated plainly rather than left implicit: **58 is a cautious-default flip by
the threshold rule, not a computed judgment that design work is warranted.** The owner approving
this gate would be overriding a heuristic, not a prior conclusion. `needs_analysis: TRUE` at 60
is the same kind of flip (also cautious-default, also below 70) — no separate analysis note
exists for #496, so codebase reading is done inline in this document. `route.task_type: refactor`,
`plan_mode: full` at 78 (a genuine computed value, not a flip). `security_review_required: false`
at confidence 92 (genuine, not a flip — this change touches no auth/authz/user-data surface).

**Having now done the reading**, the gate turns out to be substantively earned, not wasted —
but asymmetrically so. Part 1 (below) looks like a two-line severity edit and turns out to hinge
on a real, non-obvious asymmetry between the two codes' actual enforcement state. Part 2 looks
like "add a table row" and turns out to require resolving a Scope-1-vs-Scope-2 architectural
question that ADR-021 D6 raised but left open. Neither part is a rubber-stamp. That is what this
document is for — a Quick-track plan would have had to guess at both.

**The two parts, restated**:

- **Part 1**: `V-ADA-01` (`ARCHITECTURE.md` absent) and `V-DOC-GOV-01` (new doc created without
  search-before-write) are both **WARN** in blackhole's table (`src/references/blackhole-vcodes.md`
  lines 45, 50) against **HIGH** in mercure's (`v-codes-ada.md`, `v-codes-doc-gov.md`, both
  confirmed via this session's system context). Silence is the defect the issue names — a reader
  cannot tell "considered divergence" from "oversight." Each must be resolved, in-table, with a
  stated unattended-campaign consequence.
- **Part 2**: mercure's `V-DOC-04` (doc-tree structural staleness — dangling INDEX rows, unresolved
  `supersedes:` chains, a reorganized folder whose index didn't follow) has no blackhole code at
  all. Leg A (`#495`, merged this turn as PR #504) freed the numeric ID by renaming blackhole's
  old `V-DOC-02/04` → `V-DOCSYNC-01` and `V-DOC-05` → `V-DOCFACT-01` (confirmed: current
  `blackhole-vcodes.md` rows 42–43 already carry the new names). This leg must give `V-DOC-04` a
  meaning **and** wire it to an actual enforcement site — declaring a code without one is the
  exact defect `#438` exists to fix, one table row after `#438` fixed five others.

**Ruling check** (`rulings_revision: 4`): **R-001** (documentation floor — mercure's
`documentation/` integration is a floor, not a target) directly bears on Part 2: it is the reason
a bare declaration would not satisfy this issue even if the AC didn't already say so — R-001
requires blackhole's doc-tree governance to be *at least* as real as mercure's, and mercure's
`V-DOC-04` is real because `x-docs`/`x-review` actually look at it. **R-002** (`merge_mode`, no
default) is not implicated — nothing here touches merge-mode selection. **R-003** (executive
summary at decision gates) is the standard this document and its Gate section (§8) are written
to meet. No conflict found.

**Severity-vocabulary note, stated once here because it recurs through §2**: blackhole's table
is **two-tier** (`BLOCK` / `WARN`); mercure's is **four-tier** (`CRITICAL` / `HIGH` / `MEDIUM` /
`LOW`). mercure's `HIGH` ("must fix OR escalate to user with justification") and blackhole's
`BLOCK` ("must fix before merge, or escalate to user with justification") are the same
obligation in different vocabularies — confirmed word-for-word against
`mercure-enforcement-contract.md`'s severity table in this session's own system context. So "match
mercure" for both `V-ADA-01` and `V-DOC-GOV-01` concretely means **WARN → BLOCK**, not a WARN → HIGH
that doesn't exist in this table.

## 2. Options + Trade-off Matrix

### Decision A — `V-ADA-01` severity

| # | Option | Unattended-campaign effect today | Consistency w/ mercure | Cost |
|---|---|---|---|---|
| 1 | **Raise WARN → BLOCK** | Immediate and real — see below | Matches | Low: one table-row edit, cheap remedy already stated in-row ("create from template") |
| 2 | Keep WARN, document divergence | No change from today | Diverges (must be justified per issue) | None, but leaves the risk the issue names unresolved |

`V-ADA-01` already has a genuine, currently-firing **audit site**: `reviewer.md` §10
("Companion-File Audit", `V-ADA-01/02/03/05/06/07`, confirmed at `src/agents/reviewer.md:129`)
runs on every diff and produces a real finding when `ARCHITECTURE.md` is absent. Raising the
severity therefore changes real, live behavior on the very next PR: today the campaign proceeds
on a WARN ("flag to user, document if deferring"); at BLOCK it must fix or explicitly escalate
before merge. This is not a paper change.

### Decision B — `V-DOC-GOV-01` severity

| # | Option | Unattended-campaign effect today | Consistency w/ mercure | Cost |
|---|---|---|---|---|
| 1 | Raise WARN → BLOCK (global default) | **None** — no audit site exists to act on any severity value (see below) | Matches | Low edit, but risks re-creating `#438`'s exact defect one row later |
| 2 | **Keep WARN (global default); document the divergence reason in-table; cite the existing `docs_governance.severity_overrides` escape hatch** | None by default; any campaign that wants stricter behavior can already opt in per-repo today, no new plumbing | Documented divergence, not silence | None |
| 3 | Raise WARN → BLOCK **and** add a `reviewer.md` audit function in this same issue | Real, immediate | Matches, with real teeth | High — a new audit function is exactly the kind of scope the issue's own AC list does not ask for (AC 1–3 ask only for a severity *judgment*; only Part 2's `V-DOC-04` AC asks for new enforcement) |

`V-DOC-GOV-01` is a genuinely different case from `V-ADA-01`, and the difference is the crux of
this decision. Grep confirms `reviewer.md` contains **zero** occurrences of `V-DOC-GOV` in any
form — there is no audit function, diff-scoped or otherwise, that ever emits a `V-DOC-GOV-01`
finding. What exists instead is a **generation-time procedural gate**: `implementer.md`
(`src/agents/implementer.md:219-220`, gated by `docs_governance.write_governance`) instructs the
writing agent to search-before-write, and `planner.md:118-119` does the analogous check for its
own Design-Track ADR writes. This is the identical shape to `V-SEC-11` — a BLOCK-severity control
enforced only by "the agent that writes must remember to check," with no downstream audit that
catches a violation if the writing agent gets it wrong. The prompt's own framing note is directly
on point: this repo has already accepted that pattern once, at BLOCK severity, with an owner
sign-off (`V-SEC-11`). But accepting the pattern once, with eyes open, is different from
*defaulting* into it a second time by raising a severity that nothing downstream consumes.
Option 2 is not "do nothing" — `docs_governance.severity_overrides` (`config-template.md:52,87`)
is a real, already-shipped mechanism that lets any specific campaign escalate a WARN-default
docs-governance V-code to BLOCK per repo, without touching the global default. Citing it in-table
resolves the AC ("raised, or justified") honestly: the global default stays proportionate to what
is actually enforced, and any campaign that judges its own unattended exposure to warrant BLOCK
has a supported path to get there today, no new issue required.

### Decision C — `V-DOC-04` (structural staleness): home, meaning, enforcement site

The issue explicitly asks: *is `scripts/checks/doc-health.check.ts` the natural host, or does
this warrant its own check?* The answer requires separating two things ADR-021 D6 already told
apart but that are easy to conflate: **which repo's tree** is being checked.

| # | Option | Scope reachable | Fits "tree-wide, not diff-scoped" (issue AC) | Cost |
|---|---|---|---|---|
| 1 | Extend `doc-health.check.ts` (Scope 1) | Only blackhole's own `documentation/` tree | No — cannot reach the consumer repo being campaigned at all | Low effort, wrong target |
| 2 | **New `docs` kaizen hunt kind (Scope 2)** | The consumer repo's tree, wherever the campaign is running | Yes — kaizen hunt waves are explicitly tree-wide and periodic by design | Medium: one new reference file + two array entries, precedented 8× already |
| 3 | Fold into an existing hunt kind (e.g. `best-practices`) | Same reach as #2 | Yes, mechanically | Low file-count, but poor fit (see below) |

**Why not `doc-health.check.ts` (Option 1)**: this is not a close call. `doc-health.check.ts`'s
`DOCS_DIR` is hardcoded to `path.join(root, 'documentation')` where `root` resolves from
`import.meta.dirname` (`scripts/checks/check-utils.ts`) — it is structurally pinned to
*blackhole's own checkout*, glob-discovered by blackhole's own `scripts/verify.ts`, which "runs
once, here" (ADR-021 D6's own words, `documentation/decisions/ADR-021-durable-artifact-staging.md:168`).
It cannot see a consumer repo's tree during a campaign, full stop — no flag or parameterization
changes that. It already implements `V-DOCHEALTH-01` (dangling INDEX rows — `doc-health.check.ts:86-99`),
which is the **same detection shape** `V-DOC-04` needs for its "moved/split file" leg, but applied
to the wrong repository. Reusing its *logic pattern* is right (see Component Decomposition, §4);
reusing its *file* is not.

**Why a new `docs` kind over folding into `best-practices` (Option 2 vs 3)**: ADR-021 D6 already
decided the *shape* of Scope 2 enforcement — "tree-wide, periodic → the docs kaizen hunt kind (or
an extension of an existing kind) evaluates the consumer tree... mercure reaches the same
conclusion, assigning V-DOC-04 to agent judgment for exactly this reason" — but left the
new-kind-vs-extend-existing choice open. `best-practices.md`'s eight heuristics (SRP, OCP, ISP,
DIP, DRY, KISS, YAGNI, singleton-abuse) are uniformly *per-file code-smell* triggers scanned
against "each touched-or-scanned file" — a diff-shaped scan applied broadly, not a genuinely
tree-wide structural-integrity check over a filesystem index. Folding doc-tree staleness in blurs
that kind's own single responsibility (what is `best-practices`, semantically, if it also parses
`INDEX.md` rows and `supersedes:` frontmatter chains?) and its scan shape doesn't match (per-file
smell trigger vs. cross-file graph resolution). A new `docs` kind costs one new reference file
plus two array entries (`facts.ts` `HUNT_KINDS`, `config-template.md`'s default `kaizen.kinds`) —
an already-precedented pattern, repeated 8 times in this codebase (`quickwins`, `best-practices`,
`coverage`, `refactor`, `bug`, `retrospective`, `parity`, `ux-coherence`; `refactor.md` alone
shows the pattern generalizes past "code quality" into structural concerns already).

**Chosen**: new `docs` kaizen hunt kind. Severity for the new `V-DOC-04` row: **BLOCK**, matching
mercure's HIGH under the two-tier mapping (§1) — unlike Decision B this is a brand-new code being
built *with* its enforcement site in the same issue, so there is no historical severity-without-
teeth debt to inherit; setting it BLOCK from day one is proportionate and avoids repeating
Decision B's problem a third time.

**Scope of the new kind, held deliberately narrow (V-KISS-01/V-YAGNI-01)**: two detection legs
only — (a) an `INDEX.md` (or per-folder index, once tiered) row whose `path` resolves to no
existing file (the "moved/split" case — same shape as `V-DOCHEALTH-01`, re-expressed as hunter-
agent scan guidance rather than TypeScript, because hunt kinds are LLM-agent-driven scans against
an arbitrary target repo, not script executions against blackhole's own checkout — reusing the
*rule*, not reimplementing a cross-repo-incapable script, is the correct reading of `V-INT-02`
here); (b) a doc's `supersedes:` frontmatter value that does not resolve to an existing file, or
resolves to a file not marked `status: deprecated`. The third mercure leg — "a folder reorganized
without its index following" — is explicitly **out of scope for now**, mirroring mercure's own
carve-out ("applies only once the tree has tiered per `mode-restructure.md` P4"): a consumer repo
below the tiering threshold has nothing for that leg to check yet, and building it speculatively
would be exactly the premature-generality `V-YAGNI-01` blocks.

**Explicitly deferred, not silently dropped**: ADR-021 D6 also names a **diff-scoped** complement
— "reviewer.md gains a doc-governance audit... supersession-chain coherence, INDEX row for
anything the diff added." Building that audit function is not required by this issue's AC (which
asks only that `V-DOC-04` exist, have a row, and be enforced tree-wide) and is deliberately left
for a future issue — named here so it isn't lost the way the original downgrades were.

## 3. Adversarial Evaluation

> **Process note (transparency, not a shortcut)**: `planner.md` § Design Track subsection 3 calls
> for 2 additional blind-critic `planner` invocations scored via `scripts/design-aggregate.ts`.
> The `Agent` tool is not present in this session's toolset (confirmed via `ToolSearch`), so that
> multiplicity step could not run — the same limitation the `#485` design note recorded. What
> follows is single-pass self-adversarial critique: per-option failure mode and misfire cost, not
> an aggregated multi-scorer verdict. This is consistent with, and does not substitute for, §8's
> unconditional `blocked` gate (no `autonomy` block exists in `.blackhole/config.json` regardless).

| Decision / Option | Failure mode | Cost when it misfires |
|---|---|---|
| A.1 Raise `V-ADA-01` to BLOCK | A fresh campaign with no pre-existing `ARCHITECTURE.md` now blocks its very first architecture-touching PR | Bounded and cheap — the row's own stated remedy is "create from template"; this is a one-time tax, not a recurring one |
| A.2 Keep WARN | Autonomous architectural work can proceed indefinitely on an unattended campaign with zero baseline to diff against — exactly the risk the issue names | Compounding: every subsequent architectural decision made with no baseline is one more decision an owner would have to unwind later, and the WARN never forces the conversation |
| B.1 Raise `V-DOC-GOV-01` to BLOCK with no audit site | A BLOCK-severity row with nothing behind it — a reviewer/owner scanning `blackhole-vcodes.md` for "what's actually enforced" is misled into believing detection exists | This is the `#438` failure mode reproduced inside the very issue meant to avoid repeating it — worse than silence, because it looks resolved |
| B.2 Keep WARN + override escape hatch (chosen) | A campaign that genuinely needs stricter doc-duplication protection but never sets `docs_governance.severity_overrides` gets only the generation-time gate, no audit backstop | Same residual risk as today — but disclosed, not silent, and a supported one-line config change closes it per-campaign without waiting on this issue |
| C.2 New `docs` kaizen kind (chosen) | `kaizen.enabled` defaults `false` — the new kind is inert on any campaign that hasn't opted into hunting at all (per `config-template.md:54`, matching the existing opt-in posture for `best-practices`/`coverage`/etc.) | Consistent with every other kaizen-only-enforced code today (none of the 8 existing kinds' findings fire on a non-hunting campaign either) — not a new gap this issue introduces, but worth naming so it isn't mistaken for `V-DOC-04` being "always on" |
| C.1 Extend `doc-health.check.ts` | Silently checks the wrong repository — the check would pass green on every campaign forever, having verified blackhole's own tree instead of the consumer repo's | Total: a false all-clear that structurally cannot ever catch the concern the issue names, discovered only by someone reading the code, same as ADR-021 D6's own post-acceptance amendment history |

**Cross-cutting point**: Decision C's chosen enforcement (kaizen hunt) only fires when a campaign
has `kaizen.enabled: true` **and** `"docs"` present in `kaizen.kinds`. `.blackhole/config.json`
in *this* repo currently has no `kaizen` block at all (confirmed by reading the file), so `V-DOC-04`
would not fire on blackhole's own campaign of itself until that block is added — the same
bootstrap gap every other kaizen kind already has here. Not a defect introduced by this design;
named so the Gate section doesn't imply the new code is live the moment it merges.

## 4. Component Decomposition

```mermaid
flowchart LR
    A[hunter agent<br/>kind: docs] -->|scans consumer repo<br/>documentation/ tree| B[INDEX.md rows +<br/>supersedes: chains]
    B -->|CONFIRMED findings only| C[hunt/filing.md<br/>shared template]
    C -->|Priority = Gain*(11-Effort)<br/>>= min_priority| D[forge issue<br/>V-DOC-04]
    D -.->|V-HUNT-01 gate:<br/>no unverified filing| C
```

Decision C introduces one new boundary: a `docs` hunt-kind reference file consumed by the
existing `hunter` agent, wired through the existing `kaizen.kinds` config array and the existing
`filing.md` issue template — no new agent, no new filing path (`AGENTS.md`'s fleet stays at 8,
same discipline `ADR-021` D6 already held for its own scope). Decisions A and B are pure
severity-value edits to an existing table row; they introduce no new component and no new
boundary — `N/A — single-concern` for both.

## 5. Design Principles Validation

| Axis | Decision A | Decision B | Decision C | Justification |
|---|---|---|---|---|
| SRP | ✓ | ✓ | ✓ | A's/B's edits touch one row each; C's new kind has one clear scan responsibility (doc-tree structural resolution), distinct from `best-practices`' per-file code-smell scan |
| KISS | ✓ | ✓ | ✓ | No new machinery for A/B. C reuses the 8×-precedented hunt-kind pattern verbatim rather than inventing a 9th shape |
| YAGNI | ✓ | ✓ | ✓ | C's third mercure leg (folder-reorg tracking) is explicitly deferred until the tree tiers — building it now would have no consumer repo to exercise it against |
| DRY / V-INT-02 | ✓ | ✓ | ~ | C restates `V-DOCHEALTH-01`'s dangling-row *rule* as hunter-agent guidance rather than importing the TypeScript function, because the function is structurally Scope-1-only; this is the closest DRY gets given the cross-repo boundary, not a full code-level reuse — flagged, not hidden |
| Consistency with existing pattern | ✓ | ✓ (reuses `severity_overrides`, an existing mechanism, rather than inventing a new escalation path) | ✓ | All three decisions choose the option that reuses something the codebase already has over inventing something new |

## 6. Refactoring Impact Analysis

Grep-verified consumers of `src/references/blackhole-vcodes.md` (the single source of truth;
every other copy is a generated dist tree per `scripts/lib/build/targets.ts`):

| Consumer | Classification | Note |
|---|---|---|
| `.cursor/`, `.claude/`, `skills/`, `codex-skills/`, `plugins/**` copies of `blackhole-vcodes.md` | TRANSPARENT | Regenerated by `bun run build` — never hand-edited, confirmed by the identical pattern already used in `#495`'s merged Touch-Paths |
| `scripts/lib/build/facts.ts:31` `VCODE_TABLE_ROW_COUNT` | **BREAKING** | Currently `65`; a new `V-DOC-04` row makes it `66` — a `V-GROUND-01` ground-truth pin, must move in lockstep with the table edit or `bun run verify` fails by design |
| `scripts/lib/build/facts.ts:58` `HUNT_KINDS` | **BREAKING** | Currently 8 entries; Decision C adds `"docs"` — a `V-VOCAB-01` pin, same lockstep discipline |
| `src/references/config-template.md:22,55` default `kaizen.kinds` array | **BREAKING** | Must gain `"docs"` in both the JSON example and the prose default, matching `HUNT_KINDS` (the two are independently-scanned declarations per `V-VOCAB-01`'s "two separately fallible derivations" discipline) |
| `src/agents/reviewer.md` | TRANSPARENT (A, B) / TRANSPARENT (C, this issue) | §10 already audits `V-ADA-01` regardless of its severity value — no reviewer.md code change needed for A. B keeps the status quo (no audit exists either way). C's diff-scoped complement is explicitly deferred (§2), so no reviewer.md change lands in this issue |
| `scripts/kaizen-parity-kind.test.ts`, `scripts/kaizen-ux-coherence-kind.test.ts` (pattern) | DEPRECATION-shaped precedent | Confirms the expected shape of a new `scripts/kaizen-docs-kind.test.ts` structural test for the new reference file — not itself modified, but its sibling pattern is the template an implementer should follow |
| `scripts/checks/doc-health.check.ts` | TRANSPARENT | Confirmed out of scope for Decision C (§2) — this file is not touched by this design |
| `scripts/lib/build/facts.ts:117` `EXPECTED_CHECK_COUNT` | TRANSPARENT | No new `scripts/checks/*.check.ts` file is added under this design (Decision C deliberately does not extend Scope-1 tooling) — this counter is unaffected, called out explicitly because the issue's own AC text ("any new check count derived live") could otherwise be misread as requiring a `scripts/checks/` change |

3+ affected consumers cross this codebase's own Dependency Blast-Radius threshold; see § Blast
Radius below for the consolidated list an implementer would work from.

## 7. Assumption Audit

| # | Assumption | What breaks if it's wrong |
|---|---|---|
| 1 | `docs_governance.severity_overrides` is scoped broadly enough to cover `V-DOC-GOV-01` (not just `V-DOCSYNC-01`) | `config-template.md:52` reads "a WARN-default **docs-governance V-code**" (plural family, not one named code) and the same line's exclusion clause ("must never de-escalate the pre-existing `V-DOCSYNC-01`") only makes sense if `V-DOCSYNC-01` — and by the same family logic, `V-DOC-GOV-01` — is already inside the map's scope. If a future implementer reads it more narrowly, Decision B's escape hatch doesn't actually exist yet and would need its own small fix before the "keep WARN, cite the override" resolution is fully true today |
| 2 | Kaizen hunt kinds are agent-driven scans, not script executions, and therefore can reach an arbitrary consumer repo the way `scripts/checks/*.ts` structurally cannot | Confirmed by every existing kind file (`best-practices.md`, `coverage.md`, etc.) being pure LLM-agent scan-heuristic prose with no script invocation — if this were wrong, Decision C's entire premise (why Option 1 fails and Option 2 succeeds) collapses |
| 3 | `reviewer.md` genuinely has zero `V-DOC-GOV` audit today (not merely under a different heading this grep missed) | Re-confirmed by a second, broader grep (`V-DOC` across the whole file) that surfaced only `V-DOCSYNC-01`/`V-DOCFACT-01` hits — if a hidden audit exists under an unindexed heading, Decision B's central asymmetry with `V-ADA-01` weakens and Option 1 (raise, matching real enforcement) becomes the stronger case |
| 4 | The consumer repo being campaigned against will actually have a `documentation/INDEX.md` for the new `docs` kind to check against | True for blackhole's own repo (31 rows, confirmed) but not guaranteed for every consumer repo blackhole campaigns against; a target repo with no INDEX.md yet needs the `docs` kind to degrade to a no-op (same absent-file SKIP convention `doc-health.check.ts` already uses), not to fail or invent one |

## 8. Gate

`.blackhole/config.json` has no `autonomy` block (confirmed by reading the file in full this
turn — `merge_mode`, `entry_mode`, `docs_governance`, `auto_sync` etc. are present;
`autonomy.design_autonomy` is absent). Per `planner.md` § Design Track subsection 8, an absent
autonomy block means the unconditional `status: "blocked"` path applies regardless of this
document's substance — `scripts/design-aggregate.ts` was not invoked, no verdict artifact exists,
none is required. This design returns to a human approval gate.

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: two existing V-codes (`V-ADA-01`, `V-DOC-GOV-01`) currently sit one tier
below mercure's severity for the same rule, undocumented as intentional; and mercure's doc-tree
structural-staleness rule (`V-DOC-04`) has no blackhole equivalent at all, though the ID is now
free (leg A merged this turn) and the machinery to check against (`documentation/INDEX.md`, 31
rows) now exists (`#462`/PR #494, `#463`/PR #502).

**Why this gate fired**: `needs_design` resolved `TRUE` at confidence 58 — below the 70
threshold, a cautious-default flip, not a computed judgment. Having done the reading, the flip
turned out to be earned: Part 1 required discovering that `V-ADA-01` and `V-DOC-GOV-01` are not
symmetric cases (one has a live audit, one doesn't), and Part 2 required resolving a Scope-1-vs-
Scope-2 architecture question ADR-021 D6 raised but left open.

**Evidence**: `src/agents/reviewer.md:129` (`V-ADA-01`'s live audit); zero `V-DOC-GOV` hits
anywhere in `reviewer.md` (`V-DOC-GOV-01`'s audit gap); `scripts/checks/doc-health.check.ts:15`
(`DOCS_DIR` hardcoded to blackhole's own tree, confirmed Scope-1-only); ADR-021 D6
(`documentation/decisions/ADR-021-durable-artifact-staging.md:152-183`, already assigns Scope 2 to
the docs kaizen kind or reviewer judgment); `config-template.md:52` (`docs_governance.severity_overrides`
already exists as an escalation path).

**Per-option consequence, including the strongest case for what is not recommended**:

- **`V-ADA-01`** — recommend **raise to BLOCK**. Strongest case for keeping WARN: a brand-new
  campaign on a repo with no `ARCHITECTURE.md` yet would immediately block its first
  architecture-touching PR, which could read as friction on day one. Chosen anyway because the
  remedy is one-time and cheap (create from template) and mercure treats this universally as
  HIGH with no carve-out for young repos.
- **`V-DOC-GOV-01`** — recommend **keep WARN globally, document the divergence in-table, and cite
  `docs_governance.severity_overrides` as the existing per-campaign escalation path**. Strongest
  case for raising anyway: it would achieve textual parity with mercure immediately, and this
  repo has already accepted a comparable "declared BLOCK, procedural-only enforcement" shape once
  this turn (`V-SEC-11`, under explicit owner accepted-risk). Chosen not to, because `V-SEC-11`'s
  acceptance was an explicit, single, named exception — normalizing it as this issue's *default*
  answer for a second code would quietly turn an accepted exception into a pattern, and would
  reproduce `#438`'s "declared without enforcement" defect inside the very issue meant to close
  that class of gap.
- **`V-DOC-04`** — recommend **new `docs` kaizen hunt kind** (Scope 2, tree-wide, periodic,
  severity BLOCK, scope limited to dangling-INDEX-row and unresolved-`supersedes:`-chain
  detection; folder-reorg tracking explicitly deferred). Strongest case for extending
  `doc-health.check.ts` instead: it is the smaller, already-built, already-tested file, and
  "extend what exists" is usually the right default. Not chosen because it cannot structurally
  reach a consumer repo's tree at all (`import.meta.dirname`-pinned root) — this isn't a
  proportionality trade-off, it's a hard capability boundary; choosing it would ship a check that
  passes every campaign green forever while verifying the wrong repository.

## Blast Radius (every surface that must move together, if approved as-is)

- `src/references/blackhole-vcodes.md` — `V-ADA-01` WARN→BLOCK; `V-DOC-GOV-01` divergence note
  added (keep WARN, cite `severity_overrides`); new `V-DOC-04` row (BLOCK, structural staleness,
  enforcement site = `docs` kaizen kind), plus all generated dist trees per
  `scripts/lib/build/targets.ts`
- `scripts/lib/build/facts.ts` — `VCODE_TABLE_ROW_COUNT` 65→66; `HUNT_KINDS` gains `"docs"`
- `src/references/config-template.md` — default `kaizen.kinds` gains `"docs"` (both the JSON
  example at line 22-ish and the prose default at line 55)
- `src/references/hunt/docs.md` — new hunt-kind reference file (scan heuristics: dangling INDEX
  rows, unresolved `supersedes:` chains; absent-INDEX no-op fallback; files through the existing
  `hunt/filing.md` template, no new issue-body shape)
- `scripts/kaizen-docs-kind.test.ts` — new structural test, following the `kaizen-parity-kind.test.ts`
  / `kaizen-ux-coherence-kind.test.ts` precedent (not built by this design — an implementation
  task)
- Not touched by this design, named to prevent scope drift at implementation time:
  `scripts/checks/doc-health.check.ts` (confirmed Scope-1-only, out of scope), `src/agents/reviewer.md`
  (no diff-scoped `V-DOC-GOV`/`V-DOC-04` audit added — deferred, named in §2)
