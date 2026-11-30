---
type: design
status: proposed
issue: 1522
created: 2026-11-29
last_updated: 2026-11-29
summary: Default-on, forge-agnostic backlog hygiene pass for every campaign (release stale own claims, gated close of done/duplicate issues, category labels), reported on the launch summary.
---

# Design: backlog hygiene on every campaign run (blackhole #1522)

## 1. Problem and owner intent

On 2026-11-25 the monorepo had 106 open issues. 30 carried `in-progress:claude`, mostly with no
open PR and no recent commit. 57 had no `pareto:*` label, only two apps had an `app:*` label, and
merged PRs had already delivered several issues. The campaign re-ranks that noise every run.

Owner, issue body (2026-11-25): *"At bootstrap, before the re-score: 1. Stale own-lane claims …
2. Done / duplicate / obsolete: a batched classifier proposes closes with cited evidence … each
proposal needs two independent refutation attempts to fail before the close … 3. Category labels
… 4. Report counts in the launch summary (released, closed, relabelled)."* Title: *"every run
closes done/duplicate issues, releases stale own-lane claims and normalises category labels"*.

Owner, relayed with this run (binding, latest): *"more globally, it should be about all campaign,
not only this one, that's weird how you miss it, maybe blackhole plugin should be better aware"*.

Design reading of the second quote:
- Hygiene is a plugin capability that every consumer gets by default. It is not a monorepo
  script.
- No monorepo label, lane name or path is hard-coded. Everything comes from existing config
  (`catchup.lane`, `claim_labels`, `issue_labels`) or from forge-neutral conventions.
- "Better aware": a dirty backlog must be visible on every launch summary, even when a step is
  off or in dry-run. A skipped step reports what it would have done. It never stays silent.

## 2. Constraints from the repo

| # | Constraint | Evidence |
|---|------------|----------|
| C1 | Stale-claim predicate exists: absent or unparseable time reads as live, strict `>` at the lease boundary | `scripts/lib/lane.ts:45` `isClaimStale` |
| C2 | `forge-sync` leases out only **other** lanes' stale `in-progress:*` claims. `agent:*` never leases. Nothing releases the own lane's stale claim (the gap) | `scripts/lib/forge-sync.ts:193-204` |
| C3 | The adapter already has `release(issue, lane)`. It re-reads the issue, removes `in-progress:<lane>` and the viewer's assignment, and answers `NOT-HELD` (no write) when the label is already gone, so it is race-safe and idempotent. **Reuse it. Do not build a new release path.** | `scripts/lib/forge-adapter/types.ts:216-221`, `claim.ts:73-80`, `github.ts:127`, `gitea.ts:472`, `gitlab.ts:305` |
| C4 | Stop-time release covers queue issues only, and only `claim_labels`. It never scans the whole backlog | `scripts/lib/claim-release.ts:50-60` |
| C5 | No adapter method closes an issue. `IssueEditParams` is `{title, body}` only | `types.ts:181-222` |
| C6 | The adapter reads no comments, so comment-based idempotency is impossible without a new read | `forge-sync.md` § Score on ingest |
| C7 | Every campaign comment must embed `<!-- blackhole:<purpose> -->` | `src/references/forge-sync.md:498-510` |
| C8 | The backlog hunt says duplicates are proposed via `[Kaizen]` and are **never** auto-closed. This conflicts with #1522 | `src/references/hunt/backlog.md:52-53` |
| C9 | The re-score runs after the sync and before the launch summary. The summary prints only after the re-score | `forge-sync.md:452-460`, `launch-gate.md:85-88` |
| C10 | Every config key must be claimed by a launch row or it is listed under "Other config" | `launch-gate.md:80-84`, `scripts/lib/campaign-status/launch-config-rows.ts` (`LAUNCH_ROW_CLAIMS`) |
| C11 | Only the orchestrator writes the queue and ledger. State files go through the write guard | ADR-064, `scripts/lib/state-write-guard.ts` |
| C12 | The `mcp` channel cannot run adapter scripts | `references/forge-channels.md` |
| C13 | Multi-repo (`campaign.repos[]`, #1372 slices #1509-#1512) is still open, and ADR-062 is reserved on unmerged branch `origin/blackhole/issue-1372` | `git log --all -- documentation/decisions/ADR-062*` |
| C14 | Edit sources only under `src/` and `scripts/`. `references/` and the plugin trees are build output | `scripts/lib/build/paths.ts:5`, `:63` |
| C15 | Pre-existing defect: the stop-release comment carries no marker (violates C7) | `scripts/lib/claim-release.ts:11`, `:56` |

## 3. Options

### Option A: one bootstrap pass, all three steps, auto-close behind a gate (the issue as written, made global)

A new pure module `scripts/lib/backlog-hygiene.ts` with a CLI `scripts/backlog-hygiene.ts`
(`detect` / `apply --proposals-file` / `--dry-run`), shaped like `pareto-score.ts`. It runs in
Phase 0 between the sync and the re-score. All three steps are default-on. Closing needs a new
`issueClose` on the three adapters.

- Consequences +: it delivers exactly what the owner asked for, and every consumer gets it with
  no config. The re-score and the Roadmap stop ranking noise.
- Consequences -: it adds an LLM classifier cost on every run over the whole backlog, which is
  unbounded on a large backlog. Auto-close is the one destructive step, and it ships on by default
  in repos whose owners never opted in.

### Option B: deterministic steps default-on, the close step default-on as *propose* only

Release and labels as in A. The close classifier runs, but by default it posts a marked
`<!-- blackhole:hygiene-close-proposed -->` comment and adds a label
(`hygiene:close-proposed`). The close itself happens only with `backlog_hygiene.close: auto`.

- Consequences +: nothing destructive happens in a repo that did not opt in, and the owner can
  review proposals on the forge.
- Consequences -: it contradicts the title ("every run **closes**"). It also adds a label and a
  review queue that someone has to drain, and nobody drains it. The monorepo already shows that
  proposals pile up: the hunt's `[Kaizen]` duplicate proposals (C8) did not stop the 2026-11-25
  backlog from getting dirty.

### Option C: no new pass. Extend what exists

Make `forge-sync`'s lease also release the own lane's stale claims. Make the `backlog` hunt kind
close the duplicates it already confirms. Leave labels to scoring.

- Consequences +: no new module and no new phase. The predicate already runs inside the sync
  (C2).
- Consequences -: `forge-sync` is a reconciler that writes nothing to the forge except leases, so
  a release write there mixes concerns (V-SOLID-01). The hunt runs per band, only when kaizen is
  enabled and capped per wave, so it does not cover "every run" or a whole backlog. Labels are not
  covered at all.

### Strongest case for B (not recommended), before dismissing it

An LLM saying "done because PR #X merged" is wrong in a specific way: the PR often delivers part
of the issue. Closing then silently drops the rest, and nobody reopens a closed issue they never
see. In a repo the plugin does not own (any consumer, by the owner's own "all campaign"), an
unasked-for close by a bot is the action most likely to make an owner uninstall it. Propose-only
costs one label and keeps every decision with a human.

Why it is still dismissed:
1. The owner asked for closes explicitly, twice (title and body step 2). The repo's merge model is
   optimistic: the owner agrees at the concept stage, then agents act and he gives feedback as new
   issues.
2. A close is reversible (reopen), and the close comment carries the evidence, so a wrong close
   is visible and cheap to undo.
3. The partial-delivery risk is handled in the gate, not by a human: a "done" proposal must cite
   a merged PR **and** a file:line for each acceptance item the issue lists. One uncovered item
   refutes the proposal (§4.2).
4. A consumer that wants B gets it with one config switch (`close_mode: propose`), not a code fork.

## 4. Recommendation: Option A, globally default-on, with bounded cost and a hard gate

Confidence: medium-high. Reversibility: easy (config switch, reopen, re-claim).

### 4.1 Where it runs

| Step | Bootstrap (Phase 0, after sync, before re-score) | Phase 5 loop turn (after sync, before `pareto-score detect`) |
|------|------|------|
| Release stale own claims | yes | yes. Deterministic, and it reuses the issues and PRs the sync already read, so it costs no extra forge reads |
| Category labels | yes | yes, only for issues ingested since the last turn (same watermark idea as score-on-ingest) |
| Close done/duplicate | yes | no. The LLM cost is paid once per run, which satisfies "every run" |

Hygiene runs before the re-score so that released, closed and relabelled issues are not scored.
It writes only to the forge, and the next sync refreshes the queue (C11). The function is pure
over `(adapter, issues, prs, queue, peers, cfg, now)`, so the multi-repo work (C13) can call it
once per repo.

### 4.2 Steps

1. **Release.** Candidates: issues carrying an own-lane label, where own =
   `ownLanes(catchup.lane)` ∪ the `in-progress:*` entries of `claim_labels`. A candidate is
   released only when **all** of these hold:
   - no open closing PR;
   - `isClaimStale` holds on issue `updatedAt` and closing-PR activity;
   - the latest commit on a `claude|blackhole/issue-N*` branch (`CAMPAIGN_BRANCH_TAIL`, read with
     `git for-each-ref` after the campaign's own `git fetch --prune`, so no forge API is needed)
     is older than the lease;
   - the issue is not `in-flight` in this queue or in any live peer's queue;
   - `peersUnreadable` is false.

   Any unreadable input reads as live (fail closed, C1). The write is `adapter.release(issue,
   lane)` (C3) plus one comment marked `<!-- blackhole:hygiene-release -->`. Foreign lanes are
   never touched: they stay `forge-sync`'s lease.
2. **Close.**
   - **Deterministic pre-filter**, so the classifier sees a bounded set. A candidate is one of:
     - an issue referenced (`#N`) by a PR merged since its last verdict;
     - a pair at the hunt's Jaccard ≥ 0.55 duplicate rule (`hunt/backlog.md` Heuristic 1, reused
       as a function, not copied);
     - a stale referent (Heuristic 2).
   - **Watermark.** A state file `.blackhole/hygiene-state.json` holds
     `{issue: {verdict, updatedAt}}` and is written through the state-write guard. An issue is
     classified again only after its `updatedAt` moves. This replaces comment reads (C6).
   - **Classifier.** A batched cheap worker (sonnet, batches of 8-10, as in score-on-ingest)
     proposes `{issue, kind: done|duplicate|obsolete, evidence}`.
   - **Gate.** `closeGate(proposal, refutations)` passes only when:
     - the evidence is concrete: a merged PR plus a file:line per acceptance item for `done`, or
       an open or closed canonical issue number for `duplicate`;
     - there are at least 2 independent refutation attempts, and **every** one failed;
     - the issue is not a tracking issue with open children (queue epic edges, open `- [ ] #N`
       task-list items, `getDependencies`);
     - it is not a dependency dashboard (title `Dependency Dashboard`, or a
       renovate/dependabot label);
     - it carries no label in `never_close_labels`.
   - **Write.** The close comment carries the evidence and
     `<!-- blackhole:hygiene-close -->`, followed by the new `issueClose(n, {reason})` (GitHub
     `completed | not_planned` / duplicate, Gitea and GitLab state edit).
3. **Labels.**
   - `kind/*` comes from the conventional title prefix (`feat` → `kind/feature`, `fix` →
     `kind/bug`, `docs`, `chore`, `refactor`, `perf`, `test`, `ci`). The map can be overridden by
     `issue_labels.kinds`. Forge-neutral, so it works with no config.
   - `app:*` comes only from `issue_labels.apps` (a path-prefix or title-keyword map → label). It
     never guesses. With no map the step reports `apps: no map` and adds nothing.
   - An issue that already has one label of the family is left alone. A missing label is created
     on first `labelAdd` (all three adapters already do this).
4. **Report** (the "better aware" part). The launch summary always gets a `Backlog hygiene` row:
   `released N · closed N (done a / dup b / obsolete c) · relabelled N · kept N (reasons) ·
   dirty: N stale own claims, N unlabelled`. In dry-run, when a step is off, or on the mcp
   channel, the row reports the would-do counts with `(dry-run)` / `(off)` / `(mcp: dry-run)`.
   `--json` carries the same counts.

### 4.3 Config (generic names; register in `config-template.md`, `LAUNCH_ROW_CLAIMS`, verify tests)

```json
"backlog_hygiene": {
  "enabled": true,
  "release_stale_claims": true,
  "close_mode": "auto",
  "normalise_labels": true,
  "dry_run": false,
  "never_close_labels": []
},
"issue_labels": { "campaign": "…", "apps": {}, "kinds": {} }
```

`close_mode` is `auto | propose | off`. `propose` is Option B for consumers who want it. Absent
key means the default, and a wrong type throws with the key path, like every other block.

### 4.4 Reconcile the hunt (C8)

Amend `hunt/backlog.md` Heuristic 1 from "never auto-close" to "never auto-close outside the
backlog-hygiene close gate". A hunt `CONFIRMED` duplicate becomes one more pre-filter candidate,
so one gate decides every close.

### 4.5 Surface to build (for the planner, not part of the concept decision)

- **Code:**
  - new `scripts/lib/backlog-hygiene.ts` and `scripts/backlog-hygiene.ts`, each with a `.test.ts`;
  - `issueClose` in `types.ts`, `github.ts`, `gitea.ts`, `gitlab.ts`, each with tests;
  - `forge-channels.md`;
  - the launch row in `scripts/campaign-status.ts` and its tests.
- **Docs, under `src/references/`:** `forge-sync.md` (a new § next to Score on ingest),
  `launch-gate.md`, `coordinator-dashboard.md`, `config-template.md`, `phase-loop.md`,
  `forge-channels.md`, `hunt/backlog.md`.
- **Records:** the ADR, its INDEX row, and a `documentation/INDEX.md` row.
- **Tests:** the acceptance tests are the ones listed in the issue. The predicate tests cover:
  peer in-flight, peers unreadable, foreign lane, unparseable times, the exact boundary, and
  branch activity. The gate tests cover: 0 or 1 refutation, 2 failed refutations, missing
  evidence, an uncovered acceptance item, a tracking issue, the dashboard, and
  `never_close_labels`. Dry-run must make zero adapter write calls.
- **Size:** about 2-3 PRs (adapter `issueClose` first, then release + labels + report, then the
  close classifier). Roughly a day of agent time if the adapter tests are straightforward, two if
  the Gitea/GitLab close semantics need probing.

## 5. Story Impact

The blackhole repo has no `documentation/user-stories/` catalog, so no story is edited, retired
or added there. In the monorepo, no `US-XX-NN` is touched: this is campaign tooling with no
change to invest/voyage user-facing behaviour. `Story: none` on the PRs.

## 6. ADR

ADR needed: **yes**. It records the default-on scope across consumers, auto-close and its gate,
the supersession of the hunt's never-auto-close line, the fail-closed rules and reversibility.

Free numbers: **ADR-066 and up** on `origin/main`. INDEX ends at ADR-065. ADR-062 is reserved by
the unmerged multi-repo branch `origin/blackhole/issue-1372`, so do not reuse it. The number is
not claimed here: claim it in the issue at plan time (AGENTS.md § Parallel work).

## 7. Open questions for the owner (only ones that change the work)

1. **Default for closing in repos you do not own: `auto` (recommended, as you asked) or
   `propose`?** `auto` means any consumer's campaign closes gated done/duplicate issues on its
   first run after upgrade. `propose` means it only comments and labels until that repo sets
   `close_mode: auto`. The code is the same either way. Only the default and the ADR's stance
   differ.

Assumptions taken without asking (stated, reversible by config):
- Own lane with no `catchup.lane` set is `{claude, blackhole}` ∪ `claim_labels`. In the
  monorepo this also releases idle `in-progress:claude` claims made by interactive sessions after
  24 h. That matches the monorepo contract's "a claim older than 24 hours with no new commits is
  released".
- `kind/*` labels are created by default in every consumer (forge-neutral, from the title
  prefix). `app:*` only appears where `issue_labels.apps` is configured.

## 8. Concept card

Every campaign, on any forge, cleans its backlog before ranking it: it releases its own stale
claims, closes done/duplicate issues, and adds kind/app labels.
Closes are gated: cited evidence, two failed refutations, and guards for tracking issues and
dashboards. They are reversible and can be set to propose-only per repo.
The launch summary always shows a Backlog hygiene row (released, closed, relabelled, dirty
counts), so a dirty backlog can no longer go unseen.
