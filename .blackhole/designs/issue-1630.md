---
type: design
status: proposed
issue: 1630
created: 2026-11-29
last_updated: 2026-11-29
review_trigger: on owner concept approval, or on a change to forge-sync.md § 6.8, pr-dependencies.ts or the ForgeAdapter dependency methods
---

# Design: issue #1630, the queue DAG on the forge, for every campaign

## 1. Problem and owner intent

The issue (owner, 2026-11-26):

> "Today blackhole keeps the dependency DAG (`merge_after`, `depends_on`, slice parent/child via
> "Part of #N") only in `.blackhole/queue.json` and in body prose. People can't see it on the forge,
> and another session can't read it."
>
> "mirror the queue DAG to native dependencies and sub-issues during forge-sync, as a one-way write
> from the queue to the forge. Read native edges back on ingest, so a person can declare a
> dependency in the GitHub UI. Keep `queue.json` the SSOT and stay fail-open when the API is absent."

The owner's note on this run (2026-11-29):

> "more globally, it should be about all campaign, not only this one, that's weird how you miss it,
> maybe blackhole plugin should be better aware"

How I read the note, with evidence:

- The same day the owner ruled (`memory/decisions.md`, 2026-11-29) that blackhole campaigns have
  **no concurrency cap: only dependencies cut the waves**, with a 2.5 GB memory floor as the only
  host guard. #1688 records it under "Asks (all campaigns, every host)". Under that ruling the DAG
  is the only thing that stops two waves from colliding. It has to be complete, and it has to be
  readable by every session and every campaign, not only by the orchestrator holding `queue.json`.
- "Better aware" fits a measured gap in this exact feature. Mirroring was **built** (#1224,
  `scripts/pr-deps-sync.ts`) but **no campaign runs it**:
  - On the monorepo queue, 0 of 1010 entries carry `forge_deps`, the field every applied run writes.
  - Two live entries have both a PR and `depends_on`, so even the shipped scope never ran.
  - Cause: `forge-sync.md:76-78` says "PR dependencies (§ 6.8) stay with the orchestrator". The
    automatic `forge-sync.ts` never calls it, and no script or check notices when the orchestrator
    forgets.
- So the design delivers the mirror as a **plugin behaviour every consumer campaign gets by
  default** (blackhole, the monorepo, Gitea and GitLab consumers). It does not stay a prose step
  that each orchestrator has to remember.

Assumption, stated rather than asked: this reading and the narrower one ("make it generic across
consumers") lead to the same work, so it needs no owner question.

## 2. What exists, and the real delta

Shipped (do not rebuild):

| Piece | Where |
|---|---|
| Two-way mirror for issues with an open PR: three-way merge against `forge_deps.synced`, idempotent, loud on 403 | `scripts/lib/pr-dependencies.ts:78` `planPrDependencies`, `:228` `syncPrDependencies`; CLI `scripts/pr-deps-sync.ts` |
| Native-first read/write, with a PR-body fallback | `scripts/lib/forge-adapter/dependencies.ts:83` / `:96` |
| GitHub native channel over REST (`issues/N/dependencies/blocked_by`) | `scripts/lib/forge-adapter/github.ts:189-220` |
| Gitea native channel | `scripts/lib/forge-adapter/gitea.ts` (~:363) |
| Issue-body `Blocked by #N` write-back for every issue (PR or not) | `forge-sync.md:226-263` § 6.5, `scripts/forge-deps.ts` |
| Body `Part of #N` parsed into `epic_parent` | `scripts/lib/forge-sync.ts:67-70`; `forge-sync.md:224` (not written back) |

Delta, ranked:

1. **D-A (P1, the 80%)**: the mirror never runs. Wire it into the automatic sync.
2. **D-B (P1)**: issues with no PR are skipped (`pr-dependencies.ts:111`, `:244`;
   `DependencyTarget.pr: number` at `forge-adapter/types.ts:138-141`).
   - Monorepo, measured today: 161 live entries, 17 with `depends_on`, **15 of those with no PR**.
   - These are the issues not yet dispatched, so this is exactly where a forge-declared edge has to
     reach the DAG before a wave starts.
   - Today a human's UI edge is read back only after the dependent issue already has a PR, which
     is too late to hold its wave.
3. **D-C (P2)**: sub-issues are not handled at all. 10 live monorepo entries carry `epic_parent`.

## 3. Constraints from the repo

- **REST availability (verified read-only this session and in the investigation).**
  - `GET issues/N/dependencies/blocked_by`, `…/blocking` and `…/sub_issues` return 200 on both
    repos.
  - The **issues list endpoint** returns `issue_dependencies_summary {blocked_by, total_blocked_by, …}`
    and `sub_issues_summary {total, …}` on issue rows, on blackhole (#1688) and on the monorepo
    (#6191-#6197). On PR rows both are `null`. The issue's "speculative until checked" caveat is
    resolved.
- **The 404 trap.** `GET issues/N/parent` answers `HTTP 404 "No parent issue found"` when there is
  no parent, and `isUnavailable` (`forge-adapter/dependencies.ts:124`) reads any 404 as "feature
  absent". The design never calls `…/parent` (see D5), so the trap cannot fire.
- **The only gh spawn site** is `forge-adapter/cli.ts` `runGhApi`/`runGhApiRestJson`, REST only
  (ADR-048, V-FORGE-01). Backend methods go on `ForgeAdapter` (ADR-027) for all three backends.
- **Single writer.** The queue is written through `--out …tmp` plus the state-write-guard
  (`blackhole-state.md`). No new path writes live `queue.json`.
- **Stack first (owner rule)**, `forge-sync.md:351-366`:
  - A single open-PR dependency is expressed by the base branch, not by a native edge.
  - A PR-less issue has no base branch, so its unmet same-repo dependencies are native edges until
    it gets a PR. The existing interim-edge rule then takes over unchanged.
- **Cross-repo edges are body-only (owner ruling)**, `forge-sync.md:280`. They stay out of scope
  unless the owner rules otherwise (Q2).
- **`merge_after` is a merge-time hold**, not a start blocker, and is "not forge-synced
  (queue.json-only for v1)" (`queue-dag.md:71`). Mirroring it as "blocked by" would tell humans and
  other sessions that start-ready work is blocked.
- **Satisfied dependencies** (merged or closed) stay in `depends_on` and are not mirrored
  (`pr-dependencies.ts:67` `SATISFIED`). Keep that.

## 4. Options

### Option A: extend the shipped mirror and run it automatically (recommended)

- `forge-sync.ts` runs the dependency mirror as its last step for every live queue issue, PR or not,
  in the same guarded queue write.
- PR-less issues are **native-only**. Where the forge has no native channel (GitLab issues, a 404
  feature), the § 6.5 issue-body line that already exists is the representation, so nothing new is
  written.
- Reads are gated by the list summaries.
- Sub-issues are added as an adapter capability that reports `native: false` on Gitea and GitLab.
- Consequences:
  - Positive:
    - Every consumer campaign gets it with no orchestrator step.
    - It reuses the planner, the three-way merge and the loud-failure rules.
    - One semantics for an edge whether or not a PR exists.
  - Negative:
    - `forge-sync.ts` gains forge writes. Today it only reads the forge and writes the queue.
    - About 30 more REST calls per sync (section 5).
    - A new failure surface on the hot path, contained by D6.

### Option B: a one-way write, queue to forge, for PR-less issues

- Write native edges for PR-less issues and never read them back. Keep the two-way path only for
  PR-bearing issues.
- **Strongest case for B.** The issue literally says "one-way write from the queue to the forge".
  - With no read-back there is no merge state and no resurrection risk (D4).
  - The forge can never change scheduling, which is the safest stance under the no-cap ruling.
  - Smaller diff.
- Dismissed because:
  - The same issue asks to "read native edges back on ingest, so a person can declare a dependency
    in the GitHub UI". Read-back for PR-less issues is exactly where that matters (D-B).
  - One edge kind would carry two semantics, depending on whether a PR exists yet.
  - A human removing an edge in the UI would see it come back every sync.

### Option C: do nothing beyond docs, and close #1630 as mostly done

- Correct the issue's premise, document the § 6.5 body lines as the forge view of PR-less edges, and
  close.
- **Strongest case for C.**
  - Humans can already see PR-less edges as `Blocked by #N` body lines.
  - The dispatcher reads `queue.json`, not the forge.
  - The issue is P4 (gain 3, effort 5).
  - Every extra REST write on the sync path is a new way for a turn to go wrong.
- Dismissed because:
  - Body prose is not machine-readable for another session, the Cursor lane or a peer campaign:
    there is no `is:blocked` filter, no sidebar, and no `issue_dependencies_summary`.
  - The no-cap ruling turns the DAG from a convenience into the only collision guard.
  - The real finding (D-A, the shipped mirror never runs) stays unfixed under C.

Not considered further: a GraphQL or Projects-based mirror. It is ruled out by ADR-048 (REST only,
so cloud sessions without GraphQL still work).

## 5. Recommendation: Option A, in two slices

Confidence: medium-high. Reversibility: easy, because the forge edges are additive and one sync with
the step removed stops all writes.

**Slice 1: blocked-by for every live issue, run automatically (D-A + D-B).**

- **D1. Run it automatically.**
  - `forge-sync.ts` calls `syncPrDependencies` (generalised) after the queue merge, inside the same
    re-read-and-write.
  - `auto_sync: false` skips it.
  - No new config key (YAGNI).
  - Replace the "stay with the orchestrator" clause at `forge-sync.md:76-78` for § 6.8.
- **D2. Issue-only target.**
  - `DependencyTarget.pr` becomes `number | null`.
  - With `pr: null`, `readDependencies` and `writeDependencies` skip the PR-body channel.
  - The planner drops body-only refs (cross-repo, unresolved) for a PR-less issue, because those
    are already owned by the issue body (§ 6.7).
  - Lift the `isOpenPr` skip at `pr-dependencies.ts:111` and `:244`.
  - No restack row without a PR.
- **D3. Summary-gated reads (GitHub).** Read an issue's edges only if one of these holds:
  - `issue_dependencies_summary.total_blocked_by > 0`;
  - its queue entry has unmet `depends_on`;
  - `forge_deps.synced` is non-empty.

  Rules:
  - A summary of 0 *is* the forge view (empty), so no GET is needed.
  - Estimate for the monorepo: from about 160 GETs down to about 20-30 per sync, against
    5000 per hour.
  - Gitea has no summary, so it reads every live entry that has queue edges or a synced baseline.
    Document that UI-only edges on other Gitea issues are not seen.
- **D4. One forge representation per edge: chain the § 6.5 write-back.**
  - When the mirror drops an edge from `depends_on` (forge-removed since the last sync), the same
    pass runs `mergeDependsIntoBody` for that issue.
  - Otherwise the body line survives, `forge-sync.ts:151` unions it back into `depends_on` on the
    next sync, and the mirror pushes the native edge again (resurrection).
  - This is a latent bug in the shipped PR path too, hidden because the mirror never ran.
  - § 6.5 already removes lines for numbers no longer in `depends_on`, so this adds no new kind of
    author-text edit.
- **D6. Fail-open on the sync, loud per issue.**
  - Errors from mirror reads and writes (403, 422 cycle refusal, rate limit) become per-issue error
    lines on stderr and on the status page.
  - They never fail ingest: the queue merge still lands, with that issue's `forge_deps` unchanged so
    the next sync retries.
  - A 403 is never treated as "feature absent" (the existing rule).
- **D7. `merge_after` is not mirrored** (decision, section 3). Record it in the ADR.

**Slice 2: sub-issues (D-C), only if Q1 says now.**

- **D5. Parent capability on the adapter.**
  - Add `getChildren(parent)` and `setParent(child, parent | null)`, each returning
    `{native: boolean, …}`, matching `getDependencies`.
  - GitHub, REST:
    - `GET issues/{p}/sub_issues`;
    - `POST issues/{p}/sub_issues {sub_issue_id}`, using the child's global `id` from the issue list
      row, so no extra GET;
    - `DELETE issues/{p}/sub_issue {sub_issue_id}`.
  - Gitea and GitLab: `native: false`, no writes. `Part of #N` in the body stays the representation.
  - **Read-back from the parent side only.** List children for issues whose
    `sub_issues_summary.total > 0`, and derive child to parent from those lists. Never call
    `…/parent`, which avoids the 404 trap.
  - **Never pass `replace_parent: true`.** A child whose forge parent differs from `epic_parent` is a
    reported conflict, not a forced move.
  - **Baseline.** Add `forge_deps.parent: number | null` (an extension of the existing object, not
    a new field) for the three-way merge on one value.
    - A UI-set parent fills `epic_parent` when the body has no `Part of` line.
    - A UI-removed parent clears it only when `forge_deps.parent` had it.

**Tests (TDD, injected channels).** `NativeDependencyChannel` is already a seam. Add one for
children. Cases:

- a PR-less issue is planned and written native-only;
- the body channel is never touched when `pr: null`;
- a summary of 0 means no GET;
- a forge-removed edge also removes the body line (D4);
- a 403 is a per-issue error while the queue merge still lands (D6);
- a conflicting parent is reported, never replaced (D5).

Files:

- `scripts/pr-deps-sync.test.ts`;
- `scripts/lib/__tests__/`;
- `forge-adapter/dependencies.test.ts`;
- `github.test.ts`, `gitea.test.ts`, `gitlab.test.ts` (the `native: false` path).

**Docs in the same PR (V-DOC-04).**

- `forge-sync.md`:
  - § 6.8 and § "PR dependencies on the forge": every live issue, not only PRs;
  - `:76-78`: who runs it;
  - `:224`: `Part of` is mirrored when slice 2 lands.
- `queue-dag.md:69`: `forge_deps` now covers PR-less issues, plus `parent`.
- `status-page.md:270`: wording, if the per-issue mirror errors are shown.
- The ADR (section 7).
- Rebuild `skills/blackhole/references/*` from `src/` with `bun run build`, run twice with no diff.

**Validation before full commitment (one 15-minute spike, needs forge writes, done at plan or carry
time, not here):**

1. On two throwaway issues in the blackhole repo, POST a `blocked_by` edge and a sub-issue.
2. Read back both summaries.
3. Capture the exact 422 shape for a cycle and for a second parent.
4. Close both issues.

## 6. Story Impact

None. Blackhole has no `documentation/user-stories/` catalog. This is campaign tooling, not invest
or voyage app behaviour, so no monorepo `US-XX-NN` is edited, retired or added. PR trailer:
`Story: none`.

## 7. ADR

**Yes: one new ADR.**

No ADR records the #1224 mirror (no ADR mentions `pr-deps-sync`, `getDependencies` or
`blocked_by`). This work decides four things that outlive the code:

- the mirror runs inside the automatic sync;
- one forge representation per edge (D4);
- the optional parent capability on the ADR-027 interface;
- `merge_after` stays unmirrored.

It amends ADR-027's interface table by pointer.

Number:

- Highest on `origin/main`: ADR-065.
- ADR-062 and ADR-066 to ADR-070 are each referenced by an unmerged branch, a local plan or design,
  or tracked text (`.blackhole/designs/issue-1534.md:93`, `issue-1640.md:129`, `issue-1404.md:216`,
  a doc-health fixture).
- **ADR-071 is the first number with no reference.**
- Not claimed here. Re-check with V-ADR-05 and claim it on the issue at carry.

## 8. Open questions for the owner (only ones that change the work)

- **Q1. Sub-issues now or later?**
  - Recommended: slice 1 now, slice 2 as a follow-up issue.
  - Slice 1 is what the no-cap ruling needs: blockers decide waves, parents do not.
  - Slice 2 gives epic progress bars on GitHub, needs a third adapter method on three backends, and
    roughly doubles the test surface.
- **Q2. Cross-repo edges, if GitHub accepts them natively?**
  - The native list already parses cross-repo rows (`github.ts` reads `repository_url`), and the
    POST takes a global id. Cross-repo edges may therefore work, which would let the monorepo and
    blackhole campaigns see each other's blockers natively.
  - Your ruling at `forge-sync.md:280` keeps cross-repo edges body-only.
  - Recommended: keep your ruling. Verify cross-repo support in the spike and report it, but do not
    mirror cross-repo edges natively without a new ruling.

## 9. Risks

| Risk | Mitigation |
|---|---|
| A forge write on every turn's hot path breaks a sync | D6: per-issue errors, the queue merge still lands, `forge_deps` is unchanged so the next sync retries |
| Resurrection of a UI-removed edge through the body line | D4 chained write-back, plus a test |
| Rate limit on large queues | D3 summary gate; one list call already carries the summaries |
| GitHub refuses a cyclic edge (422) | Reported per issue; `queue-coherence.check.ts` already flags cycles |
| The first run has no baseline | `merge3` takes the union, so the first sync only adds (`pr-dependencies.ts` `merge3`) |
| Human edges outside the queue get deleted | The three-way merge only drops edges that were in `synced` |

## 10. Concept card

1. #1630 is half-built: #1224 mirrors PR issues' blockers, but no campaign runs it (0 of 1010 monorepo entries have `forge_deps`) and PR-less issues (15 of 17 live edges) are skipped.
2. Proposal: the automatic forge-sync runs the mirror for every live issue in every consumer campaign. It is native-only, gated by the list summaries, and fail-open per issue; `merge_after` is not mirrored.
3. Sub-issues (`Part of #N` mirrored as GitHub sub-issues) come as a second slice if you want them now; one new ADR (ADR-071, first free number) records the decision.
