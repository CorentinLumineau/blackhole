---
issue: 1397
type: design
status: proposed
base_commit: 9ddde441
created: 2026-11-29
supersedes_local_plan: .blackhole/plans/issue-1397.md
---

# Design: issue #1397, an owner for the docs archive step in every campaign

## 1. Problem and owner intent

The issue (G-13 of the 2026-11-23 docs-lifecycle audit) says two of the three transitions already
have an owner. Supersede/deprecate happen in the implementer diff (`gates/06-execution-mode.md:37-44`,
`V-DOC-GOV-04`) and in the declared-ADR stamp (`gates/10-carry-staged-artifacts.md:68-77`). The
third one does not: nobody owns deprecated → archived. `doc-governance.md:87-93` calls it "a
deliberate curate step" and names no actor. The issue proposes a fourth `docs` hunt heuristic
that delegates to mercure `/x-docs curate --apply`.

The issue has no comments. The binding owner voice is the request relayed with this run:

> "more globally, it should be about all campaign, not only this one, that's weird how you miss
> it, maybe blackhole plugin should be better aware"

Reading: the fix belongs in the plugin. It must reach **every** campaign, whatever that
campaign's hunt configuration. The plugin should notice lifecycle debt on its own. A fix that
only fires when an operator opts in to the matching hunt kind fails this.

### Evidence that the plugin "misses it" today (verified 2026-11-29)

| Fact | Evidence |
|------|----------|
| Detection already exists | `scripts/checks/doc-health.check.ts:138-147` `findStaleDeprecatedDocs`, run inside `evaluateDocTreeHealth` (`:176-180`). Window is `DOC_HEALTH_THRESHOLDS.deprecationWindowDays` = 90 (`scripts/lib/build/facts.ts:207-212`) |
| The consumer channel exists but is prose-only | `blackhole-state.md:354-371`: every orchestrator turn should run `doc-health-signal.ts --repo-root` when `docs_governance.enabled`. It ran zero times in the monorepo campaign: there is no `.blackhole/doc-health.json` in the main checkout or in the campaign worktree |
| Nothing reads the signal | `doc_debt: "yes"` is "visibility only: no ledger append, no phase gate" (`blackhole-state.md:368`). Outside `doc-health-signal.ts`, the only reference to `doc-health.json` in `scripts/` is the machine-file list in `scripts/lib/state-branch.ts:18` |
| The proposed hunt fix would not reach this campaign | The monorepo `.blackhole/config.json` has `kaizen.enabled: false`, and its `kaizen.kinds` leaves out `docs`. The kaizen default is `false` (`config-template.md:58`) |
| Real debt in that campaign | A read-only probe with `evaluateDocTreeHealth` on the monorepo tree: 13 `status: deprecated`, 5 past the window. Of those 5, 2 are ADRs (`decisions/ADR-003`, `decisions/ADR-004`), which must never be archived (`doc-governance.md` § ADR Status Enum). So 3 docs are really archivable. The tree has 800 files, which is over the 500-file advisory |
| The detector over-reports | `findStaleDeprecatedDocs` does not exclude `decisions/**`. Once something reads the signal, ADR false positives would become filed work |
| mercure `curate --apply` cannot run unattended | `x-docs/references/mode-curate.md` P1 puts an `AskUserQuestion` in front of each archive ("ask per doc"). A campaign worker cannot answer that |
| Archive terminus is still being decided | #1396 / PR #1684 (open) moves the terminus to `documentation/_archive/<path>`. On main today `scripts/lib/doc-index-generate.ts:30` excludes only `milestones/_archived/` |

## 2. Constraints from the repo

- **Gating SSOT**: every docs feature follows `docs_governance.enabled` (`config-template.md:50`,
  #477). An absent block is inert. The template ships the block on (`config-template.md:22`).
- **Kaizen is opt-in** (`config-template.md:58`, `phase-loop.md:266-345`). Anything placed behind
  it is not "all campaigns".
- **No orchestrator writes to the tree**. Carried files land in the PR, "never an orchestrator
  write" (`gates/10-carry-staged-artifacts.md:58`). So archival must arrive through an
  implementer PR.
- **Never-drop and filing**: an observed finding becomes a ledger row. It is filed when it clears
  `V-PARETO-03` (`opportunistic-fix.md:27-30`; `phase-loop.md:284-297`).
- **Numeric-fact SSOT**: the window comes from `DOC_HEALTH_THRESHOLDS`, never a literal 90.
- **Mechanical vs judgment split** (ADR-021 D6; `doc-governance.md:188-195`). Detection and moves
  are mechanical. Supersession coherence is judged at review (`reviewer.md:105`).
- **R-001 floor** (`documentation/reference/product-principles.md:26-40`): blackhole's docs
  integration must at least match mercure's. Archiving in campaigns would exceed it, which the
  ruling allows.
- **State files**: never written by this design. `doc-health.json` is a local machine file
  (`blackhole-state.md:41,64`).

## 3. Options

### Option A: fourth `docs` hunt heuristic (the issue's proposal and the existing local plan)

Add "deprecated past window" to `hunt/docs.md`, add a native `doc-curate.ts`, and let filed
findings become implementer tasks, with mercure curate as an optional delegate.

- **Consequences**: reuses `V-HUNT-01` verification, Pareto scoring, wave caps and ledger dedup
  as they are. It adds no new always-on step. It reaches only campaigns with `kaizen.enabled`
  and `docs` in `kaizen.kinds`, and only when the hunt reaches the matching band. The monorepo
  campaign gets **zero** coverage.

### Option B (recommended): always-on lifecycle sweep, wired into a channel that already runs

1. **A deterministic native curate script.** `scripts/doc-curate.ts --repo-root <abs>` defaults
   to dry-run JSON; `--apply` does the work. It picks candidates with `findStaleDeprecatedDocs`
   and the threshold export. It excludes `decisions/**`, `INDEX.md` and anything already under
   the #1396 terminus.
   - `--apply` sets `status: archived` and `last_updated`, moves the file under `_archive/<path>`
     and rewrites each `supersedes:` that points at it.
   - It skips, and reports, any candidate that has an inbound reference outside
     `documentation/`. This is the same rule as mercure's "What NOT to touch" for docs cited
     from code.
   - It regenerates the root INDEX when that INDEX is blackhole's own format. On a foreign INDEX
     it lists the row deltas for the implementer to apply.
   - It never calls git.
2. **Mechanical awareness, no prose-only step.** Move the consumer doc-health read out of the
   per-turn instruction that is being skipped, into `campaign-status.ts`. That script already
   runs at every checkpoint and status refresh, and it already reads `docs_governance`
   (`scripts/campaign-status.ts`; dashboard lines at `lib/campaign-status/dashboard.ts:245-250`).
   It prints one dashboard line, `Docs lifecycle: N archivable (task #X | not filed)`. Fix the
   ADR false positive in `findStaleDeprecatedDocs` in the same change, so the count is true.
3. **One owner.** When N > 0 and no open issue carries the canonical title, the orchestrator
   writes one ledger row and files **one batched issue** for that repo. The title is
   `docs-lifecycle: archive N deprecated docs past the deprecation window`. Filing goes through
   the existing Continuous Discovery path (`phase-loop.md:284-297`), with a fixed Pareto
   score. Dedup works by title and the issue body is updated in place.
   - This runs at Phase 0 and is re-checked before "campaign complete" (`phase-loop.md:299`).
     A campaign cannot report complete while archivable docs exist and no task covers them.
   - It is gated only on `docs_governance.enabled` and on a `documentation/` directory
     existing. Kaizen plays no part.
4. **The task.** An ordinary implementer PR that runs `doc-curate.ts --apply` and merges under
   the normal model. `doc-governance.md:87-93` names this owner. Mercure `/x-docs curate` stays
   the interactive tool for a human and is not a campaign dependency.

- **Consequences**: covers every campaign that has docs governance on, which is every campaign
  bootstrapped from the template. Each campaign gets at most one open lifecycle issue, so there
  is no backlog spam. It turns `doc-health.json` from a write-only file into a consumed signal.
  The extra surface is one script, one dashboard line and one completion criterion. It depends on
  #1396 for the terminus.

### Option C: fold archival into every docs-touching implementer PR (gate 06)

When an implementer edits `documentation/<folder>/`, it also archives the stale deprecated docs
in that folder.

- **Consequences**: no filing machinery and no new criterion. But it breaks Touch-Paths
  (`V-SCOPE-02`: unrelated moves ride on a feature PR). It never fires in a campaign whose
  issues do not touch docs. It makes PR diffs nondeterministic, and it puts lifecycle churn
  into merge-conflict windows.

## 4. Strongest case for the options not recommended

**Option A.** It is the cheapest change that respects existing machinery. A plan is already
written for it. Every guarantee the hunt pipeline gives (read-verified `CONFIRMED`, Pareto
gate, caps, watermarks) comes for free. "All campaigns" could be met by turning `docs` on in
the kaizen default.
**Dismissed** because kaizen as a whole defaults off and is opt-in by design (ADR-006,
`config-template.md:58`). Changing the default to reach one docs check would turn on twelve
other hunt kinds for every campaign, which is far beyond this issue's scope. The detection is
also already deterministic, so the hunt's agent-driven verification adds cost without adding
certainty. The owner's point is that the plugin should notice debt *without* being configured
to hunt for it.

**Option C.** It is the least new machinery and it follows the boy-scout rule.
**Dismissed** because it fails "all campaigns" for campaigns with no doc diffs, and it
breaks Touch-Paths.

## 5. Recommendation

**Option B**, confidence medium-high. Reversibility is easy: the script is additive, the
dashboard line is one row, and the completion criterion is one clause behind the existing
`docs_governance` flag.

It replaces the untracked local plan `.blackhole/plans/issue-1397.md`, which is Option A. The
next planner reuses that plan's T1-T3 (the curate lib, CLI and tests) almost as written. It
drops T4 (the hunt heuristic) and replaces T5 with the status, filing and completion wiring.
The issue's "search-before-write replacement" hunt check stays out of scope. That is #1392's
territory. Sequencing: blocked by #1396 (PR #1684) for `_archive/` and its exclusion predicate.

Related, not absorbed: #1404 ("lifecycle states are never transitioned"). Option B adds the
first deterministic writer for one transition. The other transitions (draft/final, shipped
plans) remain #1404's.

## 6. Story Impact

The blackhole repo has no `documentation/user-stories/` catalog, so no `US-XX-NN` is touched
and none needs to be created. The user-visible effect is campaign behaviour: one new dashboard
line, at most one auto-filed lifecycle issue per campaign, and "campaign complete" withheld while
archivable docs have no task. This is recorded in `doc-governance.md` and `phase-loop.md`, the
behaviour SSOTs for this repo.

## 7. ADR

**Needed: yes**, a short one. It changes campaign-complete semantics for every campaign. It
assigns the archive owner that ADR-021 D6's ownership split left open. It turns the first
docs signal from advisory into a criterion that withholds completion. It also records the
decision not to delegate to mercure curate (R-001 floor: blackhole exceeds mercure here).

ADR-065 is the highest number on main. ADR-062 and ADR-066 are referenced by local plans for
#1509/#1510 and #1392, so treat them as taken. **ADR-067 and later** have no open PR or plan
reference. Do not claim one before the planner does.

## 8. Open questions for the owner (only ones that change the work)

1. **Shipped plans.** The monorepo has 286 `status: current` files in `documentation/plans/`,
   and most belong to merged issues. Should this concept also move a plan to `archived` once its
   issue closes? Or does that stay with #1404? Including it roughly doubles the scope: a second
   transition rule, and a link to the forge. **Recommendation: leave it to #1404.**
2. **Campaigns with no `docs_governance` block.** "All campaigns" could mean these too. Today
   an absent block is inert by SSOT (#477). Overriding that for this one feature reopens #477's
   contract. **Recommendation: follow the flag.** It is on in every template-bootstrapped
   config, including the monorepo's.

## 9. Concept card

1. Blackhole already detects stale deprecated docs, but the signal is prose-only, never read, and the proposed fix is hunt-only, so it would never reach the monorepo campaign (kaizen off).
2. Recommend: a native `doc-curate.ts` (dry-run/apply, ADRs excluded) read by the always-running status channel, one deduped archive issue per campaign, and "complete" withheld while archivable docs have no task.
3. Not kaizen-gated, no mercure dependency (its curate asks per doc). Blocked by #1396 (PR #1684). ADR yes (067+ free). Open: shipped plans, absent-block campaigns.
