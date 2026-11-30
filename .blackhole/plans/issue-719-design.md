---
issue: 719
plan_base_commit: f28dcee5
track: design
task_type: refactor
ui_gate: null
rulings_checked_at: 5
design_verdict: blocked
design_verdict_reasons: [dominance]
adr_number: ADR-034
---

# Design: Issue #719 — audit-module seam (generic `{{INCLUDE:<dir>/*}}` build primitive)

> **Verdict up front.** `scripts/design-aggregate.ts` returned **`status: blocked`**, reason
> `dominance`. All three blind scorers independently ranked **`status-quo-loc-gate`** first —
> not the seam the remediation plan proposed — but no option cleared the 30% dominance margin
> (primary 7.7%, critic A 27.1%, critic B 17.3%). This design therefore goes to the owner
> rather than proceeding autonomously. § 8 carries the executive summary and the decision.
>
> Aggregate input: `.blackhole/tmp/issue-719-design-aggregate-input.json`
> Aggregate output: `.blackhole/tmp/issue-719-design-aggregate-output.json`

> **Renumbering note (promotion time, 2026-09-04).** This note originally reserved `ADR-029` as
> the next free append-only identifier when drafted at `plan_base_commit: f28dcee5`. By the time
> the owner-approved design was promoted, `ADR-029` through `ADR-033` had all landed from other
> issues in the interim (most recently `ADR-029-bash-write-target-worktree-containment.md`,
> issue #804). This file and the staged `.blackhole/staged/719/` artifacts were renumbered to the
> next actually-free identifier, `ADR-034`, at promotion — verified against a live listing of
> `documentation/decisions/ADR-*.md` at the promoting planner's `plan_base_commit`
> (`6945d0aa`), not trusted from any prior note. No other content changed.

## 0. Two corrections to the issue text, resolved in-bounds

**The ADR number is `ADR-034`, not `ADR-028`.** `documentation/decisions/ADR-028-cursor-pattern-c-lite.md`
already exists (child #694 of #691, accepted, indexed). Issue #719's own acceptance criterion
requires *append-only numbering*; honouring it forces the next free identifier. Every reference
below reads `ADR-034`. The issue title and the remediation plan's § R-13a heading were written
before #694 landed and are stale on this point only.

**"All 9 trees" is two different numbers.** Measured at `f28dcee5`:

| Artifact class | Output trees | Enumerated |
|---|---:|---|
| `src/references/**` (module dirs would land here) | 9 | `.agents/build/skills/blackhole/references`, `.claude/…`, `.cursor/…`, `codex-skills/blackhole/references`, `plugins/blackhole-agent-plugins/…`, `plugins/blackhole-claude/…`, `plugins/blackhole/…`, root `references/`, `skills/blackhole/references` |
| `src/agents/*.md` (the compiled agent file) | 6 | `.agents/build/agents/`, `.claude/agents/`, `.cursor/agents/`, root `agents/`, `codex-agents/` (as `.yaml`), `plugins/blackhole-claude/agents/` |

So the acceptance criterion reads precisely as: a fixture agent with two modules compiles to
**one file on each of the 6 agent trees**, and its module directory is **absent from each of the
9 reference trees**. `src/references/hunt/`'s 14 files exist as 140 tracked paths (14 × (9 + src)),
which is where the "9" comes from.

## 1. Requirements Framing

Issue #719 is item **R-13a** of `documentation/plans/plan-retrospective-v0.21.0-remediation.md`,
Wave 2. It is a pure design-track item: it must record a decision and land a build primitive with
tests, and it must **not** migrate any production agent (R-13b owns the reviewer migration, R-14
the implementer gates, both blocked on this).

Routing context: the orchestrator spawned this planner with an explicit `track: design`
directive, `route.needs_design: true` at confidence **98**. That is a genuine computed value well
above the 70 threshold, not a cautious-default threshold flip — the R-003 confidence-gate
addendum's "you are overriding a heuristic" disclosure does **not** apply here. The gate that did
fire is the `design-aggregate.ts` dominance gate (§ 8), which is a different mechanism and is
disclosed on its own terms.

**The pressure being addressed.** `src/agents/reviewer.md` is 778 LOC. Its single
`## Audit Checklist` section spans lines 17–713 (**697 lines**) and carries **29** numbered
`### N.` audit subsections, one added per governance ADR. Its declared budget is
`CONTENT_GATE_BUDGETS['src/agents/reviewer.md'] = { maxSectionLoc: 804, maxFileLoc: 902 }`
(`scripts/lib/build/facts.ts`). 697 / 804 = **86.7%**, above the `CONTENT_GATE_WARN_RATIO` of
0.85. Ground rule 4 of the remediation plan forbids raising a budget to make a PR pass, so the
next governance ADR that adds a 30th audit has roughly 107 lines of headroom before it must
extract something in the same PR.

**The constraint set that is binding, not negotiable.** ADR-007's rejected-alternatives table:
no generation-in-place of hand-authored files; no single-source derivation for both sides of a
drift check; no central check-registry file; no build cache; and — most directly on point —
`orchestrator.md` was **not** split into modal files because its sections are consulted every
turn and splitting would cost 3–4 context fetches per turn, with ADR-007 stating explicitly that
the `hunt/` precedent's winning condition is **exclusive per-spawn consumption**.

**The consumption fact that decides how `hunt/` generalizes.** A single `reviewer` spawn runs the
whole audit checklist against one diff. It consults all 29 audits in one pass. That is the
`orchestrator.md` shape, not the `hunter.md` shape — `hunter.md` reads exactly one
`hunt/<kind>.md` per spawn. This single fact is what makes `runtime-modules` (below) fail and
what makes `status-quo-loc-gate` defensible on ADR-007's own terms.

## 2. Options + Trade-off Matrix

Decision type: **`architecture-choice`** (`design-rubric.md`) — a new or replaced structural
boundary in the compile mechanism. Fixed columns and weights, not chosen ad hoc:
Risk 30, Maintainability 25, Complexity 20, Reversibility 15, Consistency-with-existing-pattern 10.

### `include-marker` — generic `{{INCLUDE:<dir>/*}}` expanded in `processFile`

A new marker, expanded as the **first** transformation in `processFile` (before
`applyPlatformConditionals`, so a module's own `{{#cursor}}…{{/cursor}}` blocks still resolve,
and before the codex branch, so `buildCodexAgentYaml` receives already-expanded content and every
one of the 5 platform targets shares exactly one expansion site). It inlines every `.md` file in
the named directory in lexical order. The compiled artifact stays exactly one file per agent on
all 6 agent trees. Module directories are declared in a new `BUILD_INPUT_ONLY_DIRS` fact,
skipped by `compileFolder`, and two-sidedly checked absent from all 9 reference trees.
`generatedMarkerLine` gains an optional `extraSources` argument so a multi-input compiled file
does not under-report its inputs; single-source callers keep byte-identical output. Module
filenames carry append-only numbering. No mode-variant agent files. This issue lands the
primitive plus tests only.

### `runtime-modules` — modules mirrored, fetched at review time (the `hunt/` pattern)

No build change at all. Each audit becomes its own file under `src/references/audits/`, mirrored
into all 9 reference trees exactly as `hunt/` already is, and `reviewer.md` shrinks to a dispatch
table. The reviewer fetches modules at review time.

### `per-target-assembly` — each compile target decides

Modules stay separate source files; the per-target compile functions in
`scripts/lib/build/targets.ts` each decide whether to inline, ship alongside, or ignore them.

### `status-quo-loc-gate` — no seam

`reviewer.md` stays a single authored file. Growth is absorbed by `CONTENT_GATE_BUDGETS` and by
hand-extracting prose into `src/references/*.md` pointer files case by case when a ceiling is
actually hit — the `orchestrator.md` R3′ remedy, generalized. Three files in this repo have
already taken this path.

### Primary weighted matrix

| Option | Risk (30) | Maint. (25) | Complexity (20) | Revers. (15) | Consistency (10) | **Weighted** |
|---|---:|---:|---:|---:|---:|---:|
| `status-quo-loc-gate` | 4.5 | 2.5 | 5 | 5 | 5 | **4.225** |
| `include-marker` | 3.5 | 4.5 | 3.5 | 4.5 | 3.5 | **3.900** |
| `runtime-modules` | 1.5 | 3 | 4 | 2.5 | 2 | **2.575** |
| `per-target-assembly` | 1.5 | 1.5 | 1.5 | 2 | 1.5 | **1.575** |

Primary winner `status-quo-loc-gate`, margin over runner-up **7.7%**.

**Why the primary scored it that way.** `status-quo-loc-gate` takes Risk 4.5 (not 5 — the
deferred-ceiling cost is real, but it is a future maintenance cost, not an implementation risk),
Complexity 5 and Reversibility 5 by construction (nothing is built), and Consistency 5 because
ADR-007 R3′ adopted precisely this remedy for precisely this consumption shape. It loses only on
Maintainability (2.5): it does not remove a single line from `reviewer.md` and hands the same
decision to whoever files the next governance ADR. `include-marker` inverts that profile —
Maintainability 4.5 because 29 audits become independently editable and the ceiling pressure ends
permanently, Reversibility 4.5 because nothing consumes the primitive in this issue so deleting
it is a clean revert, Risk 3.5 because it modifies the single most load-bearing function in the
compile path even though the change is additive and `V-BUILD-01`'s dirty-diff assertion catches
any regression.

**The structural bias this matrix has, stated rather than hidden.** Under `architecture-choice`
weights, Risk + Complexity + Reversibility total **65** of 100, and a pure do-nothing baseline
scores near the ceiling on all three by definition. Only Maintainability (25) can express the
long-run benefit of building anything. Including a genuine do-nothing option in an
`architecture-choice` matrix therefore biases the arithmetic toward it. This is not a reason to
drop the option — the remediation plan explicitly requires "keeping the LOC gate" to be evaluated
and rejected with evidence, and removing it to manufacture dominance would be exactly the
self-certification `planner.md` §4.8 forbids. It is a reason the owner should read the margins as
"no option dominated", not as "the panel endorsed doing nothing".

## 3. Adversarial Evaluation (blind critics, ADR-010 D4)

Two `planner` sub-invocations ran in critique-only mode, scoring all four options against the
same fixed rubric, **blind to any provisional Chosen**. The prose below is display-only; the
verdict source is `scripts/design-aggregate.ts` alone.

> **Contract deviation, recorded.** The delegation contract asked for the critics to be named
> `critic-719-a` / `critic-719-b`. The harness refused named spawns from a teammate ("Teammates
> cannot spawn other teammates — the team roster is flat"). They were re-spawned as unnamed
> `subagent_type: planner` subagents at `model: sonnet` with the identical 5-field contract. The
> multiplicity cap (2), the critique-only mode, the no-write and no-recursion constraints, and
> the blind-scoring condition were all honoured. Only the addressable name was lost.

### Critic weighted totals

| Option | Critic A | Critic B | Primary |
|---|---:|---:|---:|
| `status-quo-loc-gate` | **4.250** | **4.200** | **4.225** |
| `include-marker` | 3.100 | 3.475 | 3.900 |
| `runtime-modules` | 3.025 | 2.350 | 2.575 |
| `per-target-assembly` | 1.775 | 1.775 | 1.575 |

Unanimous winner, three independent scorers, no disagreement. Margins 27.1% / 17.3% / 7.7%, all
below the 30% dominance threshold.

### Discriminating findings

| Option | Severity | Critic | Finding |
|---|---|---|---|
| `runtime-modules` | CRITICAL | B | ADR-007 rejected splitting `orchestrator.md` precisely because "the `hunt/` precedent's winning condition (exclusive per-spawn consumption) does not hold" for a file consulted in full every turn — the reviewer's audit checklist is the identical consumption shape, so this reproduces a failure mode ADR-007 already adjudicated, not a fresh judgment call. |
| `runtime-modules` | CRITICAL | A | Moving audits to files fetched at review time turns "the agent forgot to read module N" into a **silent BLOCK-gate completeness regression** — materially worse than the file-size problem being solved. |
| `per-target-assembly` | CRITICAL | B | Letting each target independently decide inline vs ship-alongside vs ignore reintroduces exactly the per-target content divergence the single `processFile` pipeline exists to eliminate, undermining the drift-proof premise of the whole toolchain. |
| `per-target-assembly` | CRITICAL | A | No check comparable to `V-BUILD-01` would prove all targets assemble the same logical content, reopening the defect class ADR-007's R5′ ruling closed. |
| `include-marker` | NOTABLE | A | `BUILD_INPUT_ONLY_DIRS` correctness depends on `compileFolder` excluding every module directory across 9 trees, and **nothing today verifies a directory is absent from 9 trees** — an easy-to-forget wiring step whose miss ships module source as duplicate content in every consumer-facing tree. |
| `status-quo-loc-gate` | NOTABLE | A | Uniquely fails to resolve the issue's actual ask: `reviewer.md` is at 87% of its section budget, and by `CONTENT_GATE_WARN_RATIO`'s own rationale, files at this ratio have already forced three unplanned same-PR extractions in this repo. |
| `status-quo-loc-gate` | MINOR | B | It is the only option with a **direct named ADR-007 precedent for the identical consumption shape**: R3′ ("New modal concerns must land as thin pointer sections… No file split") was adopted for `orchestrator.md` because its sections are consulted every turn in full. |

### Domain-inherent findings (informative, non-discriminating)

- **A**: governance-driven section growth is a property of the domain, not the file layout — every option, including doing nothing, faces new audits arriving indefinitely.
- **B**: this issue ships new machinery (marker, fact, check) against a promise of future payoff while closing none of today's ceiling pressure — that critique applies to any "land the seam, migrate later" framing, whichever seam is chosen.
- **B**: the 87%-of-ceiling pressure exists under every option that does not remove content from `reviewer.md`'s own body.

### The provenance question — the panel's ruling

The remediation plan required this question be put to the panel rather than asserted in-bounds.
Both critics were given it explicitly and both ruled the same way, independently:

> **`include-marker` does NOT reproduce ADR-007's rejected `generation-in-place` pattern.** Every
> `src/` file stays wholly authored; every compiled file stays wholly generated and
> footer-marked. The rejected failure modes — clobbered hand-edits, hybrid partly-authored
> partly-generated single files, eroded "location ⇒ editability" — do not occur.
>
> **But the many-authored → one-generated mapping is a genuinely novel provenance shape** in this
> pipeline, not a restatement of an existing one. Both critics rejected the argument from
> analogy: `scripts/lib/build/claude-native-settings.ts` merges one structured JSON key into an
> otherwise-untouched hand-authored file, which is a *different* shape (in-place hybrid), not a
> precedent for concatenating N authored markdown fragments into one compiled agent. Critic B's
> conclusion, verbatim: it is "close enough to the letter of the ADR-007 rejection that it
> warrants explicit owner sign-off before adoption, not a silent 'clearly fine'."

Both findings are tagged `discriminating` / `NOTABLE` — not CRITICAL, so they do not themselves
block. The primary planner's own reading of `claude-native-settings.ts` as a supporting precedent
was **rejected by both critics** and is withdrawn from the ADR draft accordingly; § 9's Decision
text records the mapping as new, and § 8 routes the sign-off to the owner as the critics asked.

## 4. Component Decomposition

Multi-component: this introduces a boundary between *build inputs that ship* and *build inputs
that do not*, which does not exist today.

```mermaid
flowchart TD
    SRC["src/agents/&lt;agent&gt;.md<br/>authored shell, carries {{INCLUDE:audits/*}}"]
    MOD["src/references/audits/NN-&lt;slug&gt;.md<br/>authored modules, append-only numbering"]
    FACT["facts.ts § BUILD_INPUT_ONLY_DIRS<br/>declared side"]
    EXP["content.ts::expandIncludes<br/>step 1 of processFile, before conditionals"]
    PF["processFile<br/>conditionals → compileContent → footer marker"]
    CF["compileFolder<br/>skips BUILD_INPUT_ONLY_DIRS"]
    A6["6 agent trees<br/>one compiled file per agent"]
    R9["9 reference trees<br/>module dirs absent"]
    CHK["checks/build-input-dirs.check.ts<br/>V-INCLUDE-01 — independent scan side"]

    SRC --> EXP
    MOD --> EXP
    EXP --> PF
    PF --> A6
    MOD -.excluded by.-> CF
    CF --> R9
    FACT --> CF
    FACT --> CHK
    R9 -->|independently scanned| CHK
```

| Component | Responsibility | Fate |
|---|---|---|
| `content.ts::expandIncludes` | Resolve `{{INCLUDE:<dir>/*}}` to inlined module bodies, lexical order, before any other transformation | new |
| `content.ts::processFile` | Gains one call at the top; every existing branch untouched | extended |
| `content.ts::compileFolder` | Skips declared build-input-only directories | extended |
| `content.ts::generatedMarkerLine` | Optional `extraSources` so a multi-input output names all its inputs | extended |
| `facts.ts::BUILD_INPUT_ONLY_DIRS` | The single authored declaration of which `src/` dirs are build inputs only | new |
| `checks/build-input-dirs.check.ts` | Independent filesystem scan of all 9 reference trees, compared against the declaration — never derived from it | new |

The check is deliberately **two-sided**: the declaration lives in `facts.ts`, the scan walks the
9 compiled trees looking for the directory name, and the check compares them. Deriving the
expected-absent set from the same walk that produces the actual set would collapse ADR-007's two
independently-fallible derivations onto one path — the exact rejected alternative.

## 5. Design Principles Validation

| Principle | Verdict | Evidence |
|---|---|---|
| SRP | ✓ | `expandIncludes` only expands; `compileFolder` only walks and excludes; the check only compares. No function gains a second reason to change. |
| OCP | ✓ | A future agent adopting the seam edits its own shell file plus one `BUILD_INPUT_ONLY_DIRS` entry; zero edits to `processFile` or to any target function. |
| DIP | ✓ | `compileFolder` and the check both depend on the `facts.ts` declaration, not on a hardcoded directory list at either site. |
| DRY | ~ | One expansion site for all 5 platform targets — but the compiled output now contains a second copy of every module body, which is *checked* duplication (`V-BUILD-01`'s dirty-diff), not silent duplication. Same guarded-exception posture ADR-007 already takes for the README/AGENTS roster tables. |
| KISS | ~ | One marker, one fact, one check is the smallest mechanism that produces one file per agent from many authored files. It is still strictly more machinery than `status-quo-loc-gate`, which is why the panel did not hand it a dominant margin. |
| YAGNI | ◐ | **Blind spot, and the panel named it.** The primitive ships with zero production consumers; its justification is R-13b and R-14, which are themselves not yet approved. If either is later abandoned, this is a single-consumer abstraction with no consumer at all (`V-YAGNI-03` shape). Mitigation: the issue is explicitly the gating item for both, and R-13b's acceptance criteria are already written. |
| Pattern (Template Method) | ✓ | `processFile` remains one fixed algorithm for all targets, with expansion as a new first step rather than a per-target hook — the property `per-target-assembly` destroys. |

## 6. Refactoring Impact Analysis

Every interface the design changes, with call sites found by direct scan at `f28dcee5`. **Zero
BREAKING rows** — the marker is opt-in and no current source file contains it, so every existing
call behaves identically.

| Consumer | Class | Note |
|---|---|---|
| `scripts/lib/build/content.ts::processFile` (`content.ts:132`) | DEPRECATION | Gains an `expandIncludes` pass as step 1. All 5 call sites unchanged; no current source file carries the marker, so output is byte-identical for every existing file. |
| `scripts/lib/build/content.ts::compileFolder` (`content.ts:184`) | DEPRECATION | Must skip `BUILD_INPUT_ONLY_DIRS`; today it walks everything under `src/references/` unconditionally. |
| `scripts/lib/build/content.ts::generatedMarkerLine` (`content.ts:122`) | DEPRECATION | Optional `extraSources: string[]`; both existing callers pass nothing and keep byte-identical output. |
| `scripts/lib/build/facts.ts` | DEPRECATION | New `BUILD_INPUT_ONLY_DIRS` export; `EXPECTED_CHECK_COUNT` 73 → 74. |
| `src/references/blackhole-vcodes.md` | DEPRECATION | New `V-INCLUDE-01` row (the id is unused today, verified); `VCODE_TABLE_ROW_COUNT` 89 → 90. |
| `scripts/build.test.ts` | DEPRECATION | New expansion tests across all 5 platform targets plus the fixture-agent case. |
| `scripts/lib/build/targets.ts` | TRANSPARENT | No call-site change — `compileFolder` absorbs the exclusion internally. |
| `scripts/checks/ground-truth.check.ts` | TRANSPARENT | `listFiles` (`scripts/lib/check-common.ts:58`) is non-recursive, so a module subdirectory never enters the `AGENT_NAMES` roster scan. Verified independently by critic B. |
| `scripts/tree-shape.ts::geminiWorkspaceTreeErrors` | TRANSPARENT | Its `expectedAgentCount` assertion counts compiled agent files; the seam adds none. |
| `src/agents/reviewer.md` | TRANSPARENT | No production agent adopts the marker in this issue. |
| `ARCHITECTURE.md` § Active Constraints | TRANSPARENT | One appended bullet, additive. |
| Every compiled tree | TRANSPARENT | `V-BUILD-01`'s dirty-diff assertion is the regression detector; a full `cleanDir` regeneration must still produce a clean git diff. |

## 7. Assumption Audit

| # | Assumption | Mark | Note |
|---|---|---|---|
| 1 | `processFile` is today strictly 1 source → 1 output for markdown | ✓ | Verified by reading `content.ts:132–182`; every branch writes exactly one `destPath` from one `srcPath`. |
| 2 | Expanding before `applyPlatformConditionals` is required, not merely tidy | ✓ | `applyPlatformConditionals` runs on the whole content string; a module inlined afterwards would keep its `{{#cursor}}` blocks unstripped on every target. |
| 3 | Expanding at the top of `processFile` also covers the codex path | ✓ | `buildCodexAgentYaml` receives `originalContent` from `processFile`; expanding first means codex shares the one expansion site rather than needing a second. |
| 4 | Modules never begin with `---`, so expansion cannot corrupt frontmatter parsing | ~ | **Contestable.** `parseMdFrontmatter` anchors on byte 0, and a module is inlined mid-body, so a module opening with `---` is a horizontal rule, not frontmatter. Still worth a guard test in the implementation. |
| 5 | `listFiles` non-recursion keeps module dirs out of the `AGENT_NAMES` scan | ✓ | `check-common.ts:58` — `readdirSync(...).filter(f => f.endsWith(ext))`, no recursion. Confirmed independently by critic B. |
| 6 | Nothing today verifies a directory is absent from all 9 trees | ✓ | Critic A's finding; no existing check in `scripts/checks/` performs an absence assertion across trees. This is why `V-INCLUDE-01` is new work, not a reuse. |
| 7 | `claude-native-settings.ts` is a supporting precedent for non-1:1 provenance | ✗ | **Incorrect — withdrawn.** Both critics rejected it independently: that file merges one JSON key into an otherwise-untouched hand-authored file (in-place hybrid), a different shape from concatenating N authored fragments into one generated file. The ADR draft no longer cites it as precedent. |
| 8 | R-13b and R-14 will actually consume this primitive | ◐ | **Blind spot.** Both are unapproved. If either is abandoned the primitive has no consumer (`V-YAGNI-03`). The dependency graph gates both on this item, which is the mitigation, not a guarantee. |
| 9 | Extending the footer marker does not break R-13b's byte-equivalence criterion | ~ | **Contestable.** R-13b requires compiled `reviewer.md` "byte-equivalent to today's minus heading renames". A footer line naming extra sources is a real delta. It is scoped to the footer, not the body; R-13b's criterion must be read as body-equivalence, or the marker extension must be dropped. Flagged for the owner in § 8. |
| 10 | The 30% dominance threshold is appropriate for a matrix containing a do-nothing baseline | ~ | **Contestable, and it is why this is blocked.** See § 2's structural-bias note. `autonomy.design_dominance_delta` is not set in `.blackhole/config.json`, so the script's default 30 applied. |

## 8. Gate

### What the owner needs to decide (R-003 executive summary)

**What.** Whether to build a generic `{{INCLUDE:<dir>/*}}` build primitive that lets one agent
prompt be authored as many small files and compiled into one file per platform — the seam that
would let `reviewer.md`'s 29 audit sections become 29 separately-editable modules. This issue
would land the primitive and its tests only; no agent would use it yet. The alternative on the
table is to build nothing and keep extracting prose by hand whenever a file hits its size
ceiling, which is what this repo does today.

**Why this is being asked rather than decided.** `scripts/design-aggregate.ts` returned
`status: blocked`, reason `dominance`. This is a **threshold rule, not a conclusion**: all three
blind scorers agreed on the same winner and none disagreed about anything, but the winner's
margin over the runner-up (7.7% / 27.1% / 17.3%) did not exceed the required 30% under every
scorer. The panel produced a clear preference and the arithmetic declined to certify it. Separately,
both critics independently asked for explicit owner sign-off on one specific point — see
*Provenance* below.

**Evidence.**
- `src/agents/reviewer.md:17–713` — the `## Audit Checklist` section, 697 lines, 29 subsections.
- `scripts/lib/build/facts.ts` — `CONTENT_GATE_BUDGETS['src/agents/reviewer.md'].maxSectionLoc = 804` and `CONTENT_GATE_WARN_RATIO = 0.85`; 697/804 = 86.7%, already past the advisory.
- `documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md` § Rejected alternatives, row 4 — `orchestrator.md` was **not** split because its sections are consulted every turn, with the `hunt/` precedent's winning condition named as *exclusive per-spawn consumption*. A reviewer spawn consults all 29 audits in one pass, so it has the `orchestrator.md` shape.
- `.blackhole/tmp/issue-719-design-aggregate-output.json` — the verdict artifact.

**Provenance — the point both critics singled out.** ADR-007 rejected generation-in-place on the
stated premise that "every file today is wholly generated or wholly authored". Under the seam,
that premise survives literally — sources stay wholly authored, outputs stay wholly generated —
but the *mapping* becomes many-authored → one-generated for the first time in the markdown
pipeline. Both critics ruled this is **not** the rejected failure mode, and both nonetheless asked
that it be signed off explicitly rather than waved through by analogy. The analogy the primary
planner had reached for (`claude-native-settings.ts`) was rejected by both and has been withdrawn.

**Per-option consequence.**

| Option | Cost | What happens next |
|---|---|---|
| **A — Approve the seam** (`include-marker`) | ~1 focused PR: one new function, one new fact, one new check, tests on 5 targets. New machinery with zero consumers until R-13b lands. Accepts the novel provenance mapping. | ADR-034 is staged and carried in the PR; R-13b (reviewer migration) and R-14 (implementer gates) unblock; R-15 (content gate v3) becomes reachable. |
| **B — Reject the seam** (`status-quo-loc-gate`) | `reviewer.md` keeps ~107 lines of headroom. The next governance ADR forces an unplanned same-PR pointer extraction, as it has three times already in this repo. | R-13b and R-14 must be re-scoped or closed; the remediation plan's Wave 2 collapses to hand-extraction items. ADR-034 is recorded as *rejected*, preserving the analysis. |
| **C — Approve with the footer marker dropped** | As A, minus assumption 9's conflict with R-13b's byte-equivalence criterion. Compiled files would then name only their shell file, under-reporting their real inputs. | Same as A; R-13b's criterion is satisfiable literally rather than by reinterpretation. |

**The strongest case for the option not recommended.** Critic B's MINOR finding is the sharpest
argument against building anything, and it deserves to be read on its own terms rather than
dismissed: `status-quo-loc-gate` is the **only** option with a direct, named ADR-007 precedent for
this exact consumption shape. ADR-007 R3′ says, of a file whose sections are consulted in full on
every spawn: *"New modal concerns must land as thin pointer sections… No file split."* That is not
a general preference for inaction — it is a specific ruling about a specific file shape, and
`reviewer.md` has that shape. Hand-extracting prose into `src/references/*.md` pointer files, as
three files here already have, is that ruling applied rather than a failure to act. Choosing A
means judging that a *build-time* seam is categorically different from the *runtime* split R3′
rejected — which it is, since the compiled artifact stays one file and costs the agent zero extra
fetches — but that is a judgment the owner should make knowingly, not one the arithmetic made.

**Recommendation.** Option **A**, on the grounds that R3′'s rejection was about runtime context
fetches (3–4 per turn for a finite-context agent) and the seam costs exactly zero of those — the
compiled reviewer remains one file. The panel's arithmetic did not reach that distinction because
the rubric has no column for it. But the verdict is `blocked`, and per `planner.md` §4.8 the
planner does not substitute its own judgment for the script's: this is a recommendation to the
owner, not a decision.

### Verdict record

| Field | Value |
|---|---|
| `design-aggregate.ts` status | `blocked` |
| Reasons | `["dominance"]` |
| Winner | `null` (no option cleared the margin) |
| Unanimous ranking | `status-quo-loc-gate` first under all three scorers |
| Margins | primary 7.69%, critic A 27.06%, critic B 17.26% — threshold 30% |
| Discriminating CRITICAL on any winner | none |
| BREAKING consumers | none |
| Staging performed | **no** — `planner.md` §4.8 stages only on a `ready` verdict or an explicit `resume_context: design_approved` |

**Why nothing was staged.** `.blackhole/staged/719/` was created but left empty and no
`manifest.json` was written. Staging an ADR body on a `blocked` verdict would let the
implementer's carry-step (`implementer.md` § Carry Staged Artifacts) commit an unapproved
decision into `documentation/decisions/`. On owner approval the orchestrator re-spawns this
planner with `resume_context: design_approved`, which promotes § 9 below verbatim into
`.blackhole/staged/719/` with no re-analysis and no re-run of the critic panel.
`scripts/detect-doc-schema.sh` was already run against both targets and returned
`schema=blackhole` for `documentation/decisions/INDEX.md` (`index` mode) and for
`documentation/decisions/ADR-027-forge-adapter-interface.md` (`frontmatter` mode) — an
unambiguous result, so no `V-INT-01` finding, and the resume path can render directly in
blackhole's own schema.

## 9. ADR-034 draft (staged verbatim on owner approval)

Target path on approval: `documentation/decisions/ADR-034-audit-module-seam.md`.
Rendered in blackhole's own schema (`scripts/detect-doc-schema.sh` → `schema=blackhole` on both
artifact layers). Every `##` heading required by `src/references/adr-template.md` is present.

```markdown
---
type: adr
status: accepted
created: 2026-09-02
last_updated: 2026-09-02
review_trigger: "on protocol change"
related:
  - documentation/decisions/ADR-007-drift-proof-toolchain-reseating.md
  - documentation/plans/plan-retrospective-v0.21.0-remediation.md
---

# ADR-034: Audit-Module Seam — Generic `{{INCLUDE:<dir>/*}}` Build Primitive

## Status

Accepted — 2026-09-02, by owner decision at the issue #719 design gate.
`scripts/design-aggregate.ts` returned `blocked` (reason `dominance`, margins 7.7% / 27.1% /
17.3% against a 30% threshold, unanimous ranking of the do-nothing baseline first); the decision
below is the owner's, recorded per ADR-012 E2.3, not a script verdict.

## Context

`src/agents/reviewer.md` is 778 LOC. Its single `## Audit Checklist` section spans 697 lines and
carries 29 numbered audit subsections, growing by one per governance ADR. Its declared budget is
`maxSectionLoc: 804`, so it sits at 86.7% — past the 0.85 `CONTENT_GATE_WARN_RATIO` advisory —
with roughly 107 lines of headroom. Ground rule 4 of the v0.21.0 remediation plan forbids raising
a content-gate budget to make a PR pass, so the next governance ADR must extract something in the
same PR that adds an audit.

`scripts/lib/build/content.ts`'s `processFile` is today strictly one source file to one output
file, and already performs marker substitution (`{{AGENT_DIR}}`, `{{VCODES_PATH}}`) and
platform-conditional stripping across five platform targets. `src/references/hunt/` plus a
135-LOC `hunter.md` is this repo's module-per-concern precedent, but ADR-007 stated that
precedent's winning condition explicitly: **exclusive per-spawn consumption**. A single reviewer
spawn consults all 29 audits against one diff, which is the `orchestrator.md` shape ADR-007
declined to split, not the `hunter.md` shape.

## Decision

Add a generic `{{INCLUDE:<dir>/*}}` marker, expanded inside `processFile`, with five binding
properties:

1. **One expansion site, first in the pipeline.** Expansion runs as the first transformation in
   `processFile`, before `applyPlatformConditionals` and before the codex branch, so a module's
   own platform-conditional blocks resolve correctly and all five platform targets share exactly
   one code path. Modules are inlined in lexical filename order.
2. **One compiled file per agent.** The marker composes build inputs; it never produces an extra
   output. Every one of the six agent output trees receives exactly one file per agent, and the
   agent pays zero additional runtime context fetches.
3. **Module directories are build inputs only.** They are declared in `BUILD_INPUT_ONLY_DIRS`
   (`scripts/lib/build/facts.ts`), skipped by `compileFolder`, and checked absent from all nine
   compiled reference trees by `V-INCLUDE-01`. The check is two-sided: the declaration is
   authored in `facts.ts`, the actual set comes from an independent filesystem scan of the nine
   trees, and neither side is derived from the other. Mirroring them like `hunt/` is rejected —
   `hunt/` modules are fetched at runtime and must ship, whereas an inlined module would ship
   twice (once inside the compiled agent, once standalone) in every consumer-facing tree.
4. **No mode-variant agent files.** A per-mode agent file (`reviewer-security.md`) is forbidden:
   it collides with the `AGENT_NAMES` tree-shape counts and re-opens the mode-versus-agent
   question issue #439 settled in favour of modes.
5. **Append-only module numbering, citation by named section.** Module filenames carry a
   monotonically increasing `NN-` prefix that is never renumbered; cross-references cite the
   section by name, never by ordinal or absolute line number.

**Provenance.** Under this seam every `src/` file remains wholly authored and every compiled file
remains wholly generated, so ADR-007's rejected `generation-in-place` failure modes — clobbered
hand-edits, hybrid partly-authored files, an eroded "location implies editability" boundary — do
not occur. The source-to-output *mapping*, however, becomes many-authored to one-generated for
the first time in the markdown pipeline. This ADR records that as a **new provenance shape,
adopted deliberately**, not as an existing one restated. `scripts/lib/build/claude-native-settings.ts`
is explicitly **not** cited as precedent: it merges one structured key into an otherwise
untouched hand-authored file, a different shape, and both blind critics rejected the analogy.
The compiled footer marker is extended to enumerate every included source, so no compiled file
under-reports its inputs.

## Alternatives Considered

| Alternative | Rejected because |
|---|---|
| Runtime module loading, the `hunt/<kind>.md` pattern | ADR-007 named exclusive per-spawn consumption as that precedent's winning condition and declined to split `orchestrator.md` on exactly this ground. A reviewer spawn consults all 29 audits in one pass. Both blind critics returned a discriminating CRITICAL: it converts "the agent did not read module N" from impossible into a silent BLOCK-gate completeness regression. |
| Per-target assembly inside the target-compile functions | Both blind critics returned a discriminating CRITICAL: letting each target decide inline versus ship-alongside versus ignore reintroduces the per-target content divergence the single `processFile` path exists to eliminate, and no check comparable to `V-BUILD-01` would prove all targets assembled the same logical content. |
| Keeping the LOC gate and hand-extracting case by case | The strongest rejected option, and the one all three blind scorers ranked first on the fixed `architecture-choice` rubric. It has a direct ADR-007 R3′ precedent for this file shape. Rejected on the judgment that R3′'s reasoning was about *runtime* context fetches (3–4 per turn for a finite-context agent) and a build-time seam costs zero of those, leaving only the deferred-extraction cost that has already forced three unplanned same-PR extractions in this repo. |
| Generating module content from a single derived source | ADR-007's binding rejection of single-source derivation for both sides of a drift check. `V-INCLUDE-01` keeps a declared side and an independently scanned side. |

## Consequences

**Positive.** `reviewer.md`'s ceiling pressure ends structurally rather than being deferred; 29
audits become independently editable and independently reviewable; a new governance audit is a
new file rather than an edit to a 697-line section; R-13b, R-14 and R-15 of the remediation plan
unblock; the primitive is generic, so `implementer.md` and any future accreting agent get the
same seam with one `BUILD_INPUT_ONLY_DIRS` entry and zero build-code changes (OCP).

**Negative.** New machinery ships with zero production consumers until R-13b lands — a
`V-YAGNI-03` shape if R-13b is later abandoned. The compiled output contains a second copy of
every module body; this is checked duplication under `V-BUILD-01`'s dirty-diff assertion, the
same guarded exception ADR-007 already takes for the README and AGENTS roster tables. The
extended footer marker is a real byte-level delta, so R-13b's "byte-equivalent to today's"
criterion must be read as body-equivalence. A module directory that is added without a matching
`BUILD_INPUT_ONLY_DIRS` entry ships as duplicate content in nine trees until `V-INCLUDE-01`
fails CI.

**Protocol surface.** One new BLOCK V-code (`V-INCLUDE-01`), one new check file, one
`EXPECTED_CHECK_COUNT` bump and one `VCODE_TABLE_ROW_COUNT` bump.
```

### `documentation/decisions/INDEX.md` row fragment (staged on approval)

```markdown
| ADR-034-audit-module-seam.md | Audit-module seam — generic `{{INCLUDE:<dir>/*}}` primitive expanded in `processFile` before platform conditionals, one compiled file per agent on all 6 agent trees, module dirs declared build-input-only in `BUILD_INPUT_ONLY_DIRS` and two-sidedly checked absent from all 9 reference trees (`V-INCLUDE-01`), append-only module numbering, no mode-variant agent files; many-authored→one-generated recorded as a new provenance shape adopted deliberately; runtime `hunt/`-style loading, per-target assembly and keeping the LOC gate rejected with blind-critic evidence (extends ADR-007) | adr | accepted | on protocol change |
```

### `ARCHITECTURE.md` § Active Constraints bullet (staged on approval)

Cross-Cutting Heuristic (`planner.md` §4.8 Trigger A) scored **3/3**:

| Question | Verdict |
|---|---|
| Breadth — governs ≥2 independent subsystems? | **YES** — the build pipeline, every agent source file, and the verify/check layer. |
| Enforcement stakes — violation corrupts shared state or trips a BLOCK V-code? | **YES** — an undeclared module directory ships duplicate content into nine consumer-facing trees and trips `V-INCLUDE-01` (BLOCK). |
| Foreclosure — rules out a category of future approaches? | **YES** — forecloses per-target assembly and runtime module dispatch as ways to compose an agent prompt. |

```markdown
- An agent prompt may be authored as many files but must compile to exactly one file per agent
  on every tree — compose with `{{INCLUDE:<dir>/*}}` at build time, never by per-target assembly
  or runtime module fetching, and declare every module directory in `BUILD_INPUT_ONLY_DIRS`
  (ADR-034).
```

## 10. Implementation task breakdown (executes only on Option A or C approval)

Tests first on every task (`V-TEST-01/02`). No production agent adopts the marker — that is
R-13b's job and adopting it here would violate this issue's own scope boundary.

### T1 — `expandIncludes` in `content.ts` (TDD)

**Red.** Add failing tests to `scripts/build.test.ts`:
- a source string with `{{INCLUDE:audits/*}}` and a two-file fixture directory expands to both
  bodies, in lexical filename order, with the marker line consumed;
- a source with no marker is returned byte-identically (regression guard for all existing files);
- a marker naming a non-existent directory fails loudly rather than expanding to empty — a
  silently-empty expansion would delete an agent's audit checklist with a green build;
- a module whose first line is `---` is inlined as body text and does not corrupt
  `parseMdFrontmatter` on the shell file (assumption 7 in § 7);
- a module containing `{{#cursor}}…{{/cursor}}` has that block stripped on the four non-cursor
  targets and kept on cursor — proving expansion precedes `applyPlatformConditionals`.

**Green.** Implement `expandIncludes(content, srcPath)` in `scripts/lib/build/content.ts`,
resolving the directory relative to `srcDir`, reading via the shared walker in
`scripts/lib/fs.ts` (never a new recursion — `V-INT-02`), sorting lexically, joining bodies with
a single blank line. Call it as the first statement after `fs.readFileSync` in `processFile`, so
the codex branch inherits it.

**Acceptance.** All five bullets pass. `scripts/lib/build/*.ts` stays inside
`CONTENT_GATE_BUDGETS['scripts/lib/build/*.ts'].maxFileLoc = 287` — `content.ts` is 202 today, so
the new function has ~85 lines of headroom; if it does not fit, extract rather than raise
(ground rule 4).

### T2 — `BUILD_INPUT_ONLY_DIRS` fact + `compileFolder` exclusion (TDD)

**Red.** Test that `compileFolder` on a fixture `references` tree containing a declared
build-input-only subdirectory emits every other file and none from that subdirectory.

**Green.** Add `export const BUILD_INPUT_ONLY_DIRS: string[]` to `scripts/lib/build/facts.ts`
with the § facts header discipline (declared once, never restated at a consumption site), and
filter it in `compileFolder`.

**Acceptance.** Fixture test green; a real `bun run build` still produces the existing 140 tracked
`hunt/` paths unchanged (`hunt/` is **not** added to `BUILD_INPUT_ONLY_DIRS` — it is consumed at
runtime and must keep shipping).

### T3 — `generatedMarkerLine` extra sources (TDD)

**Red.** Test that a no-extra-sources call returns today's exact string (byte-identical), and a
call with two extra sources names both.

**Green.** Optional `extraSources: string[] = []` parameter. `processFile` passes the module
paths returned by T1's expansion.

**Acceptance.** Every existing compiled file's footer is unchanged — verified by `V-BUILD-01`'s
clean dirty-diff after a full regeneration.

> **Drop T3 entirely if the owner selects Option C.** Nothing else depends on it.

### T4 — `V-INCLUDE-01` two-sided absence check (TDD)

**Red.** `scripts/verify.build-input-dirs.test.ts` using the fixture helpers in
`scripts/lib/test-fixtures.ts`: a declared directory present in one of the nine trees fails and
names the offending tree and directory; absent from all nine passes; an empty declaration is a
no-op pass.

**Green.** New `scripts/checks/build-input-dirs.check.ts` exporting `runChecks()`
(`verify.ts` auto-discovers it — no registry, ADR-007 R2′). The declared side reads
`BUILD_INPUT_ONLY_DIRS`; the actual side is an independent filesystem scan of the nine reference
tree roots. Neither is derived from the other.

**Acceptance.** Check green; `EXPECTED_CHECK_COUNT` 73 → 74, set from a live `bun run verify`
run rather than hand arithmetic.

### T5 — V-code registration

Add to `src/references/blackhole-vcodes.md`:

```
| V-INCLUDE-01 | A directory declared in `BUILD_INPUT_ONLY_DIRS` appears in any compiled tree, or a `{{INCLUDE:<dir>/*}}` target directory is undeclared | BLOCK | scripts/checks/build-input-dirs.check.ts |
```

`V-INCLUDE-01` is unused today (verified by scan). Bump `VCODE_TABLE_ROW_COUNT` 89 → 90.

**Acceptance.** `V-GROUND-01`, `V-GROUND-02` (non-empty enforcement-site cell) and `V-CITE-01`
(the cited site resolves) all pass.

### T6 — Fixture agent, end-to-end across every target

A throwaway two-module fixture agent compiled through the real pipeline in a temp tree, asserting
**one** output file per agent on each of the six agent output trees, both module bodies present
in each, and the module directory absent from each of the nine reference trees. This is the
acceptance criterion's literal test. It must use a fixture agent, **not** a production one —
adding a ninth real agent would trip `AGENT_NAMES`, `V-GROUND-01` and the tree-shape agent-count
assertions.

### T7 — Docs in the same PR

`documentation/decisions/ADR-034-audit-module-seam.md` (§ 9 verbatim), its
`documentation/decisions/INDEX.md` row, the `ARCHITECTURE.md` § Active Constraints bullet, and
the `documentation/architecture.md` narrative paragraph describing the seam. No root
`documentation/INDEX.md` row is needed — `scripts/checks/doc-health.check.ts`'s
`findOrphanDocs` excludes `decisions/**`, which has its own per-folder index.

### T8 — Rebuild and commit the regenerated trees

`bun run build`, then commit every regenerated tree in the same PR (`V-BUILD-01`, ground rule 3).
Expect roughly 8 mirrored files per `src/references/*.md` file touched — here that is
`blackhole-vcodes.md` only, so ~8–9 mirrored files plus its Cursor `.mdc` variants.

### Touch-Paths (`V-SCOPE-02`)

| Path | Why |
|---|---|
| `scripts/lib/build/content.ts` | T1, T2, T3 |
| `scripts/lib/build/facts.ts` | T2 (`BUILD_INPUT_ONLY_DIRS`), T4 (`EXPECTED_CHECK_COUNT`), T5 (`VCODE_TABLE_ROW_COUNT`) |
| `scripts/checks/build-input-dirs.check.ts` | T4, new file |
| `scripts/verify.build-input-dirs.test.ts` | T4, new file |
| `scripts/build.test.ts` | T1, T2, T3, T6 |
| `src/references/blackhole-vcodes.md` | T5 |
| `documentation/decisions/ADR-034-audit-module-seam.md` | T7, new file |
| `documentation/decisions/INDEX.md` | T7 |
| `ARCHITECTURE.md` | T7, § Active Constraints bullet |
| `documentation/architecture.md` | T7, narrative |
| All 9 reference trees and 6 agent trees | T8, build output only — never hand-edited |

**Explicitly out of scope**: `src/agents/reviewer.md`, `src/agents/implementer.md`,
`src/references/audits/**`, and any change to `CONTENT_GATE_BUDGETS` values. Migrating an agent
is R-13b / R-14; raising a budget is forbidden by ground rule 4.

### Wave-scheduling note for the orchestrator

`scripts/lib/build/facts.ts` and `src/references/blackhole-vcodes.md` are both listed in
`.blackhole/config.json` `wave_scheduling.hot_files_max_one_per_wave`. This issue touches both, so
it must be the only issue in its wave that touches either.

### Verification evidence required before the PR is claimed complete

Run under `with-test-lock` (memory-constrained workstation, `resource-frugal-testing.md`), one at
a time, never in parallel:

| Command | Expectation |
|---|---|
| `bun test scripts/build.test.ts` | all green, including the five T1 cases and T6 |
| `bun test scripts/verify.build-input-dirs.test.ts` | all green |
| `bun run build` | completes; `git status --porcelain` empty afterwards (`V-BUILD-01`) |
| `bun run verify` | `V-GROUND-01`, `V-GROUND-02`, `V-CITE-01`, `V-CONTENTGATE-01`, `V-INCLUDE-01`, tree-shape all pass; check count reports 74 |

## 11. Clarification markers

None. Two ambiguities were resolved in-bounds and recorded rather than deferred: the ADR number
(§ 0, forced to `ADR-034` by the issue's own append-only requirement) and the two distinct tree
counts (§ 0, measured). The one genuinely open question is the design decision itself, which is
the § 8 owner gate — a gate, not a clarification marker.

## 12. Rulings ledger

`documentation/reference/product-principles.md`, `rulings_revision: 5`, read at plan time. All
four active rulings checked against this design:

| Ruling | Bearing | Conflict |
|---|---|---|
| R-001 documentation-integration-floor | This design persists *more*, not less: an ADR, an INDEX row, an `ARCHITECTURE.md` constraint, and a narrative paragraph. | none |
| R-002 merge-mode-no-default | No config-default surface touched. | none |
| R-003 decision-gates-carry-an-executive-summary | § 8 carries all four required elements — What, Why (with the threshold-rule disclosure), Evidence with `file:line`, and per-option consequence including the strongest case for the option not recommended. | none |
| R-004 campaign-implements-actionman-reviews | No bot-invoking slash comment is proposed anywhere in this design. | none |
