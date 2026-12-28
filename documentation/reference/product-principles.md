---
type: reference
summary: "Owner-rulings ledger of durable product preferences binding on future diffs"
status: current
review_trigger: "on new ruling"
created: 2026-08-06
last_updated: 2026-12-28
rulings_revision: 11
---

# Product Principles: blackhole

<!--
  Owner-rulings ledger. Durable owner preferences/decisions stated in chat, an issue comment,
  or a clarify-gate answer are appended here in the same turn — verbatim quote first, dated
  interpretation second. `planner`/`implementer`/`reviewer` read this file as binding input;
  `reviewer` BLOCKs a diff that contradicts an `active`-status ruling (V-RULE-01).

  Append protocol: assign the next sequential `Id` (never reused/renumbered, even when a
  ruling is later superseded/retracted), and increment the frontmatter `rulings_revision`
  counter by exactly 1 for every append or status edit.
-->

## Ruling: documentation-integration-floor

- **Id**: R-001
- **Status**: active
- **Date**: 2026-08-06
- **Source**: chat
- **Verbatim**: > "blackhole should at least have the same level of integration of mercure with `documentation` framework that mercure is also creating/maintaining and even more if blackhole need to add a new category of documentation"
- **Interpretation**: mercure's `documentation/` integration is a **floor, not a target**.
  Blackhole's integration with the `documentation/` framework must be at least equal to
  mercure's on every axis — folder taxonomy, lifecycle frontmatter, INDEX maintenance,
  doc-tree health governance, and per-phase artifact persistence. Where blackhole's autonomous
  operation requires a documentation category mercure does not have, blackhole may and should
  exceed mercure's taxonomy rather than constrain itself to it. A blackhole design that
  deliberately persists *less* than the equivalent mercure workflow requires explicit owner
  sign-off against this ruling.
- **Related**: `documentation/audits/documentation-framework-alignment.md`;
  `documentation/decisions/ADR-021-durable-artifact-staging.md` § D3 (amended under this ruling);
  audit §4 (INDEX.md + doc-tree health signal absent), §6 (`investigations/`, `assessments/`,
  `runbooks/` folders absent); issues #441, #442

## Applied dispositions

| Date | Conflict | Disposition |
|------|----------|-------------|
| 2026-08-06 | ADR-021 § D3 persisted less than mercure — plan on Standard/Design track only, review only on a deferred BLOCK, on proportionality grounds | **amend** — D3 rewritten to unconditional promotion for both classes. Doc-tree volume is reassigned to D6's health machinery, with D6 made a hard prerequisite for D3 rather than a parallel track |
| 2026-12-28 | R-001 against a pull request comment as the record of a review (#3575, #3576); [owner answer](https://github.com/CorentinLumineau/blackhole/pull/3916#issuecomment-8154131245) | **sign-off, reviews only** — a review verdict is persisted as one pull request comment that names the head commit; a file under `documentation/reviews/` is no longer required. Plans, decision records and every other artifact stay under R-001. ADR-021 § D3 and the merge steps that still require the file change with ADR-147 |

## Ruling: merge-mode-no-default

- **Id**: R-002
- **Status**: active
- **Date**: 2026-08-06
- **Source**: chat (issue #440 owner-ruling comment)
- **Verbatim**: > "`merge_mode` should have no default — bootstrap must force an explicit choice."
- **Interpretation**: the highest-autonomy merge posture must never be inherited silently.
  `merge_mode` (`immediate` \| `gated-batch` \| `leave-open`) is structurally still an optional
  JSON key — no schema validator rejects its absence — but an absent or invalid value now trips
  a bootstrap-blocking condition (`coordinator.md` § Bootstrap preflight condition 4) rather than
  silently resolving to `immediate`, which was the prior committed-template default and the
  behavior `dashboard.ts`'s `renderConfigSummary()` used to render. This is the same "no silent
  default for the highest-autonomy option" posture the issue's audit source
  (`documentation/audits/documentation-framework-alignment.md` §10.1) argued for; a future field
  gating an irreversible or highest-autonomy action should default to bootstrap-blocking rather
  than to its most permissive value, absent explicit owner sign-off to the contrary.
  - **This campaign's disposition (AC item 1)**: `.blackhole/config.json` already sets
    `merge_mode: "immediate"` explicitly (owner-set) — not inherited from the removed template
    default. AC item 1 ("set explicitly, whatever the chosen value") is satisfied on this repo
    as of this ruling.
  - **Compensating controls for the retained `immediate` posture (AC item 3)**: blackhole's own
    merge protocol gates every autonomous merge on CI-green and low-risk (`merge-risk.md`)
    before `gh pr merge --squash` runs; any other PR stays open with `needs-chef` for Chef
    (`phase-loop.md` § Merge protocol steps 1-2; `merge-gate.md`'s `mergeEligible()`). Verified
    directly against this repo at ruling time: `main` carries **no GitHub branch protection**
    (`gh api repos/CorentinLumineau/blackhole/branches/main` → `"protected": false`) and
    therefore zero required status checks — this is a missing defense-in-depth layer on top of
    blackhole's own CI gate, not an open door, since blackhole's protocol-level check is the only
    thing standing between a green PR and `main` either way. Recommended, non-blocking follow-up:
    enable branch protection with required status checks on `main`. Two further compensating-
    control gaps are tracked as open/in-progress work rather than closed here: the single-
    reviewer-pass depth gap (issue #439, open — `V-SEC-07` adversarial re-verification is not
    structurally satisfiable by one reviewer agent) and the absent PreToolUse safety gate for
    unattended workers (issue #447, implementing concurrently with this ruling).
- **Related**: issue #440; `documentation/audits/documentation-framework-alignment.md` §10.1;
  `src/references/config-template.md` `merge_mode` contract note; `src/agents/coordinator.md` §
  Bootstrap preflight condition 4; issues #439, #447

## Ruling: decision-gates-carry-an-executive-summary

- **Id**: R-003
- **Status**: active
- **Date**: 2026-08-06
- **Source**: chat (campaign session, at the #476 split gate)
- **Verbatim**: > "on this case, we should have more information about what is going on, more information to help the user to decide the right choice for him. right now, i was having only the number of issue, the way that the confidence was low ... we need like executive summary of what is going on + ask question about option possible to make the user having all to decide properly"
- **Interpretation**: a user-facing decision gate must carry the reasoning, not a pointer to it.
  Every `AskQuestion` posed to the owner is preceded by an executive summary stating **what** the
  subject is in substance (not by identifier), **why** a gate fired, the **evidence**
  (`file:line` or named mechanism), and the **per-option consequence** — including the strongest
  case for the option not recommended. An issue number, a V-code, and a confidence score are
  labels for context the owner does not have loaded; transferring the label without the reasoning
  produces a question the owner cannot evaluate and can only rubber-stamp.

  Confidence-gate-triggered questions carry an additional obligation: state that the flag was
  resolved by a **threshold rule**, not by a judgment that the cautious default is correct. The
  owner needs to know they are overriding a heuristic, not a conclusion.

  This ruling binds gate **content**, not gate **placement** — which conditions fire a gate is
  untouched. It is the asking-path complement of issue #456's non-asking-path gap (a
  reformulation never posted as the async veto surface); both are failures of the single contract
  that the owner can see what the agent understood.
- **Surfaces**: `src/references/clarify-gates.md`; `src/references/confidence-gates.md`;
  `src/agents/coordinator.md`; any skill or reference specifying an `AskQuestion` interaction
- **Keywords**: `AskQuestion`, clarify gate, split sign-off, plan approval, design approval,
  UI interpretation gate, merge escalation, review-iteration escalation, cautious default
- **Related**: issue #483 (implements this ruling); issue #456 (complement — reformulation never
  posted on the proceed path); `src/references/clarify-gates.md`;
  `src/references/confidence-gates.md`; routing decision R-00010 (the #476 split gate that
  triggered the ruling)

## Applied dispositions (R-003)

| Date | Conflict | Disposition |
|------|----------|-------------|
| 2026-08-06 | The #476 split gate presented issue number + `confidence.split 62 < 70` with no summary of what #476 was, why the gate fired, or what each option cost | **accepted** — owner chose the split anyway, but on the recommendation rather than on the evidence. Re-presented immediately afterward with the full picture and an explicit offer to reverse; ruling filed as #483 so the gate contract is fixed in the product, not just in this session's conduct |

## Ruling: campaign-implements-actionman-reviews

- **Id**: R-004
- **Status**: active
- **Date**: 2026-08-14
- **Source**: chat (issue #677 owner-ruling comment)
- **Verbatim**: > "resolve PRs in the campaign; ActionMan reviews; campaign implements."
- **Interpretation**: when a consumer forge has ActionMan/workclaude (or an equivalent
  `ai-review:*`-labeling pipeline) installed, the campaign drives every PR to merge-ready
  **in-process** — applying the bot's findings itself, pushing, and re-checking the bot's
  verdict on the new HEAD SHA. The campaign must **never** post `/git-fix-pr` or any other
  slash comment that asks the bot to implement fixes on its behalf; that would delegate the
  campaign's own job back to the reviewer, defeating the point of running a campaign at all.
  Merge-**readiness** (C1 pipeline verdict when detected + C2 no conflict + C3 CI green) is
  independent of `merge_mode`; who clicks merge on a ready PR is not (`leave-open` → human;
  `immediate`/`gated-batch` → blackhole). This narrows, but does not reverse, the prior
  parity-audit verdict that ActionMan bot polling was "N/A for blackhole" — that verdict was
  about a user-invocable command surface (mercure's `git-pr fix`), which blackhole still has no
  equivalent of; it did not anticipate a *consumer* repo running ActionMan independently of
  blackhole's own review.
- **Related**: issue #677; `documentation/decisions/ADR-026-actionman-workclaude-merge-ready-gate.md`;
  `documentation/audits/mercure-parity-matrix.md` PM-085 (command-surface N/A verdict, narrowed
  not reversed by this ruling); `src/references/merge-gate.md`; `src/references/phase-loop.md`

## Ruling: stacking-is-the-only-behavior

- **Id**: R-005
- **Status**: active
- **Date**: 2026-11-11
- **Source**: issue #1113 (body) and the owner decision gate of 2026-11-11
- **Verbatim**: > "stacking PRs whenever they would conflict must be the **default and only** behavior, so every PR merges smoothly in any `merge_mode`, without a conflict fix that forces CI and ai-review to run again."
- **Interpretation**: a campaign PR that would conflict with any open PR in the target repo, queue
  issue or not, is stacked on it by merge, never by rebase or force-push. No configuration key,
  flag or mode turns stacking off (the same "no silent default for the highest-autonomy option"
  posture as R-002, applied to merge topology). The deciding predicate is a real conflict between
  the two heads (`git merge-tree`), with a shared changed file only as a prefilter. A diff that
  adds a stacking toggle, or removes the gate that fails an overlapping unstacked PR, contradicts
  this ruling (V-RULE-01).
- **Related**: issue #1113; `documentation/decisions/ADR-051-stacking-only-overlap-strategy.md`;
  `documentation/plans/plan-mandatory-stacking.md`; `src/references/queue-dag.md`;
  `src/references/merge-gate.md`

## Ruling: campaign-dashboard-at-a-glance

- **Id**: R-006
- **Status**: active
- **Date**: 2026-11-13
- **Source**: issue #1145 (comment "Owner-approved design", after the owner reviewed the mockups)
- **Verbatim**: > "all information needed to understand the current campaign, state, scope, config", readable "with a quick look", "concise, like for adhd human", "no ai slop", with links "to quick look prs or what we need"
- **Interpretation**: the campaign status page is one generated page, refreshed on every run with
  no hand-kept file, laid out top to bottom as header (campaign, state, age, headline, one
  progress bar, six counts, quick links), "Your move" beside "Blocking the run", a five-column
  stage board, the Decisions panel, workstreams, then scope and config. Status colours sit on numbers and
  status words only (green done, blue in review, orange your move, red conflict or failing,
  grey otherwise) and never carry meaning alone; sections and board columns are pale panels with
  a small radius and plain bordered cards. A diff that adds status pills, uppercase letter-spaced
  labels, coloured top or left borders, dashed outlines, per-row mini bars, gradients, shadows,
  emoji or a second accent block, or that strips the panels and colours entirely, contradicts this
  ruling (V-RULE-01).
  Amended 2026-12-08 (issue #2059): the decisions list moves from the last section to a Decisions
  panel directly below the stage board, with an `N decisions` link on each board card (ADR-083
  D7; the owner approved this layout on 2026-12-08). Every visual rule above is unchanged.
- **Related**: issue #1145; `documentation/decisions/ADR-052-campaign-dashboard-state.md`;
  `src/references/status-page.md`; `templates/status-dashboard/index.html`

## Ruling: mercure-drift-is-announced-at-every-launch

- **Id**: R-007
- **Status**: active
- **Date**: 2026-11-29
- **Source**: issue #1406 (`/blackhole decide` answer)
- **Verbatim**: > "Concept approved (B + upstream issue): mercure watermark shipped in the plugin, launch warning and status-page row, one deduplicated upstream issue on drift."
- **Interpretation**: the mercure version blackhole was reviewed against is a fact the installed
  plugin carries (`scripts/lib/mercure-compat.ts`), not one kept only under `documentation/`. Every
  campaign start prints one advisory `warn:` line when the installed mercure is a newer
  `major.minor`, the status page Run route row repeats it, and at most one upstream issue per mercure
  minor is filed on the plugin repo, deduplicated by title. All of it stays advisory (exit codes
  unchanged) and a missing mercure is a silent skip. A diff that moves the reviewed-version fact back
  out of the shipped plugin, makes the drift check block a launch, or files one issue per campaign
  instead of per mercure minor contradicts this ruling (V-RULE-01).
- **Related**: issue #1406; `documentation/decisions/ADR-073-mercure-compatibility-watermark-ships-in-the-plugin.md`;
  `scripts/lib/mercure-compat.ts`; `src/references/launch-gate.md`

## Ruling: plugin-stays-agnostic-and-generic

- **Id**: R-008
- **Status**: active
- **Date**: 2026-12-25
- **Source**: PR #3155 / PR #3163 closing comments and issue #3207
- **Verbatim**:
  > "The plugin must stay 100% agnostic and generic for every developer and team. This change hardcodes profile or domain values that are specific to one setup, so it should not land as written."
  > "The plugin must stay generic: the same default for every repository. A repository that wants larger pull requests declares it in its own config."
- **Interpretation**: shipped plugin code, schemas, defaults, templates, and consumer references
  (`scripts/`, `src/`, `templates/`) must stay 100% generic across every developer, team, and
  repository. Never hardcode personal or owner logins, repository slugs, per-repo default
  overrides (such as `SESSION_PILOT_REPOS`), or setup-specific profile or domain taxonomies
  (such as `perso` / `pro` / `hybride`). Every repository receives the same default; any
  repository-specific behaviour is declared by the consumer in its own `.blackhole/config.json`.
  A diff that introduces hardcoded repository slugs, per-repo default overrides, or
  setup-specific profile/domain names in shipped plugin code, schemas, defaults, or references
  contradicts this ruling (`V-RULE-01`, BLOCK).
- **Surfaces**: `scripts/`; `src/`; `templates/`; `schemas/`; `AGENTS.md`
- **Keywords**: plugin agnosticism, generic defaults, hardcoded repo slug, per-repo override,
  setup-specific profile, `SESSION_PILOT_REPOS`, `perso`, `pro`, `hybride`
- **Related**: PR #3151 (`SESSION_PILOT_REPOS`, removed in #3208 / PR #3213); issue #3207;
  PR #3155 and PR #3163 (closed unmerged); issue #3244; `AGENTS.md`

## Ruling: no-automatic-hunts-on-this-repository

- **Id**: R-009
- **Status**: active
- **Date**: 2026-12-28
- **Source**: design session, answer to a decision card on hunts for this repository
- **Verbatim**: the owner chose the option > "Stop them", described as "No automatic hunts on Blackhole; you can still start one by hand. The backlog can finally empty, but some real bugs will be found later."
- **Interpretation**: a campaign on this repository starts no hunt wave by itself. Its
  `kaizen.trigger` is `manual`, so only the `hunt` mode, started by the owner, runs one. This is a
  setting of this repository, not a plugin default (R-008): other repositories keep their own
  choice. It goes further than limiting hunts to bugs, which did not lower the
  volume: 313 of the 358 issues opened from 2026-12-25 to 2026-12-28 came from hunts.
- **Surfaces**: `.blackhole/config.json`; `src/references/phase-loop.md`
- **Keywords**: kaizen, hunt, trigger, `max_waves`, backlog volume
- **Related**: `documentation/audits/analysis-over-engineering.md`;
  `documentation/decisions/ADR-006-kaizen-hunt.md`
