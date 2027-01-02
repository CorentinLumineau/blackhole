# Phase 4 — Review

Binding: [review-core.md](review-core.md), [reviewer-schemas.md](reviewer-schemas.md), [worker-schemas.md](worker-schemas.md).

## Checklist

```
- [ ] queue.json: phase review
- [ ] Re-entry after a fix-round push → stack re-check first (phase-loop.md Step 0.4), then request review
- [ ] After a stacked-child recovery → read `review_carry` (merge-gate.md § 7): `true` carries the prior review verdict to the recovered head with no reviewer spawn and `notes: review-carried:<old sha>-><new sha>`; `false` runs this phase in full
- [ ] Spawn reviewer to perform PR audit
- [ ] Entry with an `initiative`: end every reviewer prompt with that initiative's brief → phase-plan.md § Initiative milestone claim
- [ ] Route check: read route.security_review_required (+ confidence gate) → enrich reviewer prompt with security-mode audit (see review-core.md § Security-mode review)
- [ ] Primary reviewer returned 1+ non-pre-existing `BLOCK` findings → stamp each with a temporary `id` and dispatch a second, independent `reviewer` instance in verification mode at `standard` tier (see review-core.md § Independent security verification, issue #439); pass its `verification[]` output to review-aggregate.ts via `--verification-file`
- [ ] Route check: read route.plan_mode → scope plan-conformance audit to quick/full; skip → compensating no-API-surface check (see review-core.md § Skip-PR compensating control)
- [ ] Recheck check: read recheck-mode trigger (review_iteration >= 1, no new touch-paths, no new BLOCK surface — see review-core.md § Recheck mode) → when satisfied, dispatch reviewer in recheck mode against the fix commits only, instead of a full-diff audit
- [ ] Security-mode PR → confirm merge-gate validator (V-SEC-08) before LGTM
- [ ] Build the audit context with `scripts/audit-context.ts` (review-core.md § Aggregate invocation), then run scripts/review-aggregate.ts on reviewer JSON, passing `--audit-context-file <audit-context.json>` (required; add `--direct-review` only for a docs-only direct review, which the script refuses unless the diff is docs-only and no other module trigger holds), `--review-iteration <queue review_iteration>`, `--reviewer-agent <agent type spawned>`, `--base-ref <PR base branch> --repo-dir <PR worktree> --head <PR head>` (ADR-134 slop citation check; the branch commits' `V-GITATTR-01` scan), `--pr-body-file <PR description>` on every PR (`V-GITATTR-01` scan; on a batch PR also the member set), (when verification ran) `--verification-file`, and on a batch PR (two or more `Closes`) `--plan-file` and `--group-members` (see review-core.md § Aggregate invocation)
- [ ] Author-closed finding (`wrong`, `intentional`, `not-worth`): cleared only by a later independent `recheck[]` entry (review-core.md § Aggregate invocation; merge-gate.md § Review independence)
- [ ] Aggregate output → `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-review.ts --campaign-dir <abs .blackhole> --issue <N> --pr <P> --head <the --head value> --aggregate-file <aggregate.json> [--reviewer-file <reviewer.json>] --reviewer-agent <agent type spawned> --comment-file <abs comment.md>` (ADR-003; `review-aggregate.ts` stays a pure printer). For `approved`, `changes_requested` and `rethink` (never `error`, which it refuses with both files untouched) it appends the findings to the ledger (phase: review) and writes `last_review: {status, head_sha, at}` on the queue entry next to `review_iteration`, and on every other open entry with this `pr`, so one call with any issue of the PR is enough; that is how a repo with no `ai-review:*` labels plans its fix-round (queue-dag.md § Per-issue fields), and without it an approved PR keeps the `review` drain step
  - [ ] It printed `recorded: true` → post that file once, unedited: `gh pr comment <P> --body-file <abs comment.md>` (another forge or no CLI: forge-channels.md). Its first line names the reviewed head for a session without this campaign's state. On a failed post, retry with the same file: a repeated record writes none
  - [ ] Issue #485: the script transitions any prior ledger row named `fixed` in the reviewer file's `recheck[]` to `status: resolved` (with `reviewer_agent` and `head`) before appending (findings-ledger.md § Status transitions), so the write-time dedup check (findings-ledger.md § Write protocol step 3) never silently absorbs the new, distinct finding sharing that row's key
  - [ ] Issue #485: if `unresolved_recheck` (worker-schemas.md § Review aggregate) is non-empty, do not silently proceed as a normal changes_requested iteration — surface it to the coordinator via the existing blocked-iteration/escalation path (review-core.md § Review convergence)
- [ ] V-ADA-01/V-ADA-05 findings: `record-review.ts` dedups by (vcode, file) ignoring issue_ref — it skips the append if an open/deferred row already exists for that (vcode, file) under any issue_ref (see findings-ledger.md).
- [ ] BLOCK → `record-review.ts` increments review_iteration; back to phase implement (see review-core.md § Review convergence); the fix round continues the warm implementer when `orchestrator-delegation.md` § Fix-round continuation (SendMessage) holds
- [ ] The fix changed only the PR body → `scripts/settle-review.ts --answer body-fixed` (review-core.md § Settling a verdict on the same head), then review again
- [ ] Round limit reached → `rethink` verdict, escalate to coordinator (`AskQuestion`, review-iteration
  escalation gate class per `clarify-gates.md` § Gate Content Contract (R-003)): What — the
  PR/issue and its open BLOCK findings; Why — the round limit in review-core.md § Review convergence;
  Evidence — the finding ids still open, from the ledger; Options — re-plan / accept and defer /
  manual fix, each with its consequence. Record the answer with `scripts/settle-review.ts` (`replan` / `accept` / `manual-fix`).
- [ ] WARN → fix in PR OR defer (file issue + ledger deferred_to_issue)
- [ ] Docs-only PR (determined by `reviewer.md` § Docs-Only Execution Mode Compliance's plan-first detection — file-extension match is a no-plan fallback only, not restated here) → orchestrator direct review, still run review-aggregate.ts with `--direct-review`
- [ ] LGTM (aggregate lgtm: true) → proceed to phase loop (merge); review durable artifact promotion runs at merge step 2.5 (`phase-loop.md`, `implementer.md` § Promote Review Artifact) — not during this phase
- [ ] Write campaign-checkpoint.md per checkpoint-protocol.md
```

## Review pipeline

1. **Reviewer** — spawn `reviewer` with PR diff, plan Touch-Paths, V-code checklist.
2. **Aggregate** — orchestrator runs `scripts/review-aggregate.ts` with reviewer JSON + issue/PR context.
3. **Orchestrator** — append aggregate `findings` to ledger; route by `lgtm` and convergence rules.

## Own-lane PR with no recorded route

`drainStep` returns the worker step `router` for an own open PR whose queue entry has no `route`, ahead of `review` and the merge gate (`route-artifacts.ts --phase pr` exits 1 on `V-AUTO-03: no route recorded`, unwaivable, and a review spawned first lacks `security_review_required` / `plan_mode`). Recovery:

1. Count the spawn first: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-route.ts attempt --campaign-dir <abs .blackhole> --issue <N>` (counter and park semantics: `queue-dag.md` § `route` row).
2. Spawn `router` at the `adoption` checkpoint with `gh pr diff <P> --name-only` as evidence.
3. Record the return: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-route.ts --campaign-dir <abs .blackhole> --issue <N> --route-file <path>` (the queue entry then carries `route`).
4. Any park or thinking flag (`needs_split`, `needs_clarification`, `needs_design` (set, or design confidence below 70), `needs_brainstorm`, `needs_research`, `needs_investigation`, `needs_analysis`) parks the entry through `askOrPark()` (`awaiting-owner-on-return`) instead of reviewing. After the owner's answer, repeat steps 2 and 3 with that answer as evidence: only the new route clears the flag, or raises the design confidence.
5. Otherwise the next `drainStep` falls through to `review`.

## Reviewer prompt must include

- PR number + diff summary
- Dispatch mode (`full` / `security-mode` / `recheck` / `verification`) plus that mode's inputs — V-code checklist scope, PR diff scope, Touch-Paths baseline, findings input, attack-signature scan — per `review-core.md` § Reviewer prompt requirements (per-mode table; not restated here)
- Implementer return: the `<implementer-return>` block (`review-core.md` § Reviewer prompt requirements), in `full` and `security-mode`
- Model: use the designated worker agent (`reviewer`)
- Output format: `reviewer-schemas.md` reviewer contract
- Route check: when the recheck-mode trigger is satisfied, see `review-core.md` § Recheck mode for the exact trigger conditions and scoped-audit mechanism (not restated here)
- No-Checkout Rule: tell the reviewer to read the PR head via `gh pr diff` / `gh api` / `git show <sha>:<path>` / a throwaway checkout from `scripts/review-worktree.ts`, which runs no hook of the PR, never `git checkout`/`git switch`/`restore`/`reset`/`clean`/`stash` (`reviewer.md` § No-Checkout Rule)

## Audit Checklist Extensions

- **PR Linkage (`V-GIT-01`)**: Reviewer/Orchestrator must confirm the PR description contains `Closes #N` or `Fixes #N`; a PR delivering a docs-only, CI/infra or epic slice that must leave its parent open may use `Part of #N` or `Follows #N` instead, with the parent named.
- **Live QA (`V-QA-LIVE-01`)**: when the issue's acceptance criteria name a deployed or running surface, the PR's `## Proof` section must record functional QA evidence from that surface, or state why none was possible; the reviewer checks it (`audits/33-runtime-proof-audit.md`) and cannot exercise the surface itself.
- **Plan Compliance (`V-SCOPE-02`, `V-API-01`)**: Audit for Touch-Paths and API/Schema contract drift against the Plan.
- **Anti-Slop Audit**: Explicitly check for AI-generated code slop:
  - `V-KISS-03` (Empty scaffolding/no-op functions)
  - `V-YAGNI-03` (Single-consumer abstractions)
  - `V-DRY-04` (Template copy-paste renames)
  - `V-UX-09` / `V-UX-10` (the slop test: values with no declared token, filler UI copy; `reviewer.md` § Static UX Checks)
- **Improvement Loop Audit**: when the PR adds lines under `.blackhole/metrics/`, `improvement-loop-verify.ts` must exit 0 for its base and head (`improvement-loop.md` § Verifier); a non-zero exit is a BLOCK. Then judge what its text rules cannot see: a kept change that moves the number without improving the code.
- **Improvement Discoveries**: Audit the code for UX/UI polish, performance gains, test coverage gaps, and styling best practices. Log them as WARN findings with detailed summaries. Do not demand resolving them in the current PR (prevents `V-SCOPE-02` scope creep); the orchestrator will file them as new GitHub issues.
- **Docs Currency (`V-DOCSYNC-01`)**: Reviewer must confirm any public-API/schema/config-surface change (`reviewer.md` § 5-Field Contract & Plan Compliance's `V-API-01` surface) ships with a same-PR documentation update (`**/*.md`, `documentation/**`, or inline docstring); missing update is `BLOCK`.
- **Companion-File Audit (`V-ADA-01/02/03/05/06/07`)**: Reviewer must confirm ARCHITECTURE.md, decisions/INDEX.md currency, AGENTS.md, and conditional DESIGN.md per `reviewer.md` § Companion-File Audit; gated by `docs_governance.enabled`. All WARN.
- **Visual Evidence Audit (`V-VIS-01/02`, `V-PROOF-01`)**: Reviewer must confirm `visual_evidence[]` presence/declaration on UI-affecting PRs per `reviewer.md` § Visual Evidence Audit; gated by `display_targets`. `V-PROOF-01` (BLOCK, `reviewer.md` § Runtime Proof Audit) is ungated: a user-visible change needs a `## Proof` PR-body section.
- **Staged Artifact Carry Audit (`V-AUTO-02`, BLOCK)**: Reviewer must independently diff the issue's staged manifest against what the PR actually carried per `reviewer.md` § Staged Artifact Carry Audit; gated by `docs_governance.enabled`. `V-AUTO-03` (BLOCK) runs the same audit module's `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/route-artifacts.ts --issue <N> --campaign-dir <abs .blackhole> --phase pr` check on own and adopted PRs (`review-core.md` § Foreign, non-adopted PRs) against the PR's changed-files list (`gh pr diff <P> --name-only`, one path per line; a unified diff exits 2).

## Gating

See [review-core.md](review-core.md) for severity mapping, LGTM definition, and convergence rules.

| Severity | Action |
|----------|--------|
| BLOCK | Must fix before merge; re-run review after fix |
| WARN | Fix in PR, or document in PR body + ledger defer with filed issue |
| INFO | Optional fix; ledger row optional |

Never merge on a direct commit to main (`V-BRANCH-02`) or if force-pushing occurred (`V-BRANCH-01`).
Never merge on errored review — empty findings from failed agent is not LGTM.

CI's green signal already covers the full `bun test` suite (`verify.yml`'s "Run test suite"
step, issue #747) — reviewers may keep citing CI instead of running tests locally.

## Ledger before turn end

All aggregate findings appended to `findings-ledger.json` with `pr_ref` set.
Unresolved BLOCK rows stay `status: open`.

## Phase label

On reviewer spawn, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/phase-label.ts --set review --issue <N> --pr <P> [--wave <W> --run-id <id> --lane <lane>]` (`forge-sync.md` § Phase labels).
<!-- GENERATED by scripts/build.ts from src/references/phase-review.md — do not hand-edit -->
