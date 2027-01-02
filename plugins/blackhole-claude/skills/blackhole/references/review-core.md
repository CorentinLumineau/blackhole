# Review Core — Shared Review Infrastructure

Canonical definitions for review delegation, aggregation, convergence, and gating. Referenced by `phase-review.md` and `reviewer`.

## Review pipeline

```
reviewer (raw findings JSON)
        ↓
scripts/review-aggregate.ts (deterministic dedup, Pareto rank)
        ↓
orchestrator (ledger append, phase routing)
```

The orchestrator calls `scripts/review-aggregate.ts` after reviewer completion — no LLM aggregation subagent.

## Severity → action mapping

| Severity | Action | Merge allowed? |
|----------|--------|----------------|
| `BLOCK` | Must fix before merge; re-run review after fix | No |
| `WARN` | Fix in PR, or defer (file issue + `deferred_to_issue`) | Yes, if addressed or deferred |
| `INFO` | Optional fix; ledger row optional | Yes |

Never merge on a direct commit to main (`V-BRANCH-02`) or if force-pushing occurred (`V-BRANCH-01`).
Never merge on errored review — empty findings from a failed agent is not LGTM.

## LGTM definition

LGTM requires **all** of:

1. `reviewer` returned `status: "complete"` (not `error`)
2. `scripts/review-aggregate.ts` returned `lgtm: true` and `blockers_count === 0`
3. No unresolved BLOCK rows in ledger for this issue/PR — a user-visible PR with no `## Proof` section carries a `V-PROOF-01` BLOCK row (`reviewer.md` § Runtime Proof Audit) and so cannot reach LGTM
4. When the Security-mode review gate resolved `true` for this PR, the merge-gate validator (`V-SEC-08`) passes — no unresolved `BLOCK` security finding without a populated attack-scenario field. Not applicable when the gate resolved `false` or `route` was absent.
5. When the Security-mode review gate resolved `true` for this PR, any `verification_legs[]` entry with `mode: "reasoned"` has been surfaced to the merge decision (`V-SEC-12`) — visible, not blocking. Not applicable when the gate resolved `false` or `route` was absent.
6. On a batch PR the aggregate's `criteria_gaps` is empty. Non-empty: `no-verdicts` or `missing-criterion` re-dispatches the reviewer naming the members, with no implement round; `unmet` goes back to implement like a BLOCK, or, when every gap and BLOCK of the round is about one member that is not the lead, that member may be split out (`ci-diagnosis.md` § Splitting a member out of a group). Fields: `worker-schemas.md` § Review aggregate.

## Pareto scoring

For discovery findings (`V-PARETO-02`):

$$\text{Priority} = \text{Gain} \times (11 - \text{Effort})$$

| Priority | Orchestrator action |
|----------|---------------------|
| ≥ 30 | File GitHub issue via `forge-scope.ts create` as in [forge-sync.md](forge-sync.md) § Runtime issue creation; set `deferred_to_issue` |
| < 30 | Keep `status: open` in ledger; do not file issue |

Aligns with `phase-loop.md` continuous discovery protocol.

## Confidence-based filtering & consolidation

Findings carry an optional `confidence` (0-100; distinct from `route.confidence`) that gates
their surfacing before dedup:

| Band | Behavior |
|------|----------|
| `> 80` (or `confidence` absent) | Reported normally, severity unchanged |
| `50–80` | Reported with an explicit caveat in `summary`; **never** `BLOCK` — downgraded to `WARN` |
| `< 50` | Suppressed entirely — dropped before dedup, never `BLOCK`/high-severity |

`reviewer.md` § Confidence-Based Finding Filtering & Consolidation documents the *behavioral policy* the LLM reviewer self-applies (score +
suppress + caveat); `scripts/review-aggregate.ts`'s exported `applyConfidenceGate` is the
deterministic backstop that mechanically re-enforces the same band boundaries even if the
reviewer mis-scores — it runs after the prior/new finding merge and before `dedupeFindings`, so
previously-ledgered rows are re-validated identically to fresh ones (idempotent no-op if a row
already satisfies the gate). Both must agree on the exact band boundaries (`<50` / `50–80` /
`>80`) — do not let them drift apart.

Same-root-cause consolidation: when one underlying defect repeats at N locations, the reviewer
emits a single finding with a `locations: [{ file, line }, ...]` array instead of N separate
finding objects. Dedup (below) continues to key on the finding's primary `file`/`line` only —
`locations[]` is additive context, not a new dedup axis.

Coordination note (AC4, non-blocking): once ADR-006 #199 lands a `confidence` field in hunter
wave hunt findings, this same band logic applies to that pipeline too. No behavior change is
required by this issue — cross-reference only.

## Dedup key

Before ledger append, deduplicate on `(vcode, file, line, issue_ref)` per `findings-ledger.md`.

`review-aggregate.ts` performs exact-key dedup with severity merge (`BLOCK` > `WARN` > `INFO`); orchestrator performs the same key check at write time.

**Recheck exclusion (issue #485)**: a same-key collision is **not** merged when the prior
finding's ledger `id` appears in the reviewer's `recheck[]` with `verdict: fixed` — that prior
finding is excluded from the collision set entirely before the exact-key dedup above runs, so a
new finding sharing its key is always a fresh row, never a silent merge that discards its
summary. This closes the failure mode where a genuinely distinct regression at the same
`file:line` as an already-fixed prior finding had its description dropped in favor of the stale,
already-fixed text.

**Settled prior rows**: a prior row that is closed (`fixed-in-pr`, `resolved` or a ruling, a legacy
status read as its ledger status, or a last recheck of `fixed`) or `deferred` never counts in
`blockers_count`; a closed one that is no ruling is not listed either. A reviewer finding's own
`status` and `recheck` are ignored.
A row this round's reviewer marks `not_fixed` is live whatever closed it, even beside a `fixed`
entry for it; a `not_fixed` entry that names no prior row lands in `unresolved_recheck`.

## Review convergence

SSOT for how a PR's review rounds end. `review_iteration` (integer, default 0) is tracked on the queue entry and incremented after each aggregate run that returns `changes_requested`; reset to 0 when the merge of the PR finishes the issue, when the PR closes unmerged or the issue gets another PR (`forge-sync.ts`, `record-adoption.ts`), and when the owner answers a stop at the round limit (§ Settling a verdict on the same head). It is one count per PR: on a PR that closes several issues every open entry carries the same number, so a reset is written on all of them, or the forge sync restores the highest. CI-genuine failures diagnosed per `ci-diagnosis.md` consume the same counter — no separate CI-fix budget.

1. **Max 3 rounds.** Rounds 1–3: BLOCK → implementer fix → re-review, automatically. Round 4 does **not** re-review: it returns a `rethink` verdict naming the open findings and asks the author to re-plan or escalate to the user via the coordinator (`AskQuestion` via `askOrPark()`, `clarify-gates.md` § C3 adapter). There is no "one more auto pass" and no hard-ceiling tier above it.
2. **Round ≥2 is interdiff-only.** Review the fix commits since the last reviewed head SHA, plus the objective-fulfilment check § Recheck mode already performs. Untouched code is not re-reviewed.
3. **One finding per root cause.** Every occurrence goes in that finding's `locations[]`, not in separate findings.
4. **No repeats.** An already-posted `(vcode, file, root cause)` is a recheck of the existing ledger id (§ Recheck mode), never a new finding.
5. **Pre-existing is not blocking.** A finding on lines the PR did not change carries `origin: "pre-existing"`, never blocks, and is filed or deferred under the existing Pareto rule (`V-PARETO-03`).
6. **Every BLOCK is independently verified** by a second reviewer instance before it is posted, per § Independent security verification (which covers every BLOCK, `V-SEC-*` included). A `refuted` BLOCK is downgraded to WARN; a BLOCK the supplied verification file does not cover stays BLOCK and is reported in the aggregate's `unverified` list; with no verification file at all every BLOCK stays BLOCK (fail-closed).

Rules 1, 3, 4, 5 and 6 are enforced by `aggregateReview` in `scripts/review-aggregate.ts` when the orchestrator passes `--review-iteration <review_iteration>` (the CLI warns on stderr when it is omitted; the flag stays optional so non-convergence callers keep legacy behaviour): `rethink` fires when the aggregate runs with `review_iteration >= MAX_REVIEW_ITERATIONS` (the counter as read before the run — it reads 3 after three `changes_requested` rounds) and is still not LGTM. The no-repeat key and the verification input are documented at that function; `rethink` is not LGTM and is never routed back to implement without the owner's `replan` below.

### Settling a verdict on the same head

A push clears a verdict by itself (forge sync). When the answer is not a commit, record it, or `drainStep` plans the same step again:

```bash
bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/settle-review.ts --campaign-dir <abs .blackhole> --pr <P> --answer <answer>
```

| Answer | When | Next step | `review_iteration` |
|---|---|---|---|
| `body-fixed` | `changes_requested`, and the fix is only in the PR body | review | kept |
| `accept` | the owner accepts and defers the findings of a `rethink`; defer their ledger rows first (`findings-ledger.md`) | review | 0 |
| `manual-fix` | the owner fixed what a `rethink` named, without a push | review | 0 |
| `replan` | the owner wants a new plan after a `rethink`; write the plan first | fix round | 0 |
| `more-rounds` | the owner allows more CI fix rounds (`ci-diagnosis.md` § Fix-loop routing) | CI fix once the review approved the head; before that, the step the verdict asks for | 0 |

Every answer but `body-fixed` is the owner's: never record one that was not given. The call writes every open issue of the PR and refuses (exit 1) an answer that does not fit the recorded state, an issue that holds a round of the PR but is not linked to it yet, and, for the four answers to a verdict, a verdict that comes from an `ai-review:*` label. `more-rounds` answers the round limit only: a `rethink`, or another question in the note, still waits for its own answer.

## Security-mode review (ADR-004 step 8)

1. **Trigger**: read `route.security_review_required` from the issue's `queue.json` entry
   at review-phase spawn time. `route` absent → not applicable, unconditional
   current-checklist-only review (`queue-dag.md` "void route" convention).
2. **Confidence gate**: mirrors `orchestrator-delegation.md` § Route-derived dispatch's exact
   precedence — before consulting the flag, compare `route.confidence.security` against
   the fixed route-confidence threshold (70); below
   threshold, treat as `true` (cautious default, matches `orchestrator-delegation.md`'s own stated
   note verbatim).
3. **Mechanism**: single `reviewer` spawn — when the gate resolves `true`, the Reviewer
   prompt requirements (below) gain an additional block: a diff-scoped attack-signature
   scan citing `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/security-attack-signatures.md`.
   Apply only patterns whose matching constructs appear on changed lines in the PR diff —
   do not restate signature rows inline in the prompt.
4. **Exploitability gate (`V-SEC-06`)**: cross-reference only — see
   `blackhole-vcodes.md`'s existing row. Every security finding must carry a concrete
   attack scenario (who/what/result); findings without one are downgraded to
   `INFO`, never `BLOCK`.
5. **Adversarial re-verification (`V-SEC-07`)**: the primary spawn's prompt still
   instructs a self-adversarial first pass per finding before inclusion (attempt to
   disprove the exploit path; default to reject — omit or downgrade — if not
   demonstrable). This alone does not satisfy `V-SEC-07`'s literal wording ("each
   security finding **independently** re-checked") — a reviewer grading its own
   homework is not independent re-verification. § Independent security verification
   below is the structural mechanism that closes that gap; this step's self-check is a
   cheap first filter that runs regardless, not a substitute for it.
6. **Merge-gate validator (`V-SEC-08`)**: before merge on a security-mode PR, the
   orchestrator confirms every `V-SEC-06`/`V-SEC-07`-tagged finding in the reviewer's
   output carries a populated attack-scenario field — documented manual gate, mirroring
   `V-GIT-01`'s own script-free treatment exactly.
7. **Reasoned-verification surfacing (`V-SEC-12`)**: before merge on a security-mode PR, the
   orchestrator surfaces (never blocks on) any `verification_legs[]` entry with
   `mode: "reasoned"` at the merge decision point — documented manual gate, same script-free
   treatment as `V-GIT-01`/`V-SEC-08`. This never authorizes bypassing `with-test-lock`; it
   only makes an existing reasoned-verification disclosure visible where it was previously
   buried in free prose.

## Independent security verification (`V-SEC-07`, issue #439)

Structural mechanism that makes `V-SEC-07`'s "independently re-checked" promise literally
true, rather than the primary spawn's own self-adversarial check (§ Security-mode review
step 5) grading its own homework. Scoped narrowly — see ADR-003, unchanged: this is a
second call of the existing `reviewer` component, not a new agent role or a reinstated
LLM aggregation hop.

1. **Trigger**: every review pass whose primary `findings[]` holds at least one `BLOCK`
   (§ Review convergence rule 6) — not only security-mode passes. The `V-SEC-*` findings of a
   security-mode PR (§ Security-mode review step 1/2, including the confidence-gate cautious
   default) are the security instance of this same mechanism; they are verified in the same
   single spawn as every other BLOCK, never in a second one. No `BLOCK` in the primary
   output → no verification spawn and no `--verification-file`.
2. **Scope**: every `BLOCK` finding whose `origin` is not `pre-existing`. `WARN`/`INFO`
   findings are never sent for verification.
3. **Id-stamping (orchestrator step, before spawn)**: every BLOCK is assigned a `finding_id`; the primary's `findings[]` do not yet
   carry a ledger `id` at review time (ledger `F-NNNNN` ids are assigned at append, after
   aggregation) — the recheck mechanism's own ids only exist because `recheck[]` matches
   against *prior*, already-ledgered findings. Here there is no prior ledger row yet, so
   the orchestrator stamps each BLOCK finding in the primary's output with a
   review-pass-scoped temporary `id` (e.g. `V1`, `V2`, ... — any stable, unique string;
   the exact scheme does not matter as long as it is unique within this pass) before
   including that finding in the verification spawn's prompt. These temporary ids exist
   only to let the verification spawn's `verification[]` entries reference back to the
   findings they judge — they are discarded once the eventual ledger append assigns
   permanent `F-NNNNN` ids, and never collide with those (disjoint namespaces, one
   review-pass-scoped and throwaway, one ledger-scoped and durable).
4. **Mechanism**: after the primary `reviewer` spawn returns and step 2's scope check
   passes, spawn a **second, independent `reviewer` instance** — same agent identity, no
   new role (`V-INT-02`). Its prompt carries only the stamped BLOCK findings
   (`{finding_id, vcode, severity, file, line, summary}` — not the full diff, not the
   primary's reasoning trace, not the rest of the primary's `findings[]`) plus an
   instruction to attempt to disprove each one (reproduce or refute the attack scenario).
   Process independence — a separate context window, seeing only the narrowed finding
   list — is what "independently re-checked" means here, not organizational independence
   (a different agent identity, which would cost the same without a clearer benefit).
5. **Model tier**: `standard` (sonnet) — explicitly **not** the `premium` tier
   `model-routing.md`'s `route.security_review_required: true` bump row gives the primary
   security-mode `reviewer` spawn of a flagged issue. That bump row governs the primary spawn (an
   open-ended exploitability audit over the full diff); the verification spawn
   documented here is a distinct, second dispatch this section governs directly, not a
   second instance of the generic route-derived `reviewer` bump. Disproving a short,
   already-scoped list of named findings is narrower and more mechanical than the
   primary's audit, so cheapest-capable discipline argues for `standard` here — a
   deliberate divergence, not an oversight, and the authoritative statement of this
   spawn's tier (`model-routing.md` is unaffected — it continues to describe only the
   primary spawn's tier resolution).
6. **Output**: the verification spawn returns the same `ReviewerInput`-shaped envelope
   every `reviewer` dispatch does, with `findings: []` in the ordinary case (it is not
   running a full audit) and a `verification[]` array — one entry per stamped finding it
   was given — `{finding_id, verdict: "confirmed" | "refuted", evidence}`
   (`reviewer-schemas.md` § Reviewer). This is a **sibling** field to `recheck[]`, not a
   repurposing of it — `recheck[]` already has a fixed meaning tied to fix-verification
   (§ Recheck mode above) and stays untouched by this mechanism. In the rare case the
   verification spawn's own narrow scan surfaces a genuinely new finding of its own
   (not one of the stamped findings it was asked to judge), it reports that via the
   ordinary `findings[]` array — merged into aggregation the same way any other
   already-known finding is, via `--prior-file` (§ Aggregate invocation below), so no new
   aggregation code is needed for that rare case (`dedupeFindings`'s existing
   severity-max merge already composes across chained `priorFindings` inputs).
7. **Aggregation**: the orchestrator passes the verification spawn's `verification[]`
   array to `scripts/review-aggregate.ts` via `--verification-file` (§ Aggregate
   invocation below). `aggregateReview`'s exported `applyVerificationDowngrades` runs
   before `applyConfidenceGate`/`dedupeFindings`: a `refuted` verdict downgrades its
   matching `BLOCK` finding to `WARN` (never lower, and never applied to a non-`BLOCK`
   finding); a `confirmed` verdict, or a `finding_id` with no match among the primary's
   stamped findings, is a no-op. This mirrors — in mechanism only, not effect — how
   `resolveRecheckExclusions` already special-cases a named `finding_id` before the
   general dedup path: recheck *excludes* a prior finding entirely (because "fixed" means
   the code no longer has the defect), verification *downgrades* rather than excludes
   (because "could not independently reproduce" is weaker evidence than "confirmed fixed
   by a later commit" — the finding stays visible as a paper trail instead of vanishing).
8. **What this does not do**: it does not run on a pass with no `BLOCK` to verify (step 1),
   does not reinstate a
   synthesizer, and does not supersede ADR-003 — see that ADR's own Revisit condition,
   unchanged by this section (§ Revisit condition below).

## Skip-PR compensating control (ADR-004 step 8)

1. **Trigger**: `route.plan_mode === 'skip'` (from `queue.json`; `route` absent → not
   applicable, unconditional full audit unchanged).
2. **Rule**: plan-conformance auditing (`V-API-01` API/schema drift, `V-SCOPE-02`
   touch-paths-vs-plan, `V-SCOPE-03` blast-radius-vs-plan) is scoped to
   `route.plan_mode ∈ {quick, full}` — a skip PR's 4-line rationale record has no contract
   section to diff against.
3. **Compensating check**: for `plan_mode: skip` PRs, reviewer instead independently
   verifies the diff touches no public API/schema surface (no exported function
   signature, DB schema, config key, or route/response-shape change).
4. **Unchanged path**: `plan_mode ∈ {quick, full}` (and absent `route`) → plan-conformance
   audit runs exactly as today, no behavior change.

## Recheck mode

Round limits and interdiff scope: § Review convergence.

Standing fast-path primitive for narrow fix rounds — a targeted response to a small set of
already-named prior findings, not a fresh implementation.

1. **Trigger**: fix round with `review_iteration >= 1` on the issue's `queue.json` entry, the
   PR's changed files are a subset of the original plan's Touch-Paths (no new touch-paths added
   since the prior review pass), and no new `BLOCK`-severity finding surface has appeared since
   that prior pass.
2. **Input**: the prior findings list carried into the reviewer prompt — each entry is
   `{finding_id, summary}` sourced from the open/`BLOCK`/`WARN` ledger rows for this issue/PR,
   plus each row of the PR with `renumbered_from` and the row that now holds its old id, whatever
   their status (`finding_id` is the existing `F-NNNNN` ledger `id`, `findings-ledger.md` — no new id
   scheme).
3. **Mechanism**: the reviewer verifies each named finding is concretely fixed by inspecting
   only the fix commits (commits added since the prior review pass, not the full PR diff), and
   scans those same fix commits — and only those commits — for newly introduced regressions.
   Recheck mode **never re-litigates** code outside the fix commits that was already approved in
   the prior full-review pass.
4. **Composition note**: any new regression `findings` entry produced during a recheck still
   passes through `## Confidence-based filtering & consolidation` (above) before being reported —
   recheck mode does not create a confidence-gate bypass.
5. **Output**: the reviewer returns the `recheck` array (`reviewer-schemas.md` § Reviewer) instead
   of a full re-audit of the whole diff; any newly discovered regression in the fix commits is
   still reported via the existing `findings` array with a normal V-code/severity, so the
   existing severity → action mapping and LGTM gate apply unchanged.
6. **LGTM interaction**: recheck mode's LGTM condition is unchanged from the definition above —
   it still requires all `recheck` entries `verdict: fixed` AND zero unresolved `BLOCK` rows in
   `findings`, not a separate weaker gate. `review-aggregate.ts` now excludes a
   `recheck`-resolved prior finding (§ Dedup key, issue #485) from `blockers_count` before this
   condition is evaluated — this is *why* "zero unresolved BLOCK rows in `findings`" is met once
   every named finding is genuinely fixed, not despite it. When a `recheck[]` `finding_id` cannot
   be linked to any prior finding's ledger `id`, the linkage failure is surfaced in
   `unresolved_recheck` (`worker-schemas.md` § Review aggregate) and `lgtm` is forced `false` —
   never a silent pass.
7. **Independent spec-drift check (GAP-2 remedy, every recheck pass)**: in addition to the
   fix-commit-scoped verification above, the reviewer performs one lightweight, full-diff
   comparison of the PR's current cumulative state against the plan's Objective + Task
   Breakdown — the same comparison `reviewer.md` § 5-Field Contract & Plan Compliance's Objective Fulfillment check performs on a
   fresh full review. This is **not** a re-run of the full core audit checklist, and **not** a
   re-litigation of already-approved code quality/style findings outside the fix commits (rule 3
   above is unchanged — this is a distinct axis: requirement satisfaction, not code quality).
   Any requirement the cumulative diff no longer satisfies — including one a fix commit
   inadvertently broke while resolving a *different* named finding — is reported as a normal
   `findings` entry (no new V-code; reuses the uncoded Objective Fulfillment convention when no
   more specific code applies), subject to the existing severity → action mapping and LGTM gate.
   This is the one place in recheck mode that reads the whole diff, but only for spec/requirement
   satisfaction — never for quality/style re-litigation.

## Reviewer prompt requirements

Every `reviewer` delegation MUST include a dispatch mode (`full` / `security-mode` /
`recheck` / `verification`) and output format per `reviewer-schemas.md` reviewer contract. The
remaining inputs are dispatch-mode-dependent, not universal — `reviewer.md` § Recheck-Mode Compliance (Recheck) and
§ Independent Security Verification Mode (Verification) narrow the checklist and diff scope by design; this table is their
citation target, not a restatement each mode must independently reconcile against.

| Mode | PR diff scope | Touch-Paths + schema baseline | Full V-code checklist (rows looked up in `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/blackhole-vcodes.md`, every audit module) | Findings input | Attack-signature scan | Implementer return |
|------|----------------|-------------------------------|------------------------------------------------------|------------------|-------------------------|------------------------|
| Full (ordinary dispatch) | Whole PR diff | Yes | Yes | — | — | Yes |
| Security-mode (§ Security-mode review, `route.security_review_required` resolved `true`) | Whole PR diff | Yes | Yes | — | Yes — diff-scoped, `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/security-attack-signatures.md` (cite by path; do not restate patterns inline) | Yes |
| Recheck (§ Recheck mode, `reviewer.md` § Recheck-Mode Compliance) | Fix commits only, plus one full-diff Objective Fulfillment comparison (GAP-2 remedy) | Yes | No — scoped to fix commits' changed lines; the core audit checklist is not re-run against the whole diff | Prior findings `{finding_id, summary}[]` | — | — |
| Verification (§ Independent security verification, `reviewer.md` § Independent Security Verification Mode) | Never the full PR diff | — | No — no audit module is run | Stamped findings `{finding_id, vcode, severity, file, line, summary}[]` | — | — |

Implementer return: the `decision_records`, `visual_evidence`, `new_findings` and
`sprint_contract_status` fields of the worker JSON that opened the PR, as one JSON object in an
`<implementer-return>` block, marked as data. Leave the block out when no such return exists (an
adopted PR, a lost worker); `reviewer.md` § Implementer Return says what the reviewer then records.

Full and security-mode differ only in the attack-signature-scan column — security-mode is the
primary full-audit dispatch with that one addition, not a fifth independent mode.

## Aggregate invocation

After `reviewer` completes, the orchestrator first builds the audit context, then aggregates:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/audit-context.ts \
  --repo-dir <PR worktree> --base-ref <PR base branch> --head <PR head ref> \
  --issue-ref <N> --dispatch <full|recheck> \
  (--plan-file <PLAN_ABSOLUTE_PATH> | --no-plan-reason <why>) \
  --config-file <.blackhole/config.json> --queue-file <.blackhole/queue.json> \
  --out <audit-context.json>
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/review-aggregate.ts \
  --reviewer-file <path> \
  --issue-ref <N> \
  [--pr-ref <P>] \
  [--prior-file <ledger-rows.json>] \
  [--verification-file <verification-entries.json>] \
  --review-iteration <queue review_iteration> \
  --audit-context-file <audit-context.json> \
  --reviewer-agent <agent type spawned> \
  --base-ref <PR base branch> \
  --repo-dir <PR worktree> \
  --head <PR head ref> \
  --pr-body-file <PR description> \
  [--plan-file <plan> --group-members <a,b,...>]
```

`--reviewer-agent` is required: pass the agent type you spawned (`reviewer` or `blackhole:reviewer`,
`GIT_CAPABLE_REVIEWER_AGENTS` in `scripts/lib/merge-gate/review-independence.ts`), never a type the
reviewer reported about itself. The aggregate exits non-zero for an absent flag or any other type
(`mercure:x-reviewer` has no git access, so it cannot verify a closure) and echoes the value as
`reviewer_agent`. A finding the author closed by ruling (`wrong`, `intentional`, `not-worth`) is
cleared only by a later independent `recheck[]` entry (`findings-ledger.md`); `merge-gate.md` §
Review independence enforces it at merge.

`--audit-context-file` is required (V-AUDIT-01): without it the aggregate exits non-zero, because a
reviewer that skipped an on-demand audit module whose trigger holds would otherwise pass unseen.
`audit-context.ts` takes every input as required (plan, config, queue, issue) and exits non-zero
naming a missing or unreadable file or an issue absent from the queue; a no-plan track declares the
absence with `--no-plan-reason` (refused when `plans/issue-<N>.md` or `-design.md` exists next to the queue file; the reason is echoed in the aggregate output as `no_plan_reason`; an empty diff, base equal to head, also exits non-zero). The route is the latest ledger `routing_decisions` row, else the queue entry (`--ledger-file`, default `findings-ledger.json` next to the queue). For a recheck dispatch pass the last reviewed head as
`audit-context.ts --base-ref`, so the context covers the fix commits only. The verification spawn
(§ Independent security verification) is not aggregated on its own, so it has no dispatch kind.
`--direct-review` is not an opt-out: it is accepted only alongside `--audit-context-file` and only
when that context shows a docs-only diff (module 08's plan-first predicate holds and every path is in the docs-only module's doc-path set) with no
other on-demand module trigger holding; otherwise the aggregate exits 1 and the orchestrator spawns
a reviewer (§ Docs-only PRs).

`--base-ref` (ADR-134) runs the slop citation check on every `V-UX-09`/`V-UX-10` `BLOCK`, using
the vendored `scripts/lib/slop-citation/slop-citation-check.mjs` against the PR checkout named by
`--repo-dir` and `--head` (default: the current directory's `HEAD`). A bare base name resolves to
`origin/<name>` when that ref exists. A row
whose citation is missing or not verified is downgraded, with the reason in an
`[unverified slop citation: <reason>]` caveat (§ Static UX Checks in the reviewer). Omitting the
flag downgrades every such row, so a missing flag can never let an unverified slop finding block.

`--prior-file` rows must include each finding's ledger `id` (issue #485) — without it, a
`recheck[]` `verdict: fixed` entry naming that finding cannot resolve, and it surfaces in
`unresolved_recheck` (fail-loud) instead of silently applying the § Dedup key recheck exclusion.
The id matches in either shape (`1206`, `F-1206`, `F-01206`). Pass every ledger row of the PR, closed
ones too, with every field: an id that two findings answer to since a state merge is refused only when
both rows and `renumbered_from` are there (`findings-ledger.md` § Status transitions). A row whose `status` is `fixed-in-pr` or `resolved` never counts as a blocker again.

A legacy severity reads as its tier (`findings-ledger.md`). A reviewer finding or an open prior row whose severity is then none of `BLOCK`, `WARN`, `INFO` makes the aggregate return `status: error`.

`--pr-ref`, when passed, is stamped as `pr_ref` (number) onto every finding lacking its own
`pr_ref` (issue #754) — previously accepted by the CLI but silently dropped before reaching the
script's output. Omitted, or a finding that already carries its own `pr_ref`, resolves to
`pr_ref: null` per that finding, never `undefined`.

`--verification-file` (issue #439, § Independent security verification above) is a plain JSON
array of `{finding_id, verdict, evidence}` — the verification spawn's own `verification[]`
output, not a ledger row shape. Present only when the verification spawn ran (§ Independent security
verification step 1); absent for every other review pass, with no behavior change (`applyVerificationDowngrades` is a
no-op on an empty/absent array).

Output schema: `worker-schemas.md` § Review aggregate.

## Docs-only PRs

Orchestrator may perform direct review for docs-only PRs, but must still run `review-aggregate.ts` (with `--direct-review`, § Aggregate invocation) on findings before ledger append.

When the orchestrator performs this direct review (bypassing a `reviewer` spawn), it must apply `reviewer.md` § Docs-Only Execution Mode Compliance's checks itself before running `review-aggregate.ts` — severity `BLOCK` on any check failure. See `reviewer.md` § Docs-Only Execution Mode Compliance for the check definitions; not restated here.

## Suggestion Proportionality Gate

`reviewer.md` § Suggestion Proportionality Gate defines a pre-finalize self-check the reviewer applies to its own draft
suggestions and optional improvements, never to a finding an audit requires, before returning `status: complete`, catching gold-plating (speculative
abstractions, disproportionate remediation complexity) and out-of-diff drift in the reviewer's
own suggestions. Unlike confidence-filtering (above), there is no deterministic script backstop
for this gate — the reviewer is solely responsible for self-applying it. Findings removed solely
for citing out-of-diff code are re-tagged `V-PARETO-02` and reuse the existing
`pareto_candidates` rerouting mechanism defined in § Pareto scoring above, rather than being
dropped.

## Foreign, non-adopted PRs (`V-AUTO-03`)

`V-AUTO-03` (`reviewer.md` § Staged Artifact Carry Audit) is checked against the authoring lane's
campaign state, so the reviewing lane skips it for a PR of another lane that it has not adopted.

**Whose PR it is** takes the linked issue's entry in the reviewing lane's `queue.json`, as
`forge-sync.ts` wrote it, and the PR's head branch. Labels are no evidence: `forge-sync.ts` already
weighed them against leases and claim refs.

1. The entry has a live `adopted` record (`adopted.pr` is this PR): adopted, whatever its notes say.
2. The head is an own campaign branch: own-lane, even when the entry is held. The hold is about the
   issue, and another lane's leftover label is enough to set it. Own means the
   prefix `<lane>/` of the configured lane (`catchup.lane`, or the `--lane` the dispatch names), and
   `claude/` or `blackhole/` when none is configured.
3. The entry is `blocked` with a note that starts with `another lane:` or `open PR:`: foreign and
   non-adopted.
4. Anything else, a missing entry, an empty note or a hold for another reason included: own-lane.
   This fails closed: in doubt the check runs.

**Foreign and non-adopted**: skip `route-artifacts.ts --phase pr`, emit no `V-AUTO-03` finding, and
record why in `verification_legs[]` (`mode: "reasoned"`, quoting the note and the missing
adoption). **Adopted** (`phase-catchup.md` § Adopting another lane's PR, ADR-084): `V-AUTO-03`
applies unwaived, whatever the labels say. **Own-lane**: `V-AUTO-03` remains unwaivable; an absent
route goes through `phase-review.md` § Own-lane PR with no recorded route.

## Revisit condition

Re-introduce a dedicated aggregation agent only if blackhole adopts parallel multi-reviewer swarms (2+ independent reviewers per PR). See ADR-003.
<!-- GENERATED by scripts/build.ts from src/references/review-core.md — do not hand-edit -->
