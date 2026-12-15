---
type: plan
summary: "Plan for issue 2437 (S4c-2): sleep-park-resume, forge-sync-queue-status-edges and carry-staged-artifacts e2e scenarios, a fake-forge issue-comments read, and ten transition units tagged; ready->in-flight stays uncovered because no script writes it"
status: archived
outcome: implemented
review_trigger: "on issue-close #2437"
created: 2026-12-15
last_updated: 2026-12-15
related:
  - documentation/plans/plan-e2e-s4c-review-sleep-design-staged-scenarios-and-model-based-queue-edges.md
  - documentation/plans/plugin-e2e-behaviour-suite.md
  - documentation/decisions/ADR-053-behaviour-e2e-suite.md
  - documentation/runbooks/e2e-suite.md
---

# Plan - Issue #2437

## Objective

Slice S4c-2 of #1244 (the follow-up the S4c-1 plan, issue #2423, named). Three scenario additions and one fake-forge
extension, so that **10 of the 11 `transition:` baseline entries** and two `script:` entries leave
`e2e/coverage-baseline.json`:

1. `sleep-park-resume`: `campaign-record park` -> `forge-sync` (still held) -> `campaign-record resolve` -> `forge-sync`
   releases the blocked entry (`blocked -> ready`, owner-decision path). `forge-sync` reads the owner's `Owner decision
   PD-N` comment through `GET repos/<repo>/issues/<n>/comments?per_page=100`, which the fake forge does not answer, so
   it exits 97 today. `scripts/lib/e2e/fake-forge.ts` gains that argv, with a test.
2. `forge-sync-queue-status-edges` (new, the one scenario the issue asked for): a single `forge-sync` step over a
   seeded `queue.json` and `forge.json` that takes **nine** edges, one entry per edge, and tags them.
3. `carry-staged-artifacts`: a `docs_governance` seed, a staged manifest and `--base-ref HEAD`; only the carried-path
   stdout is golden (the written markdown is not).

**Split decision: no split.** Non-golden, non-seed changed lines: `fake-forge.ts` about 14, `fake-forge.test.ts` about 40,
three `scenario.json` about 75, `behaviours.md` 3, baseline 12 deletions, runbook about 6, so about **150**, far under the
650-line threshold. Every golden below is derived from code read at `773065b65` (trace in Task Breakdown), none is a guess.
The lowest-confidence item is `carry-staged-artifacts` (a relative `--repo-root .`, see Execution Strategy); it is isolated
from the other two, so dropping it alone is a one-directory revert. The PR body uses `Closes #2437`: the issue allows
cover-what-it-takes, and the one edge that stays is named below, not owed by this issue.

**Residual edge, named for the orchestrator:** `transition:ready->in-flight` stays in the baseline. Verified by
`grep -rn "status: 'in-flight'\|status = 'in-flight'" scripts --include=*.ts` (non-test hits: only `initiative-claim.ts`
for a milestone and `queue-migrate.ts` for a legacy `in-review` rename): **no script writes `in-flight` on an issue
entry**. The orchestrator writes it with a wave receipt through `installStateFile`, and
`scripts/lib/e2e/queue-model.test.ts` (S4c-1) already takes that edge there; a unit test cannot tag. No scenario step
can honestly take it, so tagging it would be a lie. The orchestrator may record it as a ledger row; it is below the filing
knee as an issue (Gain 2, Effort 7, Priority 8).

Pareto (Step 5): Gain 6 (10 transition units, 2 script units, 3 new behaviours, and the exit-97 gap for owner-decision
comments closed for every later scenario), Effort 5 (one fake-forge route, three copied-shape scenarios, no new
dependency), Priority 6 x (11 - 5) = 36, at or above the 30 knee; planned. Routed R-00370 (feature, quick).

## How `transition:` coverage is computed (read from `scripts/lib/e2e/coverage.ts` and `coverage-inputs.ts`)

- The inventory lists one `transition:<from>-><to>` unit per row of `QUEUE_TRANSITIONS`
  (`scripts/lib/campaign-status/queue.ts:20`, 11 rows; `coverage-inputs.ts:29`, `buildInventory`).
- A unit is covered when at least one `covers` tag with that exact id exists (`isCovered`: for a kind with no
  `REQUIRED_CASES`, `mine.length > 0`). `transition` has no case suffix: `parseTag` rejects `transition:a->b#x`.
- A tag counts only on an `assert[]` entry that carries a `golden` or `expect` (`collectTags`); a tag on the scenario, or on an
  entry with neither, is a `problems` failure. The runner accepts only `golden` (`loadScenario` refuses `expect`).
- **Nothing checks that the scenario actually takes the edge.** Honesty is the plan's: the tags go on the `queue.json`
  golden, the file that fails if the `to` status is wrong, and the seed holds the `from` status.
- A tag naming a non-unit is dangling (fails); an uncovered unit absent from the baseline fails; a covered unit still in the
  baseline fails (`baseline lists X, which is covered ... remove it`). So every newly covered unit is deleted from the
  baseline **in the same PR**, and `scripts/pr-lint.sh` rejects a baseline that grew.
- A `script:` unit is covered by any step with `"run": "<name>"` (`spawned`), no tag needed.

## Touch-Paths

- `scripts/lib/e2e/fake-forge.ts` (a `GET repos/<repo>/issues/<n>/comments` handler and a `comments` state field); no generated dist tree mirrors it (`find . -name fake-forge.ts` finds one copy; `scripts/lib/build/targets.ts` is the SSOT, CI's V-BUILD gate confirms)
- `scripts/lib/e2e/fake-forge.test.ts`
- `e2e/scenarios/forge-sync-queue-status-edges/**` (new: `scenario.json`, `seed/.blackhole/{config.json,queue.json}`, `seed/forge.json`, `golden/{queue.json,forge-writes.jsonl,trace.json}`)
- `e2e/scenarios/sleep-park-resume/**` (new: `scenario.json`, `seed/.blackhole/{config.json,queue.json,run-context.json}`, `seed/forge.json`, `golden/{queue.json,forge-writes.jsonl,trace.json}`)
- `e2e/scenarios/carry-staged-artifacts/**` (new: `scenario.json`, `seed/.blackhole/{config.json,staged/31/manifest.json,staged/31/issue-31-analysis.md}`, `seed/forge.json`, `golden/{queue.json,forge-writes.jsonl,trace.json}`)
- `e2e/behaviours.md` (three new rows)
- `e2e/coverage-baseline.json` (12 deleted lines, zero inserted)
- `documentation/runbooks/e2e-suite.md` (the answered-subset sentence, plus one narrowings bullet)

Not touched: `package.json`, `bun.lock`, `scripts/e2e-forge.ts` (reads state as `ForgeState`, no schema), `scripts/forge-sync.ts`,
`scripts/lib/forge-sync.ts`, `scripts/campaign-record.ts`, `scripts/carry-staged-artifacts.ts`, `scripts/lib/campaign-status/**`,
`scripts/checks/**` (no new `.check.ts`, so no check-count fact moves; do not edit `scripts/lib/build/facts.ts`).

## Documentation Impact

- `e2e/behaviours.md`: three rows, ids matching `behaviourIds` (`scripts/lib/e2e/coverage.ts`):
  `forge-sync.queue-status-edges | forge-sync moves each queue entry along the status edges the forge decides: a closed issue ends it merged or closed, a landed PR on an open issue parks it blocked, and a PR closed unmerged releases it to ready`;
  `decisions.park-resolve-resume | a decision parked for the owner holds its blocked issue, and once it is resolved and the owner's answer is on the issue, forge-sync releases the issue to ready`;
  `docs.carry-staged-artifacts | a staged analysis note is carried into documentation/ and the root index is regenerated, so the carry step reports both paths`.
- `documentation/runbooks/e2e-suite.md`: add `GET repos/<repo>/issues/<n>/comments[?per_page,page]` to the answered `gh api` subset (the sentence under "How a scenario runs"), and one bullet under "Narrowings of ADR-053 slice S1": "`forge-sync-queue-status-edges` takes nine queue status edges in one `forge-sync` step, `sleep-park-resume` takes `blocked -> ready` through the owner-decision comment, and `carry-staged-artifacts` goldens only the carried-path stdout; `ready -> in-flight` is written by the orchestrator, not a script, so no scenario takes it."
- No new `documentation/` file apart from the staged durable plan; search-before-write: runbook and catalogue already cover the suite (`doc-related.ts` surfaced only the archived S4c-1 plan).

## Codebase Conventions

- **Golden hygiene** (`documentation/runbooks/e2e-suite.md` § Golden hygiene; `scripts/checks/e2e-golden-hygiene.check.ts`): no ISO timestamp, 40-hex sha or `/tmp/` `/home/` `/Users/` path in any `golden/*` line. Clock readings in output (`refreshed_at`, `campaign_started_at`, `pr_facts.read_at`, `recheck_at`) normalise to `<ts>`; write `<ts>` in the golden.
- **Goldens are CI-derived, never run locally** (owner rule, `ci-first-verification`): author the goldens below as the reasoned copy; if CI's first `bun test scripts/e2e.test.ts` differs, adopt the printed actual output verbatim only when every step exited as expected and the delta is a field the reasoning did not predict; never hand-tune. Do not run `bun run e2e`, `bun test` or any suite locally. `diffValues` compares by key, so key order in a golden is irrelevant; an absent key and a `null` are different.
- **`Golden:` PR-body lines** (`scripts/pr-lint.sh`, `missingGoldenLines`): one per changed scenario id, em dash, non-empty reason: `Golden: forge-sync-queue-status-edges — new scenario: <reason>`, `Golden: sleep-park-resume — new scenario: <reason>`, `Golden: carry-staged-artifacts — new scenario: <reason>`.
- **Mandatory golden files**: every scenario ships `golden/queue.json`, `golden/forge-writes.jsonl`, `golden/trace.json` (`GOLDEN_FILES`). `queue.json` is exactly `null` plus newline when the scenario leaves no queue (`carry-staged-artifacts`), `forge-writes.jsonl` is empty (0 bytes) when no step writes to the forge (all three: `forge-sync` and `campaign-record` only read it).
- **Seed shape**: only `seed/.blackhole/` and `seed/forge.json` are copied (`runScenario`). `config.json` `{"repo":"acme/widgets","target_branch":"main","forge":"github","parallel_max":2}`; `forge.json` `{"repo":"acme/widgets","issues":[...],"prs":[...]}`. A seeded `queue.json` is copied verbatim (it does not go through the write guard), so a minimal entry `{title,status,phase[,pr,notes]}` is enough (`status-page-github` does the same).
- **Tags live on `assert[]` entries that carry a `golden`** (`collectTags`): `{"golden":"queue.json","covers":["transition:..."]}`; never `covers` on the scenario. `script:` needs no tag: a `run` step covers it.
- **Exit-97 rule** (`scripts/lib/e2e/runner.ts` `assertNoUnscripted`, runbook § Exit 97 rule): checked after every `run` step, also when the step exited 0, because `forge-sync` swallows a failed comment read (`readOwnerDecisions` counts `failures`). The comment route is therefore extended in `fake-forge.ts` **with a test**; never loosen the shim. If CI reports `unscripted argv` for any other argv, stop: the plan's argv list is incomplete.
- **Fake-forge test shape**: copy the `withShim` helper and `seeded()` fixture already in `scripts/lib/e2e/fake-forge.test.ts`; drive the production `GitHubForgeAdapter.issueComments` (`scripts/lib/forge-adapter/github.ts:253`) through the shim, plus a direct `handle()` 404 case (`gh: Not Found (HTTP 404)`). Row keys: the adapter maps `id`, `body`, `created_at`, `author_association`.
- **JSON reads** go through `readJsonFile` (`scripts/lib/fs.ts`), temp dirs through `makeTempDir` (`scripts/lib/fs.ts`) (V-INT-02); `fake-forge.test.ts` already imports `makeTempDir`.
- **State publishing must be pinned, not assumed inert** (`campaign-record park|resolve` -> `publishDecideState`, `scripts/lib/campaign-status/decide-round.ts:193`): with no `run-context.json`, `resolveStateStore` (`scripts/lib/campaign-status/keep-awake.ts:84`) falls back to `detectRunContext(env)`, and a CI container resolves to `branch`, which reaches `pushState` and would print `State: failed state-branch: <git error>` into the golden. The seed therefore carries `.blackhole/run-context.json` `{"route":{"state_store":"local"}}`; with `store === 'local'` and `detectStateKind` `local` (the throwaway repo's seed commit is empty, `.blackhole` is untracked), `publishDecideState` returns `{status:'none'}` and `publishLine` is empty. Nothing else `forge-sync` reads consults `run-context.json` (grep of `scripts/forge-sync.ts`, `for-campaign.ts`, `peer-campaigns.ts`: no hit).
- **`.check.ts` section naming and the check-utils count**: no check is added, so neither applies; state this in the PR body rather than editing any count.
- **Build mirrors**: no Touch-Path is a build source; `scripts/lib/e2e/fake-forge.ts` has one copy repo-wide, so do not hand-enumerate dist trees (`scripts/lib/build/targets.ts` is the SSOT).
- **The carry script writes `documentation/INDEX.md`**: `carry-staged-artifacts` regenerates the root index after a `new_file` carry into `documentation/` (`regenerateRootIndex`, `scripts/lib/carry-staged-artifacts.ts:592`), so its stdout lists `documentation/INDEX.md` after the carried note and the throwaway repo gains an unreviewed `documentation/` tree. Only the stdout is golden; never golden the written markdown (`outputs` is JSON-only), and never commit a `documentation/` file under the scenario seed (the seed stages into `.blackhole/`, the carry writes into the repo root at run time).
- **Comment discipline**: no issue numbers or review history in code comments (V-DOC-06); the fake-forge handler's one comment names why a `GET` is answered (the adapter's owner-decision read), once.

## Task Breakdown

- [ ] **T1 Fake-forge comment read (TDD first)**. In `scripts/lib/e2e/fake-forge.test.ts` add, before touching the fake: (a) through `withShim` with a state whose `comments` is `{ "1": [{ id: 7, body: "Owner decision PD-1: A", created_at: "2026-01-02T00:00:00Z", author_association: "OWNER" }] }`, `new GitHubForgeAdapter('acme/widgets').issueComments(1)` equals `[{ id: 7, body: 'Owner decision PD-1: A', createdAt: '2026-01-02T00:00:00Z', authorAssociation: 'OWNER' }]`; (b) an issue with no seeded comments reads as `[]`; (c) `handle(seeded(1), ['api','-X','GET','repos/acme/widgets/issues/99/comments'])` returns `status` `1` and stderr containing `404`; (d) a page past the end (`?per_page=100&page=2`) reads `[]`. Then in `fake-forge.ts` add `export type FakeComment = { id: number; body: string; created_at?: string | null; author_association?: string | null }`, `comments?: Record<string, FakeComment[]>` on `ForgeState`, and before the existing `POST .../comments` branch: `if (method === 'GET' && kind === 'issues' && path.length === 6 && sub === 'comments') { if (issueIndex < 0 && !state.prs.some((p) => p.number === Number(id))) return notFound(state); return ok(state, page(state.comments?.[id] ?? [], params)); }`. The existing POST branch and its log row stay as they are. — **AC**: the four new tests fail before the handler lands (`unscripted argv`, status 97) and pass after, evidenced by CI's `bun test scripts/lib/e2e/fake-forge.test.ts` run on the pushed head; `grep -c "issues' && path.length === 6 && sub === 'comments'" scripts/lib/e2e/fake-forge.ts` is `2` (the GET and the existing POST); no other line of the fake changes (`git diff --stat -- scripts/lib/e2e/fake-forge.ts` shows insertions only).

- [ ] **T2 Scenario `forge-sync-queue-status-edges`**. `scenario.json`: `id` equal to the directory, `forge: github`, `repo: acme/widgets`, `steps: [{ "run": "forge-sync" }]`, `assert: [{ "golden": "queue.json", "covers": ["behaviour:forge-sync.queue-status-edges", "transition:blocked->merged", "transition:blocked->closed", "transition:ready->blocked", "transition:ready->merged", "transition:ready->closed", "transition:in-flight->ready", "transition:in-flight->blocked", "transition:in-flight->merged", "transition:in-flight->closed"] }]`. Seed `queue.json`: `{"refreshed_at":"2026-12-01T00:00:00Z","campaign_started_at":"2026-12-01T00:00:00Z","issues":{...}}` with the nine entries below (titles carry no `/` so no touch path is extracted; no `labels`, no `touch_paths`, so `reconcile` writes none). Seed `forge.json`: issues 103, 106, 107 `open` and 101, 102, 104, 105, 108, 109 `"state":"closed"`, each `body` empty and `labels` empty, title equal to the queue title; prs: 201, 204, 208 `{"state":"closed","merged_at":"2026-01-01T00:00:00Z","body":"Closes #<n>"}`, 203 and 207 `{"state":"closed","merged_at":"2026-01-01T00:00:00Z","body":"Part of #<n>"}` (merged, no closing keyword), 206 `{"state":"closed","merged_at":null,"body":""}` (closed unmerged). No open PR, no `in-progress:*` label, no `depends_on`: the lane, peer, `isClaimStale` and blocker paths are never reached, so nothing here depends on the clock. Every seeded entry `pr` has a row in `forge.json` `prs`, so `readPrLanding` is never called, and no entry stays in-flight, so the receipt binding does not apply.

  | issue | seed (status / phase / pr) | forge | expected golden entry (besides `title`; every entry also gets `labels: []`, `milestone: null`, `size: null`, `ac_count: 0`, `depends_on: []` from `reconcile`; no `touch_paths`) |
  |---|---|---|---|
  | 101 | blocked / plan / - , notes `waiting on design` | closed, PR 201 merged `Closes #101` | `status merged`, `phase done`, `pr 201`, notes kept (edge `blocked->merged`) |
  | 102 | blocked / plan / - , notes `waiting on design` | closed, no PR | `status closed`, `phase done`, `pr null`, notes kept (`blocked->closed`) |
  | 103 | ready / review / 203 | open, PR 203 merged `Part of #103` | `status blocked`, `phase review`, `pr 203`, `notes "linked-pr-landed #203"`, `pr_facts {"state":"merged","verdict":null,"mergeable":null,"read_at":"<ts>"}` (`ready->blocked`) |
  | 104 | ready / handle / - | closed, PR 204 merged `Closes #104` | `status merged`, `phase done`, `pr 204` (`ready->merged`) |
  | 105 | ready / handle / - | closed, no PR | `status closed`, `phase done`, `pr null` (`ready->closed`) |
  | 106 | in-flight / implement / 206 | open, PR 206 closed unmerged | `status ready`, `phase handle`, `pr null`, `notes "pr-closed-unmerged #206"` (`in-flight->ready`) |
  | 107 | in-flight / review / 207 | open, PR 207 merged `Part of #107` | `status blocked`, `phase review`, `pr 207`, `notes "linked-pr-landed #207"`, `pr_facts` as 103 (`in-flight->blocked`) |
  | 108 | in-flight / implement / - | closed, PR 208 merged `Closes #108` | `status merged`, `phase done`, `pr 208` (`in-flight->merged`) |
  | 109 | in-flight / implement / - | closed, no PR | `status closed`, `phase done`, `pr null` (`in-flight->closed`) |

  Code path per row (`scripts/lib/forge-sync.ts`, all read at `773065b65`): closed or merged rows are the `mergedPr || state === 'CLOSED'` branch at `:446-451` (`status: mergedPr ? 'merged' : 'closed'`, `phase: 'done'`, `pr: mergedPr?.number ?? entry.pr ?? null`, `dispatch` dropped); 103 and 107 are `:458-462` (`facts.state === 'merged' && !closesIt`, then `continue`, so the recheck loop skips them via `NEVER_RELEASE`); 106 is `:464-468` (`landingState` returns `closed-unmerged` because the body has no `Folded-Into:` trailer). Golden `queue.json` top level: `refreshed_at "<ts>"`, `campaign_started_at "<ts>"`, `user_queue_order []`, plus `issues`. Golden `trace.json`: one entry `{"step":1,"kind":"run","name":"forge-sync","args":[],"exit":0,"stdout":"Forge sync: 9 in queue, +0 new, 6 closed (#101, #102, #104, #105, #108, #109), 0 PR linked, 2 landed (#103, #107), 1 released (#106), 0 rechecked\n"}` (`summaryLine`; `closed` counts the six merged-or-closed rows, ascending). `forge-writes.jsonl` empty. — **AC**: CI shows `ok forge-sync-queue-status-edges` in `bun test scripts/e2e.test.ts`; `jq -r '.issues | to_entries[] | "\(.key) \(.value.status)"' e2e/scenarios/forge-sync-queue-status-edges/golden/queue.json` prints, in order, `101 merged`, `102 closed`, `103 blocked`, `104 merged`, `105 closed`, `106 ready`, `107 blocked`, `108 merged`, `109 closed`; `jq -r '.issues | to_entries[] | "\(.key) \(.value.status)"' e2e/scenarios/forge-sync-queue-status-edges/seed/.blackhole/queue.json` prints the seeded statuses `blocked blocked ready ready ready in-flight in-flight in-flight in-flight` (so each tagged edge is from-seed to to-golden); `jq -r '.[0].exit' .../golden/trace.json` prints `0`.

- [ ] **T3 Scenario `sleep-park-resume`**. `scenario.json` steps, in order:
  1. `{ "run": "campaign-record", "args": ["park", "--question", "Ship the retry as opt-in or on by default?", "--options", "A: opt-in behind a flag|B: on by default", "--recommended", "A", "--refs", "12"] }`
  2. `{ "run": "forge-sync" }` (the hold: PD-1 is pending and blocks #12, so `rc.pendingBlocks.has('12')` skips it; `blockedEntriesToRead` skips it, so no comment is read)
  3. `{ "run": "campaign-record", "args": ["resolve", "--id", "PD-1", "--answer", "A"] }`
  4. `{ "run": "forge-sync" }` (pending file empty; #12 is owner-gated, so `issueComments(12)` is read and the OWNER comment releases it)

  `assert: [{ "golden": "queue.json", "covers": ["transition:blocked->ready"] }, { "golden": "trace.json", "covers": ["behaviour:decisions.park-resolve-resume"] }]`. Seeds: `config.json` as above; `run-context.json` `{"route":{"state_store":"local"}}` (the pin, see Codebase Conventions); `queue.json` `{"refreshed_at":"2026-12-01T00:00:00Z","campaign_started_at":"2026-12-01T00:00:00Z","issues":{"12":{"title":"Choose the retry default","status":"blocked","phase":"plan","notes":"awaiting-owner: retry default"}}}` (`park` never writes the queue, so the entry is seeded blocked; the `awaiting-` token makes `waitReason(...).owner` true); `forge.json` one open issue `{"number":12,"title":"Choose the retry default"}`, `prs: []`, and `comments: {"12":[{"id":1,"body":"Owner decision PD-1: A, opt-in behind a flag","created_at":"2026-01-02T00:00:00Z","author_association":"OWNER"}]}` (seeded because the fake's `POST .../comments` does not persist, and present from step 1: it is not read until `PD-1` is resolved). Reasoned `trace.json` (4 entries, `kind run`, `exit 0`, `args` verbatim from the steps): step 1 stdout `Parked PD-1: Ship the retry as opt-in or on by default? (blocks #12; 1 waiting)\n` (`campaign-record.ts:334`, the publish line is empty because `publishDecideState` returns `none`); step 2 `Forge sync: 1 in queue, +0 new, 0 closed, 0 PR linked, 0 landed, 0 released, 0 rechecked\n`; step 3 `Resolved PD-1 → A. Unblock #12 (0 still pending)\n` (`:411`; `file` is the post-removal file, so `0`); step 4 `Forge sync: 1 in queue, +0 new, 0 closed, 0 PR linked, 0 landed, 0 released, 1 rechecked (#12)\n`. Golden `queue.json`: top level as T2 and `issues["12"]` = `{"title":"Choose the retry default","status":"ready","phase":"plan","notes":"recheck-released owner-decision PD-1","labels":[],"milestone":null,"size":null,"ac_count":0,"depends_on":[],"recheck_decision":"PD-1","recheck_at":"<ts>"}` (`forge-sync.ts:513-516`: `fresh` holds because the entry has no `recheck_at`; `decision.id` `PD-1` is not in `pendingIds`). `forge-writes.jsonl` empty. No `outputs` are declared (the decision files carry a bare `YYYY-MM-DD` the normaliser does not rewrite). — **AC**: CI shows `ok sleep-park-resume`; `jq -r '.[].stdout' e2e/scenarios/sleep-park-resume/golden/trace.json` prints the four lines above with no `State:` line in any of them (the publish is inert); `jq -r '.issues["12"].status' e2e/scenarios/sleep-park-resume/golden/queue.json` prints `ready` and the same path in `seed/.blackhole/queue.json` prints `blocked`; `jq -r '.route.state_store' e2e/scenarios/sleep-park-resume/seed/.blackhole/run-context.json` prints `local`.

- [ ] **T4 Scenario `carry-staged-artifacts`**. `scenario.json`: one step `{ "run": "carry-staged-artifacts", "args": ["--manifest", ".blackhole/staged/31/manifest.json", "--repo-root", ".", "--base-ref", "HEAD"] }` (the runner's `cwd` is the throwaway repo; the throwaway has no `origin/main`, so `--base-ref HEAD` stands in, and `targetOwnership` is never consulted because the target does not exist yet), `assert: [{ "golden": "trace.json", "covers": ["behaviour:docs.carry-staged-artifacts"] }]`. Seeds: `config.json` with `"docs_governance":{"enabled":true}` added to the usual four keys (`writeGovernanceActive` needs the literal `true`); `staged/31/manifest.json` `{"issue":31,"updated_at":"2026-12-01T00:00:00.000Z","entries":[{"route":"analyze","sub_mode":"analyze","produced_by":"investigator","declared_at":"2026-12-01T00:00:00.000Z","staged_path":".blackhole/staged/31/issue-31-analysis.md","target_path":"documentation/analysis/issue-31-analysis.md","target_kind":"new_file","summary":"Evidence note for issue 31"}]}`; `staged/31/issue-31-analysis.md` a note with `---\nissue: 31\nconfidence: high\ncomputed_at_revision: 1\n---` frontmatter and a one-paragraph body (an investigator `analyze` entry is the `rewrite` copy mode, `decideCopyMode`, so the carried frontmatter is rewritten to the doc schema and the staged file needs no schema of its own). Reasoned `trace.json`: one entry, `name carry-staged-artifacts`, `exit 0`, `stdout "[\"documentation/analysis/issue-31-analysis.md\",\"documentation/INDEX.md\"]\n"` (`carryManifest`: `carriedPaths` holds the note in manifest order, then `documentation/INDEX.md` is appended by the root-index regeneration, which is permitted because `isRegenerableRootIndex(null)` is `true` for an absent file; no stderr line is printed: nothing skipped, nothing preserved). `queue.json` golden `null` plus newline, `forge-writes.jsonl` empty. — **AC**: CI shows `ok carry-staged-artifacts`; `jq -r '.[0].stdout | fromjson | join(",")' e2e/scenarios/carry-staged-artifacts/golden/trace.json` prints `documentation/analysis/issue-31-analysis.md,documentation/INDEX.md`; no file under `e2e/scenarios/carry-staged-artifacts/` other than `seed/.blackhole/staged/31/**` is markdown (`find e2e/scenarios/carry-staged-artifacts -name '*.md'` lists exactly the one staged note).

- [ ] **T5 Catalogue, baseline, runbook**. Add the three rows to `e2e/behaviours.md` (text under Documentation Impact); delete exactly these 12 lines from `e2e/coverage-baseline.json` (covered by T2-T4, never run `--write-baseline` locally): `"script:campaign-record",`, `"script:carry-staged-artifacts",`, and the ten `"transition:..."` lines for `blocked->closed`, `blocked->merged`, `blocked->ready`, `in-flight->blocked`, `in-flight->closed`, `in-flight->merged`, `in-flight->ready`, `ready->blocked`, `ready->closed`, `ready->merged`; keep `"transition:ready->in-flight",`. Edit the runbook (subset sentence and the narrowings bullet). — **AC**: `git diff --stat -- e2e/coverage-baseline.json` shows 12 deletions and 0 insertions; `grep -c '"transition:' e2e/coverage-baseline.json` prints `1` and `grep '"transition:' e2e/coverage-baseline.json` prints the `ready->in-flight` line; CI's `V-E2E-01` coverage check reports no unmapped unit, no dangling tag and no baseline growth; the behaviour rows parse (`bun run scripts/e2e-inventory.ts` is not run locally, CI's check is the evidence).

- [ ] **T6 CI confirmation**. Push once; read the `e2e`, unit-test and `verify` jobs. If a golden differs, replace it with the printed actual output only when the delta is a field this plan's reasoning did not predict AND every step exited `0` (otherwise stop: the model of the script is wrong). — **AC**: the CI run on the pushed head shows `ok forge-sync-queue-status-edges`, `ok sleep-park-resume`, `ok carry-staged-artifacts` and `fake-forge.test.ts` green; the job names and statuses are quoted in the completion evidence.

## Execution Strategy & Stop Conditions

- If CI reports `unscripted argv` for any argv other than the comment route T1 adds, then stop and report that argv: the plan's argv list is incomplete and extending the fake beyond T1 is out of scope.
- If the `sleep-park-resume` trace shows a `State:` line in step 1 or step 3, then stop and report it: the `run-context.json` pin did not take effect, and the scenario must not golden a host-dependent publish line.
- If `carry-staged-artifacts` exits non-zero in CI (for example a relative `--repo-root .` path error, or a skipped entry), then revert only `e2e/scenarios/carry-staged-artifacts/`, keep `"script:carry-staged-artifacts",` and the `docs.carry-staged-artifacts` row out of the PR, and report the stderr; do not widen the script or loosen the check.
- If CI's `forge-sync-queue-status-edges` golden differs in the `status` of any entry, then stop: the edge was not taken and the tag would be dishonest; do not adopt the printed output for that entry.
- If the hygiene check flags a golden line, then revert that line to its placeholder and report that `scripts/lib/e2e/normalize.ts` needs a fix, which is out of Touch-Paths.
- If the diff outside the golden and seed files exceeds 650 lines, then abort the PR and split before pushing.

## Sprint Contract

Done when: T1-T6 ACs hold, the PR body carries `Closes #2437`, the three `Golden:` lines, a note that no `.check.ts` was added (no check-count change) and that `transition:ready->in-flight` remains in the baseline because no script writes `in-flight` (the orchestrator's write, covered by `queue-model.test.ts`), and CI is green on the pushed head.
