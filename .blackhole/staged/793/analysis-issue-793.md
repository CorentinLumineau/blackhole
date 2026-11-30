---
type: analysis
status: current
review_trigger: "on file change"
created: 2026-09-04
last_updated: 2026-09-04
related: []
---

## Conventions Catalog

| Pattern | Source | Usage count |
|---|---|---|
| `git worktree add --no-track <scratchpad>/wt-<issue> -b blackhole/issue-<issue> origin/main` | `src/references/phase-implement.md:10` (added Jul 4 2026, `--no-track` added issue #516, Aug 10 2026) | 1 canonical worktree-creation call site; the sole place a campaign branch's start commit is pinned |
| `gh pr view <n> --json mergeStateStatus,mergeable` (Step 0.5 conflict preflight) | `src/references/phase-loop.md:58`, `src/references/merge-conflict-protocol.md` | 1 call site — precedent for adding a sibling `--json baseRefName` read at the same point |
| `gh pr view <n> --json state,mergedAt` (drift reconciliation) | `src/references/merge-gate.md:187` (§3) | 1 call site — same tool, different field, same "read a `gh pr view` field before trusting queue state" idiom |
| Additive optional per-issue `queue.json` field (`merge_hold`, `merge_after`, `merged_by`, `rulings_checked_at`) | `src/references/queue-dag.md:47-70` (Field rules table) | 4 existing precedents — every prior extension to merge/scheduling semantics since ADR-005 has been an additive optional field, never a `status`/`phase` enum change |
| Bounded background poll (interval + cap, then reclassify) | `src/references/merge-gate.md:26-46` (§ CI-wait poller contract: 60s interval, 20 min cap, then `orchestrator-runtime.md` § Error Classification) | 1 call site — direct precedent shape for bounding a post-merge base-branch verification retry (remedy (c)) |
| `gh pr create` (PR opening) | `src/agents/implementer.md:129` (referenced only — "the initial `gh pr create`"), no reference file shows the literal invocation with flags | 0 documented invocations with an explicit `--base`; PR base is left to `gh`'s default (repo default branch, `main`) |

No touch_paths were declared on this issue (`touch_paths: []` in `queue.json`), so the catalog above is comprehensive rather than filtered to a declared set — every integration touchpoint the issue's own text names was searched directly.

## Architecture Coherence

**Router's three open design questions, assessed:**

1. **Stacked-merge opt-in expression** — coherent with existing conventions. `queue.json` per-issue fields have four precedents for exactly this shape (additive optional field, `merge-gate.md`'s `mergeEligible()` as sole consumer): `merge_hold`, `merge_after`, `merged_by`, `rulings_checked_at`. A `stacked_merge_base: string | null` (or similarly named) field on the issue, checked at the same point Step 0.5 already runs `gh pr view --json mergeStateStatus,mergeable`, is a drop-in fifth instance of the pattern — not a new mechanism. `gh pr view --json baseRefName` returns exactly the value needed to compare against either `config.target_branch` (currently `"main"`) or the declared opt-in value.

2. **`queue.json` `status: merged` semantics** — confirmed base-agnostic today. The Field rules table (`queue-dag.md:60`) defines `status: merged` as a bare scheduling-state enum value with no accompanying "landed where" data; `merged_by` (the one adjacent field) records *who* merged (`"blackhole"` | absent), never *onto what branch*. This matches the issue's own claim exactly ("`status: merged` currently cannot distinguish 'on the base ref' from 'merged somewhere'"). The additive-field precedent above argues for recording the landed branch as a new field (e.g. `merged_into: string`) alongside `merged_by`, rather than overloading `status` with a new enum value — the latter would ripple through every `status not in [...]` comparison already spread across `merge-gate.md`, `queue-dag.md`, and `phase-loop.md` (at least 6 call sites reference the `status` enum by name).

3. **Post-merge verification retry/timeout bound** — this is *not* a currently-codified protocol step at all, which is the more fundamental finding than "how to bound it." The incident report's own text describes an ad hoc check the orchestrator improvised (`git log <base> --grep=#<PR>`) — nothing in `phase-loop.md`'s Merge protocol (steps 0-5, read in full) or `merge-gate.md` specifies a post-merge base-branch verification step today. Step 4.5 (`phase-loop.md:132`, issue #792) refreshes the main clone's freshness after merge but never asserts *which* branch received the merged commit. The `merge-gate.md` § CI-wait poller contract (interval 60s / cap 20 min, then reclassify) is the directly citable shape for bounding a new retry once the verification step itself is specified — but specifying the step is the prerequisite; bounding it is the easy second half. These two are coupled exactly as flagged: a plan cannot bound a retry loop that doesn't exist yet as a named protocol step.

**Does the issue's expected diff sit consistently with existing module boundaries?** Yes, cleanly. `merge-gate.md`'s own charter statement (line 3-8) is explicit: eligibility/precondition logic lives there, "no merge mechanics" — those stay in `phase-loop.md`. A new pre-merge base-branch assertion is a precondition (`merge-gate.md`, new §7 alongside the existing numbered sections, consulted from `phase-loop.md`'s Step 0.5/0.6 pattern as a new discrete step — e.g. Step 0.7), and a new post-merge verification is a merge mechanic (`phase-loop.md`, extending step 4 or inserting a step 4.6 alongside the existing step 4.5 precedent). No new file, no new module, no third location competing for this responsibility — the two-file split the codebase already enforces for every other merge-gate concern (C1 pipeline verdict / C2 conflict / C3 CI green all follow this exact split) accommodates a fourth precondition without strain.

## Root-cause / reachability finding (feeds Architecture Coherence, not a separate section per schema, but load-bearing for the design track)

**The stacked-PR scenario is not hypothetical for this repository — it already happened, twice, in this exact repo's own history**, contradicting a "practically unreachable given the origin/main worktree convention" hypothesis:

- Exhaustive scan of all 418 PRs (`gh pr list --state all`, not the truncated 300-row sample) found exactly 3 non-`main`-base PRs, all `MERGED`, all merged within a 3-minute window on 2026-07-26T13:28-13:31Z, all using the campaign's own `blackhole/issue-N` branch-naming convention:
  - PR #342 (`blackhole/issue-323` → base `blackhole/issue-327`)
  - PR #340 (`blackhole/issue-327` → base `blackhole/issue-320`)
  - PR #338 (`blackhole/issue-324` → base `blackhole/issue-321`)
- Tracing PR #342 → #340 → #339 (`blackhole/issue-320` → base `main`, merged 13:43:19Z) confirms a real 3-level stacked chain landed into `main` in sequence — exactly the scenario issue #793 describes, not a constructed hypothetical.
- PR #338's chain is messier evidence of the exact symptom: it merged `blackhole/issue-324` onto `blackhole/issue-321` (never reaching `main` directly), and a *separate* PR #343 later (14:08:25Z, ~37 minutes after) merged a differently-named branch `blackhole/issue-324-rebased` directly into `main` — consistent with a human discovering the stack had landed somewhere other than intended and manually re-doing the work as a rebase, the same recovery pattern the issue's incident narrative describes ("A worker challenging an unrelated premise surfaced the real cause later").
- These issues (#320, #321, #323, #324, #327) are all titled `[Rearchitect ...]`, i.e. this was an `x-rearchitect`-driven refactor wave, not the fully-autonomous blackhole orchestrator's normal one-PR-per-issue flow — but critically, it used the identical `blackhole/issue-N` branch convention and ran in this same repository.
- **Reachability mechanism, confirmed by code reading**: `git worktree add --no-track ... origin/main` (in force since 2026-07-04, i.e. *before* the July 26 incident — the origin/main convention did not prevent it) only pins a branch's **start commit**. It has no bearing on what base a PR opened from that branch declares on the forge. `gh pr create` accepts an independent `--base <branch>` flag; no reference file in `src/references/` or `src/agents/implementer.md` shows the literal PR-creation invocation with an explicit `--base main`, so today's protection is entirely implicit: `gh pr create`'s own default (the repo's default branch) is currently `main`, and nothing asserts that default was actually used. **The risk is real and already-observed, and the origin/main worktree convention is not the mitigation the router's question implied it might be** — it constrains branch ancestry, not PR base declaration, and the two are independent knobs.

## Performance Baselines

Not applicable — this issue is a protocol-safety/data-integrity concern (git-merge target correctness), not a performance-sensitive code path. No measurable latency/throughput/query-count baseline exists for `gh pr view`/`gh pr merge` call overhead that would usefully ground this design's risk framing; omitted per the sub-mode's own instruction not to fabricate a number.

## Summary for the design track

- Remedy (a) — opt-in field — is mechanically straightforward and has four direct precedents; `gh pr view --json baseRefName` supplies exactly the needed check.
- Remedy (b) — `queue.json` semantics — confirmed `status: merged` is base-agnostic today; an additive `merged_into`-style field (not a `status` enum change) is the pattern-consistent fix, avoiding ripple into ~6 existing `status` comparison sites.
- Remedy (c) — bounded post-merge retry — is coupled to first codifying the post-merge verification step at all (it does not exist in `phase-loop.md` today); once codified, the CI-wait poller contract's interval/cap/reclassify shape is a direct template.
- The underlying risk is confirmed non-hypothetical: a 3-level stacked-PR chain plus at least one confused/recovered stacked merge already occurred in this repository's own history (2026-07-26, rearchitect wave), independently of whether blackhole's fully-autonomous orchestrator or a human-driven session created the branches — both used the same branch convention this campaign uses today.
