---
issue: "#1404"
kind: concept-design
created: 2026-11-29
base_commit: 9ddde441
supersedes_plan: .blackhole/plans/issue-1404.md (scope too narrow per owner comment; re-plan after approval)
---

# Concept design: #1404, doc status vocabulary and lifecycle transitions (blackhole side)

## 1. Problem and owner intent

`status` in `documentation/` carries no information. Three writers produce values outside the
`current | deprecated | archived` enum, and no code ever moves a doc out of `current` once its
work is done.

Owner, relayed for this run (binding):

> "more globally, it should be about all campaign, not only this one, that's weird how you miss
> it, maybe blackhole plugin should be better aware"

Reading: the fix must not be scoped to what this campaign carries. It has to cover every campaign
blackhole runs (every consumer repo, every repo in `campaign.repos[]`), whoever wrote the doc
(blackhole carry, mercure skills, Cursor, a human). Blackhole itself should notice lifecycle debt
on its own instead of waiting for an audit. That rules out the existing plan
`.blackhole/plans/issue-1404.md`, which normalizes only carried docs and lists plan closure as
"no owner yet, follow-up".

What the issue asks for: map `draft` to `current` at creation, map `final` to `current` on
conclusion with the conclusion kept in a separate `outcome:` key, and give transitions an owner
(blackhole closes a plan when its issue closes or merges, audit gap G-07).

### Measured reality (both live campaigns, first `status:` line per file)

| Repo | current | accepted | draft | final | archived | deprecated | other |
|---|---|---|---|---|---|---|---|
| monorepo (invest) | 601 | 46 | 23 | 13 | 23 | 14 | proposed 13, superseded 10, superseded-in-part 1, done 1, actioned 1 |
| blackhole | 284 | 53 | 7 | 1 | 4 | 1 | superseded 11 |

- monorepo has 286 `type: plan` docs with `status: current`; blackhole has 149. Most belong to
  closed issues. Example: `documentation/plans/plan-nightly-e2e-green.md` is `status: current`,
  and #4047 is closed.
- New docs still leak today. `documentation/plans/plan-with-pass-set-empty-env-files-bash-3-2.md`
  (monorepo, 2026-11-29) is `status: draft` with `review_trigger: on issue-close #6183`. #6183 is
  CLOSED and its fix (#6184) is on main.
- Only 4 monorepo plans use the strict `on issue-close #N` trigger. 66 name an issue in free
  text, 19 carry an `issue:` key, and about 212 name the issue only in the H1
  (`# Plan - Issue #N`). A closure sweep that trusts only the strict grammar would miss nearly
  all of them.

## 2. Constraints from the repo

| # | Constraint | Source |
|---|---|---|
| C1 | General-doc enum is `current \| deprecated \| archived`; `template` is the only scoped exception | `src/references/doc-governance.md:39`, `:69-79` |
| C2 | ADRs use their own enum `{accepted, superseded, deprecated}`, enforced separately; mercure's is `{proposed, accepted, rejected, superseded, deprecated}` | `doc-governance.md` § ADR Status Enum (~`:96`); `scripts/checks/adr-status.check.ts:11`; mercure `rules/mercure-doc-governance.md` ADR exception |
| C3 | V-DOC-GOV-02 checks only that `status` is present, never its value | `scripts/checks/doc-health.check.ts:41-58` |
| C4 | Every code path that writes status writes `current` and nothing else | `scripts/lib/carry-staged-artifacts.ts:160`; `scripts/lib/promote-review-artifact.ts:164`; `src/agents/planner.md:122`; `src/agents/investigator.md:114,147` |
| C5 | The planner already writes `review_trigger: on issue-close #N` for issue-obliged plans, and the plan lands in the PR that closes #N | `src/agents/planner.md:127`; `src/references/gates/10-carry-staged-artifacts.md:55-58` (same PR, never an orchestrator write) |
| C6 | `on issue-close #N` has a parser but nothing evaluates it against the forge | `scripts/lib/review-trigger-grammar.ts:1-4`; `doc-governance.md:62-67` |
| C7 | Deprecated to archived is "a deliberate curate step" with no owner, and today archiving means moving the file under `milestones/_archived/`. #1396's plan moves the terminus to `_archive/` | `doc-governance.md:87-93`; `.blackhole/plans/issue-1396.md:10`; sibling #1397 |
| C8 | A doc-health signal already runs at the start of every orchestrator turn, on the consumer tree via `--repo-root`. It is read-only and advisory, and its `doc_debt` value is only displayed: nothing acts on it | `src/references/blackhole-state.md:354-366`; `scripts/doc-health-signal.ts:54-56` |
| C9 | A post-merge, read-only sweep pattern already exists. Its findings become ledger rows and are deferred to a forge issue under never-drop | `src/references/phase-loop.md:259` (`staged-promotion-sweep.ts`, V-AUTO-02) |
| C10 | Consumer INDEX files may be foreign. Blackhole must not regenerate them | `scripts/lib/doc-index-generate.ts:99-110` (`isRegenerableRootIndex`); `carry-staged-artifacts.ts:558`. The monorepo INDEX uses link-style path cells, and its own `doc-index-health.test.ts` fails on any disagreement between a row's Status cell and the file's frontmatter, so a status change must also rewrite that cell in place |
| C11 | Mercure still writes `draft`, then `final` | mercure `skills/x-review/references/review-artifact-protocol.md:19,23`; `x-troubleshoot/SKILL.md:83,93`; `x-analyze`, `x-brainstorm`, `x-rearchitect` |
| C12 | A shared machine-readable doc contract is planned, with blackhole's bundled default and a loader. #1402's plan explicitly leaves #1404's alias table to move into it later | `.blackhole/plans/issue-1402.md` Objective and Documentation Impact |
| C13 | Orchestrator writes into a consumer tree go through a PR, never a direct push; ledger and queue have single writers | `blackhole-state.md`; monorepo `AGENTS.md` Documentation map `.blackhole/` row |

## 3. Options

### Option A: normalize at carry only (the existing plan)

One vocabulary module (enum, alias table, `outcome:`). Carry rewrites `draft` to `current` and
`final|actioned|done|decided` to `current` plus `outcome: <value>` on docs it promotes.
doc-health lists the remaining non-enum values under V-DOCHEALTH-03. Plan closure stays unowned.

- Consequences: small (gain 5, effort 5) and touches only blackhole-written docs. The 435
  stale `current` plans and every mercure or Cursor-written `draft` stay as they are. No forge
  lookup and no new writer.
- Why not: the owner's comment rejects it directly. It covers one producer in one moment, the
  issue's main complaint ("lifecycle states are never transitioned") stays true, and blackhole
  remains unaware of the debt in the trees it works on.

### Option B (recommended): blackhole owns status lifecycle in every campaign tree

One vocabulary, three deterministic mechanisms, all built on existing seams.

1. **Vocabulary SSOT.** `scripts/lib/doc-status-vocabulary.ts` holds the enum, the alias map
   (`draft` to `current`; `final`, `actioned`, `done`, `decided` to `current` plus `outcome:`),
   the optional `outcome:` key, the `template` and ADR exemptions, and the terminal outcomes
   (`implemented`, `not-planned`). It is written in the shape #1402's `doc-contract.default.json`
   will absorb (C12), so nothing has to be redesigned when the contract lands.
2. **In-PR closure, going forward (blackhole-written docs).** At carry, gate 10 already places
   the plan in the PR that says `Closes #N` (C5). When the plan's issue is that PR's closing
   issue, carry writes the plan's terminal state into that same commit: `status: archived`,
   `outcome: implemented`, file left in place. The plan turns terminal at the exact moment the
   issue closes, with no forge lookup and no later writer. Carry also normalizes aliased values on
   every doc it promotes (Option A's part).
3. **Campaign-wide lifecycle sweep (foreign-written docs and backfill).** A new
   `scripts/doc-lifecycle-sweep.ts --repo-root <abs>` has two modes.
   - *Report* (offline, no forge): lists non-enum statuses, plus plans or designs still `current`
     or `draft` whose issue is `merged` or `done` in `queue.json`. It resolves the issue from the
     `issue:` key, then `on issue-close #N`, then the `# Plan - Issue #N` H1. It is called from
     `evaluateDocTreeHealth`, so `.blackhole/doc-health.json` gains a `lifecycle_debt` count every
     turn in every campaign (C8). This is the awareness the owner asked for.
   - *Apply*: confirms issue state with a paginated forge list (closed issues, not the search
     API), then rewrites each doc's `status:` line in place and adds `outcome:`. It updates the
     matching INDEX row's Status cell in place, whether the INDEX is blackhole's or a foreign one
     (C10). Blackhole's own INDEX is regenerated; a foreign INDEX gets a single-cell edit and is
     never regenerated. It never deletes or moves a file.
   - *Who acts*: when `lifecycle_debt > 0`, the post-merge step (same slot and shape as
     `staged-promotion-sweep`, C9) records one ledger row that is deferred, idempotently, to a
     forge issue "doc lifecycle sweep" in that repo. The campaign handles it like any issue:
     an implementer runs `--apply` and opens one reviewable docs PR. No orchestrator write to the
     consumer tree, no new writer of queue or ledger (C13). The first run per campaign is the
     backfill.
   - In multi-repo campaigns the sweep runs once per `campaign.repos[]` root.
4. **Contract text.** `doc-governance.md` gains `## Status Vocabulary and Transitions`, a
   transition-owner table:

   | Transition | Owner |
   |---|---|
   | `draft` or `final` to `current` | carry, at creation |
   | `current` to `deprecated` | the implementing diff (gate 06) |
   | plan or design to `archived` on issue close | carry in-PR; sweep for the rest |
   | `deprecated` to `archived` | curate step (#1397) |

   The archival terminus is relaxed so that `archived` is a status, and moving the file is
   optional curation (#1396).

- Consequences, positive: `status` becomes trustworthy in every campaign tree, including docs
  blackhole did not write. Detection costs no tokens and runs every turn. Mutation goes through
  the normal reviewed PR path. Mercure needs no change and need not be installed. Mercure's
  `draft`/`final` keep being absorbed until its own side ships.
- Consequences, negative: effort roughly doubles compared with A (estimate gain 7, effort 7,
  priority 28, just under the 30 floor; the owner's comment is what justifies it). One
  backfill PR per campaign touches several hundred docs: about 300+ files in the monorepo, at
  most 150 in blackhole. Blackhole gains a forge read in apply mode, and a third resolution
  heuristic (the H1) that can misfire.
- Risks and mitigations:
  - H1 or free-text resolution maps a plan to the wrong issue. Mitigation: apply only when
    exactly one issue number resolves; anything ambiguous is reported, never written.
  - A closed-then-reopened issue leaves an archived plan. Mitigation: report mode flags an
    `archived` plan whose issue is open. It never un-archives automatically.
  - Breaking the consumer's own INDEX test. Mitigation: a cell-level edit plus a fixture test on a
    copy of the monorepo INDEX shape.
  - A huge first PR. Mitigation: split by folder band (`plans/`, then the rest), reusing the docs
    hunt band idea (`src/references/hunt/docs.md` § Territory bands).

### Option C: delegate transitions to mercure `x-docs curate`, invoked by the docs hunt

The issue's own second suggestion: blackhole's `docs` hunt calls mercure's curate (P1/P2,
`--apply`) and mercure owns the lifecycle in both plugins.

- **Strongest case for it.** One owner of doc lifecycle across both plugins. That is exactly the
  duplicate-mechanism problem sibling #1405 complains about, and Option B adds a second
  lifecycle writer next to mercure's curate. Mercure already has the procedure. A model reading
  each plan judges "is this work concluded?" better than an issue-number heuristic. And a
  campaign run without mercure (Cursor-only, cloud) would simply not curate, which is arguably
  correct.
- **Why it still loses.**
  - It is agent-executed. That is the audit's core finding: "Transitions depend on an agent
    following instructions; no code writes them".
  - Curate `--apply` asks per doc, which fits an autonomous campaign poorly with roughly 435
    docs.
  - It depends on the unshipped mercure side and on mercure being installed. The owner wants the
    *blackhole plugin* to be aware.
  - It costs model tokens on every pass, for a transition that is mechanical once the issue
    state is known.
  - B keeps the overlap small: it owns only the deterministic transitions (alias collapse, issue
    closure) and leaves judgment transitions (supersede, deprecated to archived, duplicates) to
    curate, with the split stated in one table.

### Rejected outright: widen the enum to accept `draft` and `final`

No rewrites, no churn, and every writer is respected. It is rejected because it makes the
divergence official, and `status` would still not separate live docs from dead ones (`final`
says nothing about whether a plan is still in force).

## 4. Recommendation

**Option B**, delivered in two PR-sized slices, both blackhole-only:

1. Vocabulary module, carry normalization, in-PR closure, and the `doc-governance.md` section
   with the ADR. This stops new debt in every campaign from the next release.
2. Lifecycle sweep: the report mode wired into doc-health and post-merge, the apply mode, the
   foreign-INDEX cell edit, and the auto-filed sweep issue. This clears existing debt and keeps
   blackhole aware from then on.

Confidence: medium-high. The seams exist (carry, doc-health signal, post-merge sweep slot). The
uncertain part is the H1/free-text issue resolution on the monorepo corpus. Reversibility: easy
for slice 1 (frontmatter values). Moderate for the backfill PRs (hundreds of files, but one
revertible commit each, and no file moves).

Validation before full commitment: run report mode on both live trees and confirm the
`lifecycle_debt` count and the ambiguous-resolution count before the first `--apply`. If more
than 10% of candidates are ambiguous, stop and limit apply to the `issue:` key and the strict
trigger.

The existing `.blackhole/plans/issue-1404.md` should be re-planned from this design once
approved. Its Option A tasks become slice 1's first half.

## 5. Story Impact

- Blackhole has no `documentation/user-stories/` catalog, so no story is touched.
- monorepo (consumer): no `US-XX-NN` is edited, retired or added. The change rewrites
  documentation frontmatter and INDEX status cells only, with no user-facing app behaviour.
  The sweep PRs carry `Story: none` and `Changelog: none — documentation lifecycle metadata only`.

## 6. ADR needed

**Yes.** It changes the doc lifecycle contract: an `outcome:` key, `archived` without
relocation, plan closure on issue close, and blackhole as the writer of deterministic
transitions in consumer trees. On the current base, `documentation/decisions/` tops out at
ADR-065. #1392 claims ADR-066 and #1357 claims ADR-067. #1402 takes the next free number when it
is implemented, so **ADR-068 to ADR-070 is the likely free range**. Re-check with V-ADR-05 at
carry. Not claimed here.

## 7. Open questions for the owner (only ones that change the work)

1. **What does a plan become when its issue closes?**
   - (a) `status: archived` plus `outcome: implemented|not-planned`, file left in place
     (recommended). INDEX `archived` then means "historical", and links stay intact.
   - (b) the same, plus a move to `documentation/_archive/` (#1396's terminus). Fully mercure-
     aligned, but hundreds of moves break inbound links in plans and ADRs.
   - (c) stays `status: current` with `outcome: implemented`. Least churn, but `status` still
     cannot tell live from done, which is the issue's stated impact.

Assumptions stated, not asked:
- The backfill covers every existing doc in every campaign tree, not only new ones. This is the
  owner's "all campaign".
- Sweep changes land as normal campaign issues and PRs, never orchestrator commits.
- ADR status vocabularies (`proposed`/`rejected` divergence, 13 `proposed` in the monorepo) stay
  with #1402's shared contract and are out of scope here.

## 8. Concept card

1. Every campaign: blackhole owns doc `status`. One vocabulary (`draft`/`final` map to `current` plus `outcome:`), and a plan becomes `archived` in the same PR that closes its issue.
2. A sweep runs every turn on each campaign tree and counts lifecycle debt into doc-health. When the count is above zero it files an issue, and the campaign handles it with one reviewed docs PR. The first run backfills about 435 stale plans.
3. Owner decides one thing: a closed issue's plan becomes `archived` in place (recommended), `archived` and moved, or stays `current` with an outcome. ADR needed, likely 068-070.
