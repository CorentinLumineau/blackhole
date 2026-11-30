---
issue: #775
plan_base_commit: 50a85faf
track: standard
task_type: null
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
---

# Plan - Issue #775

## Objective

The Design Track's blind-critic panel (`planner.md` §4, subsections 2-3) and its deterministic
verdict script (`scripts/design-aggregate.ts`, ADR-010 D4) score design options against ADR
precedent, but nothing requires either the primary planner or the two blind critics to read a
cited ADR's `## Post-acceptance amendments` section before treating that citation as evidence. On
issue #719 this let a `blocked` verdict stand on a citation of ADR-007 R3′ — a rule that commit
`1d2aeb69` (#765) had already reversed by the time the verdict was being consulted as live. The
detection mechanism for this exact class of reversal already exists
(`scripts/checks/adr-supersession.check.ts`, `V-ADR-06`, landed in the same commit) but has no
reader in the Design Track. This plan gives the Design Track a reader for that signal, at both the
scoring moment (primary + blind critics) and the later moment a previously-computed verdict is
consulted verbatim (`resume_context: design_approved`).

## Track Justification

**Standard**, not Design. The issue names the "design-track gate on a design-track defect"
recursion explicitly and asks it be reasoned about, not defaulted past. A Design Track spawn would
recurse into exactly the failure this issue fixes: a fresh blind-critic panel would need to trust
its own not-yet-built citation-integrity mechanism to score the *options for building that
mechanism* — a bootstrapping problem with no payoff, since the mechanism itself has only one
defensible shape (below) and no competing architecture worth adjudicating. Standard fits because
(a) the concrete mechanism is fully specified by this plan — extending an existing pure-function
script and two existing prompt sections along an established precedent
(`implementer.md`'s Plan Drift Check) rather than exploring genuine alternatives, and (b) the
change touches 4-5 files with logic additions (new script fields, a new blocking reason, a new
advisory finding), squarely Standard's "multi-file changes... logic additions" criterion, above
Quick's "simple bugs, styling fixes" ceiling.

## Design Questions — Rulings

### 1. Where does the obligation live?

**Both**, and asymmetrically justified rather than asserted:

- **Primary planner** (`planner.md` §4 subsection 2, Options + Trade-off Matrix): the obligation
  attaches at the point citations are *drafted* — before an ADR is used as decisive evidence for
  an option, its `## Post-acceptance amendments` section (if any) must be read and either quoted
  in the option's evidence or the citation dropped. This is the earliest point a stale citation
  can be caught, and it shapes what the primary hands to the critics next.
- **Blind critics** (the sub-invocation prompt the primary constructs per `planner.md` §4.3,
  documented at `worker-schemas.md` § Design Track Critic): the same obligation, independently,
  because the issue's own framing is correct on why this can't be delegated upward — "critics
  score independently and cannot rely on the primary planner having done it." Concretely, a critic
  is not merely re-scoring the primary's options; a critic's `findings[].note` is freeform prose
  and can introduce its *own* ADR citation the primary never made (e.g., a critic arguing a
  `discriminating` `CRITICAL` finding against an option "because ADR-007 forbids X"). If only the
  primary checked amendments, a critic's independently-introduced stale citation would sail
  through unchecked — defeating the entire point of blind, independent scoring (three scorers
  exist so a single agent's blind spot doesn't become the verdict; a single-checked-citation design
  reintroduces exactly that single point of failure at one remove).

Both sites get the same three-line instruction (read once, referenced by name at the second site
— `mercure-implementation-rules.md`'s comment-discipline rule against restating rationale at
multiple sites applies equally to prompt instructions).

### 2. Prompt-level obligation, mechanical check, or both?

**Both**, split along where each is cheap and effective:

- **Prompt-level** for the judgment call the issue itself frames as needing "reading" — deciding
  whether an amendment's content actually undercuts a specific citation is a semantic question
  (does this amendment touch *this* rule, in a way that changes *this* argument) that a script
  cannot safely automate. This is the obligation from Question 1.
- **Mechanical** for the one part that is a plain boolean fact, not a judgment call: *does the
  cited ADR have a `## Post-acceptance amendments` section at all*. `adr-supersession.check.ts`
  already computes exactly this fact and already exports it
  (`hasPostAcceptanceAmendmentSection`, `adr-supersession.check.ts:27`) — reusing it is the
  literal V-INT-02 answer the issue's own framing points at ("consider whether
  `adr-supersession.check.ts` can be extended to *serve* the design track rather than a second
  mechanism being built"). "Extended to serve" is read narrowly here, honoring the issue's
  explicit **Out** boundary on that file's own detection logic: `scripts/design-aggregate.ts`
  **imports** the existing export — zero edits to `adr-supersession.check.ts`. See § Design
  Decisions below for the one small, explicitly-justified exception (a 3-line file-lookup helper
  duplicated rather than exported, to keep that file's diff at zero).

  Mechanism: `scripts/design-aggregate.ts` gains an optional `adr_citations[]` field on both the
  primary's input and each critic's input — `{ adr, option, amendment_acknowledged }`, self-declared
  by whichever scorer made the citation (same trust boundary the whole script already runs on for
  `per_option_scores` and `findings[]` — nothing here raises the trust bar past what the script
  already assumes). Before invoking the pure `aggregateDesign()`, the CLI entrypoint resolves
  *ground truth* for each declared citation — `has_amendment: boolean`, read from the live ADR
  file via the imported `hasPostAcceptanceAmendmentSection` — and only that ground-truth field,
  never the agent's say-so, decides whether the gate fires. Any citation where
  `has_amendment === true && amendment_acknowledged === false`, from the primary **or either**
  critic, adds a new `'unverified-adr-citation'` reason and forces `status: "blocked"` — same
  shape as the four existing blocking `reasons` (`dominance`, `disagreement`, `critical-finding`,
  `breaking-consumer`), no new V-code needed (none of the existing four carry one either — this
  stays consistent with that established convention, V-INT-01).

  This satisfies AC1/AC2 mechanically, not just by prompt compliance: even if an agent forgets
  the prompt instruction but still *declares* the citation (which it must, to have it count as
  evidence the verdict logic can see), the ground-truth check catches the omission. An agent that
  cites an ADR in prose but never declares it structurally is a residual gap — but it is the same
  gap every other piece of Design Track evidence already has (a critic could equally omit a
  `CRITICAL` finding from its `findings[]` today), not a new trust boundary this plan introduces.

### 3. The staleness guard

**A warning at gate-read time, scoped to cited ADRs, not a blanket "HEAD moved" check.** Two
reasons: reusing the *pattern* already in production (`implementer.md`'s "Plan Drift Check"
diffs `plan_base_commit..HEAD` against the plan's own Touch-Paths, WARN-only, "recommend a
planner re-run") is cheaper than inventing a second staleness idiom (V-INT-01); and scoping to
cited ADRs avoids the noise a campaign-wide "is `main` ahead of `plan_base_commit`" check would
generate on an actively-developed repo, where `main` moves on every merge regardless of whether
anything the verdict actually reasoned about changed.

**Where the read happens**: `planner.md` §4.8, the third `## Gate` branch —
`resume_context: design_approved` — is the **only** place a previously-computed verdict is
consulted rather than freshly produced (confirmed by reading `orchestrator-dispatch.md` § Design-
Approval Resume Dispatch: this branch exists specifically to promote the on-disk artifact
*verbatim*, "no re-analysis, no re-invocation of `design-aggregate.ts`, no blind-critic re-spawn").
That is the exact moment a stale citation could reach a PR without any scoring pass ever
re-checking it, so the guard is inserted as the first step of that branch, before promotion.

Mechanism: extract every `ADR-\d+` reference from the on-disk design note's body (same regex
idiom `links.check.ts:128` and `adr-supersession.check.ts`'s phrase-scan leg already use — see
§ Design Decisions on why this is a small justified duplicate, not a shared import). For each
cited ADR, run `git -C <main-clone> diff --name-only <plan_base_commit>..HEAD --
documentation/decisions/ADR-{N}-*.md` (identical idiom to `implementer.md`'s Plan Drift Check,
substituting the cited-ADR path for a Touch-Path glob). If any cited ADR file changed on `main`
since `plan_base_commit`, append one **`V-ADR-07`** WARN finding (new V-code — `V-ADR-04..06`
already taken, `V-ADR-07` free, confirmed by repo-wide grep) to the worker JSON's `findings[]`,
naming the drifted ADR(s) and recommending re-validation. **Advisory only** — this branch still
returns `status: "ready"`, exactly as the issue asks ("a warning at gate-read time beats
re-running a panel"); it does not block promotion, and it does not touch
`design-aggregate.ts` (that script is not invoked on this branch at all — no fresh scoring
happens here, so there is nothing for the citation gate above to run against).

## Touch-Paths

- `src/agents/planner.md`
- `src/references/worker-schemas.md`
- `scripts/design-aggregate.ts`
- `scripts/design-aggregate.test.ts`
- `src/references/blackhole-vcodes.md`
- generated mirrors of the five files above (`.claude/agents/planner.md`,
  `.claude/skills/blackhole/references/worker-schemas.md`,
  `.claude/rules/blackhole-vcodes.md`, and any other `bun run build` output under
  `.agents/build/`) — regenerated via `bun run build`, never hand-edited
  (`blackhole-protocol.md` § Campaign state vs. agent handoff dirs)

## Documentation Impact

`documentation/decisions/INDEX.md`: none — this plan produces no new ADR (Standard track, no
`## Gate` output). `ARCHITECTURE.md`: none — the change is local to the Design Track's own
scoring mechanics, not a cross-subsystem constraint (fails the Cross-Cutting Heuristic's Breadth
prong: it governs one track's evidence-handling, not ≥2 independent subsystems).

## Critical Files

- `scripts/design-aggregate.ts` — deterministic verdict script; a mis-wired change here can flip
  `ready`/`blocked` for every future Design Track invocation.
- `scripts/checks/adr-supersession.check.ts` — **not modified** by this plan, listed here only
  because it is imported from; its own `V-ADR-06` detection logic must remain byte-identical
  after this change (verified by the existing `scripts/verify.adr-supersession.test.ts` suite
  passing unmodified).

## Codebase Conventions

| Concern | Existing convention | This plan's use |
|---|---|---|
| ADR-has-amendments detection | `hasPostAcceptanceAmendmentSection` (exported, `adr-supersession.check.ts:27`) | Imported as-is into `design-aggregate.ts`'s CLI resolver — zero edits to the source file |
| ADR-file-by-number lookup | Duplicated locally in both `adr-supersession.check.ts` (`findAdrFileByNumber`) and `links.check.ts` — an established, explicitly-accepted small-duplicate pattern (`adr-supersession.check.ts`'s own header comment: "not a parser worth extracting") | A third small local duplicate in `design-aggregate.ts`'s CLI resolver — see § Design Decisions |
| `ADR-\d+` citation extraction | `links.check.ts:128`, `adr-supersession.check.ts`'s phrase-scan leg | Reused idiom for the staleness guard's citation extraction (planner-side, no shared TS import — the planner is a prompt-following agent reading markdown, not a script) |
| Base-commit drift check | `implementer.md`'s "Plan Drift Check" (`plan_base_commit..HEAD`, Touch-Path-scoped, WARN-only, `git diff --name-only`) | Directly reused pattern for the § Question 3 staleness guard, substituting cited-ADR paths for Touch-Paths |
| Blocking-reason enum, no per-reason V-code | `design-aggregate.ts`'s existing `DesignAggregateReason` (`dominance`, `disagreement`, `critical-finding`, `breaking-consumer`, `malformed-input`) | `'unverified-adr-citation'` follows the same convention |
| Advisory finding riding the existing `findings[]` array, no new required JSON field | `V-INT-01` schema-ambiguity WARN (`planner.md:345`) | `V-ADR-07` staleness WARN follows the identical convention |

## Design Decisions

**Decision 1 — reuse `hasPostAcceptanceAmendmentSection` by import, not by touching
`adr-supersession.check.ts`.** Alternatives: (a) import the existing export as-is (chosen); (b)
also export the file's private `sectionBody`/`findAdrFileByNumber` helpers for full reuse; (c)
duplicate everything locally. (b) would technically be a smaller diff overall but edits the file
the issue explicitly scopes **Out** ("any change to V-ADR-06 / adr-supersession.check.ts's own
detection logic... it has no reader" — read as protecting the whole file, not just
`checkAdrSupersession()`'s behavior, since the issue's rationale is "don't touch what already
works," not "don't touch what already works structurally"). (a) costs one trivial 3-line
duplicate (the file-lookup helper) in exchange for a zero-diff on the protected file. Chosen:
(a). Confidence: High — the substantive, non-trivial logic (`hasPostAcceptanceAmendmentSection`)
is reused via import with zero duplication; only a genuinely trivial lookup is duplicated, and
the codebase already tolerates that exact duplicate twice (`adr-supersession.check.ts`,
`links.check.ts`) without flagging it as DRY debt.

**Decision 2 — ground truth for `has_amendment` is resolved by the script, not self-reported by
the agent.** Alternatives: (a) trust the agent's own `has_amendment` self-report, matching the
trust level already given to `per_option_scores`/`findings[]` (rejected); (b) resolve it
mechanically from the live ADR tree, discarding any agent-supplied value (chosen). Rejected (a)
specifically because it reopens the exact loophole the issue is about — an agent that
*mistakenly* believes an ADR has no amendments (the literal #719 failure mode) would self-report
`has_amendment: false` and the gate would never fire, reproducing the bug instead of catching it.
`amendment_acknowledged` stays self-reported because it is a judgment call the script cannot
verify; `has_amendment` does not, because it is a single boolean fact about a file on disk that
costs nothing to check mechanically. Confidence: High.

**Decision 3 — unresolvable/malformed ADR citation fails open (`has_amendment: false`), not
closed.** An `adr_citations[]` entry naming an ADR number that doesn't resolve to a file under
`documentation/decisions/` is treated as `has_amendment: false` (never blocks) rather than as a
`malformed-input` blocking condition. Rationale: a citation to a nonexistent ADR is a different,
pre-existing failure mode (a typo, or an ADR referenced before this repo's tree) that a human
reading the design note's prose would already notice; conflating it with the specific "stale
citation" gate this issue is scoped to would silently expand scope past what issue #775 asks for
(V-SCOPE-01). Confidence: Medium — flagged as the one edge case worth a second look if reviewed;
the existing `malformed-input` guard already fires on genuinely malformed *shapes* (missing
fields, wrong types), so this only concerns a well-shaped-but-nonexistent ADR reference, a
narrower case.

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun test` before touching any file. — **AC**: baseline
  pass/fail counts recorded in the completion evidence.
- [ ] **Write Failing Tests — citation gate**: In `scripts/design-aggregate.test.ts`, add cases
  covering: an unacknowledged citation to an amended ADR on the primary blocks with
  `'unverified-adr-citation'`; the same on either critic blocks; an acknowledged citation to an
  amended ADR does not add the reason; a citation to a non-amended ADR does not add the reason
  regardless of `amendment_acknowledged`; a malformed `adr_citations[]` entry (wrong shape) is
  caught by `validateInput` as `malformed-input`; absent `adr_citations` on both primary and
  critics behaves exactly as before this change (regression guard). — **AC**: all new test cases
  exist and fail for the expected reason (the new field/reason does not exist yet).
- [ ] **Implement `scripts/design-aggregate.ts` citation gate**: Add `AdrCitation` type (`adr`,
  `option`, `amendment_acknowledged: boolean`), add optional `adr_citations?: AdrCitation[]` to
  `PrimaryDesignInput` and `CriticScore`, add `'unverified-adr-citation'` to
  `DesignAggregateReason`, extend `validateInput` to shape-check any present `adr_citations[]`
  entries, add a `resolveAdrAmendmentTruth(input, decisionsDir)` function (CLI-layer, not inside
  the pure `aggregateDesign`) that imports `hasPostAcceptanceAmendmentSection` from
  `./checks/adr-supersession.check.ts` and a small local `findAdrFileByNumber`-equivalent
  (duplicated per Design Decision 1) to resolve each citation's `has_amendment` ground truth,
  wire it into the `import.meta.main` CLI entrypoint before calling `aggregateDesign`, and add the
  blocking check itself (`hasUnverifiedCitation`) inside `aggregateDesign`'s reason computation.
  — **AC**: all tests from the previous task now pass; `aggregateDesign` itself performs no `fs`
  reads (grep confirms no `fs`/`readFileSync` import added inside the function body — ground truth
  resolution lives only in the CLI-adjacent helper).
- [ ] **`planner.md` §4 subsection 2 (Options + Trade-off Matrix)**: add the citation-check
  obligation from § Question 1 — before drafting an ADR precedent citation as evidence for an
  option, read that ADR's `## Post-acceptance amendments` section (if present) and either quote
  the relevant amendment in the option's evidence or drop the citation; record each such citation
  for the `design-aggregate.ts` invocation input as `{adr, option, amendment_acknowledged}`.
  — **AC**: the instruction appears in subsection 2's prose, citing `## Post-acceptance
  amendments` by its exact heading text (matching `adr-supersession.check.ts`'s
  `POST_ACCEPTANCE_HEADING` constant verbatim, so a future grep-based cross-check stays possible).
- [ ] **`planner.md` §4.3 (Adversarial Evaluation — "what each invocation receives")**: add the
  identical obligation to the blind-critic spawn prompt description, plus the requirement that
  critics return `adr_citations[]` in their JSON alongside `per_option_scores`/`findings`
  whenever their `findings[].note` cites an ADR as evidence. — **AC**: the instruction is present
  and explicitly states critics "cannot rely on the primary planner having done it" (issue's own
  framing, preserved verbatim per its role as the load-bearing rationale for duplicating this
  obligation rather than centralizing it — `mercure-implementation-rules.md` comment-discipline:
  state once at the canonical site, but this *is* the second canonical site by Question 1's own
  ruling, not a restatement of the first).
- [ ] **`planner.md` §4.8 (Gate) — `ready` branch**: when constructing the `design-aggregate.ts`
  invocation input, include `primary.adr_citations` (from subsection 2) and each critic's
  `adr_citations` (from their returned JSON) in the input file. — **AC**: the gate's description
  of the invocation input explicitly lists `adr_citations` alongside the existing weighted matrix
  / critic JSON / refactoring impact rows.
- [ ] **`planner.md` §4.8 (Gate) — `resume_context: design_approved` branch**: insert the § Question
  3 staleness guard as the first step of this branch, before the existing
  `scripts/detect-doc-schema.sh` / promotion steps — extract `ADR-\d+` citations from the on-disk
  design note, diff each cited ADR's file against `plan_base_commit..HEAD`, and append a
  `V-ADR-07` WARN finding to `findings[]` (worker JSON) for each drifted citation, without
  changing the branch's `status: "ready"` return. — **AC**: the branch's prose states the check
  runs before promotion, is `git diff --name-only` based (matching `implementer.md`'s Plan Drift
  Check idiom by name), and is explicitly advisory (does not block promotion).
- [ ] **`worker-schemas.md` § Design Track Critic**: add `adr_citations` to the documented JSON
  shape and its field table, with the same `{adr, option, amendment_acknowledged}` shape as the
  primary's. — **AC**: the fenced JSON example and field table both show the new field; the
  existing `per_option_scores`/`findings` fields are unchanged.
- [ ] **`worker-schemas.md` § Design aggregate**: add `'unverified-adr-citation'` to the
  documented `reasons` enum. — **AC**: the table row's enum list includes the new value in the
  same position/format as the four existing ones.
- [ ] **`blackhole-vcodes.md`**: add a `V-ADR-07` row (WARN, primary enforcement site
  `src/agents/planner.md` §4.8 Gate — `resume_context: design_approved` branch). — **AC**: row
  present, matches the table's existing column format exactly.
- [ ] **Rebuild generated trees**: run `bun run build`. — **AC**: `git status --porcelain` shows
  the generated mirrors under `.claude/` / `.agents/build/` updated to match the five edited
  source files, and nothing else changed.
- [ ] **Verify Integrity**: run `bun run verify` and `bun test`. — **AC**: both exit 0; in
  particular `scripts/verify.adr-supersession.test.ts` and `scripts/verify.design-track.test.ts`
  pass unmodified (confirms `adr-supersession.check.ts`'s own behavior and the existing
  `design-track.check.ts` gate-marker checks — `PLANNER_DESIGN_GATE_REQUIRED_MARKERS` /
  `ORCHESTRATOR_DESIGN_GATE_REQUIRED_MARKERS` — are untouched); no file outside Touch-Paths
  modified.

## Execution Strategy & Stop Conditions

| Task | Agent | Model |
|---|---|---|
| Failing tests + `design-aggregate.ts` implementation | general-purpose subagent | sonnet |
| `planner.md` / `worker-schemas.md` / `blackhole-vcodes.md` prose edits | general-purpose subagent | sonnet |
| Rebuild + verify | general-purpose subagent | sonnet |
| Test execution and failure triage | x-tester (mercure) equivalent — `implementer` role's own test-run step | sonnet |

**Stop conditions**: stop and report (do not guess) if (a) `hasPostAcceptanceAmendmentSection`'s
export signature has changed since this plan was stamped (`plan_base_commit: 50a85faf`) — re-read
`adr-supersession.check.ts` before proceeding; (b) `scripts/checks/design-track.check.ts`'s
`PLANNER_DESIGN_GATE_REQUIRED_MARKERS` fails after the `planner.md` edits — restore the exact
marker phrases, do not weaken the check; (c) PR #778 (in flight, touches
`src/references/worker-schemas.md`) has not yet merged when implementation starts — rebase onto
its merged state before editing `worker-schemas.md`, do not resolve the conflict blind.

## Sprint Contract

Single PR, `blackhole/issue-775`. Closes #775. No child issues — the issue's own scope is
already single-PR-sized (`size:s`, Priority 63) and this plan does not split it.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | N/A — no database/API schema change, only internal TS types |
| `ac_mapping` | PASS — every task carries a measurable AC |
| `critical_files_exist` | PASS — both Critical Files listed exist on disk (verified via Read) |
| `mitigation_concrete` | PASS — Stop Conditions name concrete actions, not "monitor"/"be careful" |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
