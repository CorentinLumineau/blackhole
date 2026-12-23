# Merge Gate — Eligibility, Cycle Detection, Drift Reconciliation

Owns the merge-eligibility algorithm (ADR-005): whether an LGTM'd issue's PR may merge this turn. Merge mechanics (HEAD/CI/build checks, `gh pr merge`) stay in `phase-loop.md` § Merge protocol (on `rest`/`mcp`, every `gh` command runs via `forge-channels.md`); its **step 0** consults this doc as a single delegated precondition (`mergeEligible(issue)` — `false` stops before step 1), never inlined or satisfied by citation from another heading. Merge method and low-risk automerge gate (formerly § 9) live in `merge-risk.md`.

**`merge_mode: leave-open` bypass note** (ADR-006, narrowed by ADR-026 D5): `mergeEligible(issue)` is never invoked and the campaign never calls `gh pr merge` — `phase-loop.md`'s Merge protocol trigger bypasses its three **admin-scheduling** conditions (`merge_hold`, `merge_after`, gated-batch sibling wait) and terminal merge call. This is a **bypass**, not a fourth `mergeEligible()` condition. Step 0.5/0.6/1 (no conflict, pipeline verdict, CI green) still run as PR-quality signals for the human merge actor — a merge-readiness dry run with no `gh pr merge` (`phase-loop.md` § Merge protocol, `leave-open` branch).

Consumes `queue.json`'s `merge_hold` / `merge_after` fields (see `queue-dag.md` Field rules) and
`config.json`'s `merge_mode` field (see `config-template.md`). Reuses `scripts/forge-scope.ts`
(`readScope`, `issueMatchesScope`) for gated-batch scope — does not reimplement it (V-INT-02).

## CI-wait poller contract

Specification only — poll/retry/rerun mechanics stay in `phase-loop.md` § Merge protocol step 2, unchanged.

- **Applies to `ci_wait: poll` only.** With `ci_wait: pr-events` (run context) the wait is event-driven (`project-thread-mode.md` § CI wait). Either way the verdict comes from `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/ci-verdict.ts --checks <file> --runs <runs file>` (the head's `actions/runs`; a newer same-workflow run replaces an older failing or cancelled one, and a cancelled duplicate is dropped only when its own job's success is proved, gate and required names needing that very name), reading `merge_ready.required_checks` (`--required <name>` overrides). Nothing executed, or a required check missing/skipped, is `pending`; with no list any skipped gating check is `pending`, naming `merge_ready.required_checks`.
- **Interval**: poll `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/pr-readiness.ts --json <n>` (only with `decisions.owner_gate.gate_workflow` set, else `gh pr checks <n>`; see `phase-loop.md` step 2) every 120s while the background CI-wait is outstanding (cadence floor: **Cadence** below); a `gate_run` of `"absent"` (the `gate-absent` reason) is not pending: the gate workflow never ran on that head.
- **Cadence (canonical)**: Never run `gh run watch` without `--interval >= 120`; prefer one status read per turn or a background poll of at least 120 s; analyses over many runs or jobs go through a workflow or a cached export, never N REST calls.
- **Cap**: 20 minutes total CI-wait per PR before `phase-loop.md` step 2's 2-retry/reclassify path takes over: above the `V-PARETO-01` foreground 10 min threshold (background wait), well under the 40-45 min waits flagged as excessive.
- **Reclassification**: governed by `phase-loop.md` step 2 (`cancelled` → rerun once; "Base branch was modified" → re-fetch + retry once; 2-retry cap → `orchestrator-runtime.md` § Error Classification) — not restated here. Past the 2-retry cap, still-red Permanent CI is diagnosed per `ci-diagnosis.md` (failing-step logs, environment/genuine classification, implementer fix-loop routing via `V-CI-01`).
- **Coverage**: the polled CI run's `verify` job includes `bun test` (`verify.yml`'s "Run test suite" step, issue #747) — C3 "CI green" already covers the full suite.

## Refusal note tokens

A refusal that leaves the PR open writes one `queue-dag.md` § notes token, which `drainStep` reads
to pick the next step: a red `ci-verdict` writes `ci-red`; a moved base writes `restack`; § 5's
missing review artifact writes `artifact-unpromoted`; a `pr-lint` label failure writes
`label-missing`. A refusal with no token leaves the entry at `merge-gate`, which re-reads state.

## 1. `mergeEligible(issue) -> bool`

```
function mergeEligible(issue, queue, config):
    # Condition 1 — explicit hold
    if issue.merge_hold == true:
        return false

    # Condition 2 — unresolved merge-order predecessors
    for dep_number in issue.merge_after:
        dep = queue.issues[dep_number]
        if dep.status not in ["merged", "closed"]:
            return false

    # Condition 3 — gated-batch sibling wait (only when merge_mode: gated-batch)
    if config.merge_mode == "gated-batch":
        scope = readScope(config)                       # scripts/forge-scope.ts
        siblings = [i for i in queue.issues.values()
                    if issueMatchesScope(asForgeIssue(i), scope)
                    and i.status not in ["closed", "merged"]]  # mirrors Condition 2's rule
        if not all(isLgtm(s) for s in siblings):
            return false

    return true
```

Evaluate the three conditions **in this order** and **short-circuit** on the first `false` — cheap
local reads first (`merge_hold`, then `merge_after` against already-synced `queue.json` state), the
scope-wide gated-batch scan last (only needed when the field-level checks already pass). Evaluation
order does not change the result: any single failing condition makes the issue ineligible regardless
of which one is checked first (see Edge Cases § Hold + unresolved `merge_after` below).

`isLgtm(issue)` is `review-core.md` § LGTM definition, unchanged — gated-batch
does not define a second notion of "reviewed".

### Condition 1 — `merge_hold`

Pure boolean read. `true` unconditionally blocks the merge regardless of LGTM status, `merge_after`,
or `merge_mode`. This is the direct "flag to not merge" mechanism the ADR exists to add.

### Condition 2 — `merge_after` resolution

Each entry in `issue.merge_after` is an issue number. It is **satisfied** when that issue's
`queue.json` `status` is `merged` **or** `closed` — the identical `merged OR closed` rule
`depends_on` already uses (`queue-dag.md` Step 2, rule 2). Closed-not-merged (wontfix/duplicate)
still counts as resolved; this is the fix for the predecessor-closed deadlock class. All entries
must resolve; an empty `merge_after` array (the default, `[]`) is vacuously satisfied — matches
`depends_on`'s empty-array semantics exactly.

### Condition 3 — gated-batch sibling wait

Only evaluated when `config.json.merge_mode == "gated-batch"` (`"immediate"` skips this condition
entirely — the loop above never enters the `if` body, so immediate-mode campaigns pay zero extra
cost). "Siblings" means every `queue.json` issue matching the campaign's configured scope
(`scope_milestone` / `scope_labels`) **and** not already `closed` or `merged`, computed via
`readScope(config)` + `issueMatchesScope(issue, scope)` from `scripts/forge-scope.ts` — the same
scope mechanism `forge-sync.md` already uses for issue ingest/completion counting. Do not build a
second scope-matching mechanism; call this exported function directly.

**Closed-sibling exclusion**: an in-scope issue closed as wontfix/duplicate never had a PR and can
never satisfy `isLgtm()` (`review-core.md` requires an actual completed reviewer run). Without
exclusion, one ordinary closed issue would permanently deadlock `all(isLgtm(...))` for the
**entire** scope — the identical deadlock class Condition 2's `merged OR closed` rule already fixes
for `merge_after`, extended here to the sibling set. `merged` siblings are excluded for the same
reason (already done, nothing further to wait for).

**Data shape note**: `issueMatchesScope` expects a forge-shaped issue —
`{ milestone?: { title }, labels?: { name }[] }` — not `queue.json`'s native shape.
`asForgeIssue(queueIssue)` is the trivial adapter:
`{ milestone: queueIssue.milestone ? { title: queueIssue.milestone } : undefined, labels: queueIssue.labels.map(name => ({ name })) }`,
reading the `milestone`/`labels` fields `forge-sync.md` § 5 now syncs onto every `queue.json` issue
every turn (`queue-dag.md` Field rules). This is a shape adapter only — it does not duplicate
`issueMatchesScope`'s matching logic, and it deliberately reads the turn-cached queue fields rather
than making a live `gh issue view` call per sibling, so Condition 3 stays a pure in-memory check
over already-synced state.

The condition is satisfied only when **every** in-scope issue satisfies `isLgtm()`. A scope of
exactly one in-scope issue makes this vacuously true (nothing else to wait for) — gated-batch
degrades to immediate-mode behavior for a single-issue scope.

**Scope is re-evaluated every orchestrator turn**, not frozen when the batch wait begins — the same
design already used for wave computation (`queue-dag.md` Steps 4-5). An issue entering or leaving scope
mid-wait (label added/removed, milestone reassigned) is picked up naturally on the next
`mergeEligible` evaluation; there is no separate "batch snapshot" state to keep in sync. Per
ADR-005's Key Assumptions "Oversimplified" marker, this is the intended design, not an omission.

## 2. Cross-graph cycle detection

Run at the forge-sync boundary, every orchestrator turn (fail-fast — never
discovered only when a merge is attempted). Build one directed graph from the
**union** of two edge sets read from `queue.json`:

- `depends_on` edges (issue → each entry in its `depends_on`)
- `merge_after` edges (issue → each entry in its `merge_after`)

Detect cycles with the same topological-sort technique `queue-dag.md` Steps 4-5 already uses for wave
computation (Kahn's algorithm or DFS with a recursion stack) — do not add a second cycle-detection
implementation; the two graphs share detection logic even though `depends_on` and `merge_after`
remain distinct fields with distinct semantics (implementation-start gate vs. merge-time gate).

On detecting a cycle involving issues `A` and `B` (self-referential — `A`
listing itself — is a degenerate 1-node cycle of the same class):

1. Set `status: blocked` on **both** `A` and `B` (every issue on the cycle, if longer than 2).
2. Set each one's `notes` to `merge-order cycle with #N` (`N` = the other
   issue's number; for cycles >2 nodes, name the next node in the cycle).
3. Surface via the existing `AskQuestion` user gate (`coordinator.md` / `orchestrator.md`) — never silently deadlock or auto-resolve a cycle. Conforms to `clarify-gates.md` § Gate Content Contract (R-003), merge escalation gate class: Why is that a merge-order cycle cannot resolve itself — picking an edge to break is the owner's call; Evidence is the cycle's issue numbers and their `merge_after`/`depends_on` edges (`coordinator.md`'s "Resolving Blockers" § merge-order-cycle bullet presents the same edges — cross-referenced there, not restated).

This step is consulted (by pointer) from `forge-sync.md`'s sync sequence — the
algorithm lives here once; `forge-sync.md` does not duplicate it inline.

## 3. Forge-drift reconciliation

Also run during forge-sync, every turn. For every issue where `merge_hold == true` **or**
`merge_after` has at least one unresolved entry (Condition 1 or Condition 2 above would currently
return `false`), check whether its PR was merged anyway, outside blackhole's control:

```
gh pr view <pr_number> --json state,mergedAt
```

If `state == "MERGED"` (`mergedAt` non-null) despite the hold/unresolved predecessor, that is
**drift**: the merge already happened and cannot be undone. Reconcile `queue.json` to match forge
reality (`status: merged`, `phase: done` — same as any other externally-observed merge, per
`forge-sync.md` § Reconcile existing queue entries), then attribute and log using the `merged_by`
field (`queue-dag.md` Field rules — set **only** by `phase-loop.md` § Merge protocol step 4, in the
same atomic write as `status: merged`; deliberately **not** `status: in-flight`, which reflects
concurrent worker activity unrelated to who actually called `gh pr merge` and is ambiguous in both
directions — it is set for any active review/implement work, not merge attempts specifically, and it
flips to `merged` in the same turn a real internal violation would occur):

- **`merged_by == "blackhole"`** (the marker was set — blackhole's own orchestrator executed step 4
  despite step 0 saying stop, proving step 0 was bypassed or buggy): log **`V-MERGE-01` (BLOCK)** —
  a genuine internal process violation, blocks the campaign turn until acknowledged (per
  `blackhole-vcodes.md`'s BLOCK severity contract: fix or escalate to the user with justification).
- **`merged_by` absent** (blackhole never executed step 4 for this issue — it was structurally
  impossible for blackhole to do so while step 0 holds, so the merge came from outside): log
  **`V-MERGE-02` (WARN)** — an external actor (human via the forge UI, a different tool) merged the
  PR outside blackhole's control.

**`merge_mode: leave-open` carve-out** (ADR-006): for issues where
`config.json.merge_mode == "leave-open"`, an externally-observed merge
(`gh pr view --json state,mergedAt` showing `MERGED`) is **not** drift — it is the designed
completion path (a human merges the LGTM'd PR blackhole intentionally left open). Do not log
`V-MERGE-01` or `V-MERGE-02` for these issues; reconcile `queue.json` to `status: merged`,
`phase: done` via the existing generic forge-sync reconciliation path (`forge-sync.md` § Reconcile
existing queue entries) with no V-code logged. This carve-out takes precedence over the
`merged_by`-attribution bullets above, which classify drift only for non-`leave-open` issues.

Both cases are audit-only: the ledger row records what happened, it does not and cannot reverse the
merge. This single detection point (§3) is the sole trigger for both `V-MERGE-01` and `V-MERGE-02` —
they are not two separate checks, only two attributions of the same drift observation.

**Restack on observed human merge (ADR-026 D6):** when this section observes a `leave-open`
externally-observed merge (the carve-out branch above), rescan the campaign's other open PRs and
re-run Step 0.5's existing conflict preflight (`merge-conflict-protocol.md` § Trigger — Step 0.5)
against `target_branch`'s new HEAD for each. A PR that would now conflict against the freshly-merged
`target_branch` is restacked by spawning `implementer` in conflict-resolution mode
(`merge-conflict-protocol.md` § Worker delegation) — the identical mechanism Step 0.5 already
uses; no new resolution mechanism is added here. This closes the gap where a `leave-open` PR
merging externally could silently stack a conflict onto sibling PRs that no scheduled Step 0.5
run would discover until their own merge attempt.

## 4. Gated-batch merge execution — one PR at a time

Once Condition 3 (§1) has been satisfied for all in-scope issues (every
sibling reached LGTM), the batch does **not** merge as a single atomic
multi-PR operation. Compute the merge order and execute sequentially:

1. Take the in-scope, now-all-LGTM issue set.
2. Topologically sort it on `merge_after` edges (same technique as § 2's cycle-detection graph,
   minus cycles since § 2 already guarantees none remain unresolved at this point).
3. For each issue in that order: re-check `mergeEligible(issue)` (a `merge_after` entry may resolve
   mid-batch as earlier PRs merge), then run the normal `phase-loop.md` § Merge protocol for that
   one PR (merge method per `merge-risk.md`; `phase-loop.md` steps 1-2 may be satisfied by § 9's batch verdict when opted in), then persist `queue.json` (`status: merged`, `refreshed_at` bump)
   **before** moving to the next issue in the order. Before each merge, read the check verdict of
   `target_branch`'s tip (`scripts/ci-verdict.ts`) and stop the sweep when it is red, pending or
   unreadable: individually green PRs can turn the target red together, and the next merge must not
   stack on a red base.
4. If the merged PR had open stacked children, run step 4.6's recovery (§ 7) for each of them
   inside this loop, before the next issue's turn. A recovered child gets a new head, so it must
   re-reach CI green before its own turn in the batch. That costs one CI cycle per stack level;
   collapsing a chain into one merge is a follow-up, not part of this procedure.

Persisting after each merge — rather than issuing every `gh pr merge` as one batch — makes a mid-batch failure resumable: the next orchestrator turn picks up `mergeEligible()` right where it left off (merged predecessors stay resolved), with no rollback logic needed for already-landed PRs.

### File-backed merge train

`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-train.ts step --queue <file> [--json] [--config <path>]` runs the per-PR
loop above as one idempotent step per call, so a restart resumes from the queue file instead of
from memory. `scripts/merge-train.ts` and `scripts/lib/merge-gate/merge-train.ts` are the SSOT
for the lock, the classification (ready, waiting, stuck, blocked) and the state transitions.

- **Queue file** (`.blackhole/merge-train.json`): `version`, `repo`, `merge_command` (an argv
  array with `{pr}` and `{head}`, spawned without a shell), optional `stuck_after_minutes`,
  `drift_exit_code`, `transient_exit_code` (opt-in, no default; must not collide with `drift_exit_code`
  or `124`) and `target_branch` (default `main`), and `prs[]` (an entry may carry `stacked_into`, § 8's
  stacked-merge opt-in for that one PR; remove it once the child is retargeted to `target_branch`, or
  the assertion refuses it). § 8 keeps that opt-in out of campaign state; the queue file holds it
  because it names one PR and one base, and any other base is refused. The caller orders `prs[]`; `mergeNextOrder` can feed it.
- **PR readiness & stuck timer**: `pr-readiness.ts` checks every configured gate workflow
  (`gate_workflow` plus optional `gate_workflows`) and emits `checks-pending` by default whenever any
  other non-ignored check run is not `COMPLETED` (configure `merge_ready.ignored_checks` to exclude
  noisy checks). A non-gate check or workflow run that failed (`ci-verdict.ts` rules, ignored and
  replaced runs excluded) is `checks-failed:<names>`, which `classifyPr` blocks. Cancelled counts as
  failed, except when a successful run of the same workflow, event, branch and PR passed that job name, or
  what an unexpanded name stands for. When only workflow runs are readable (check runs refused), a job the
  successful run skipped is not seen, and a failed run does not block if every failed
  job in it matches `ignored_checks`; if its jobs cannot be read, it blocks. `classifyPr` routes `gate-absent`, `checks-pending`, `checks-truncated`, and
  `checks-unreadable` through `stuck_after_minutes` (`gate_absent_since`) so persistent stalls reach
  `stuck` rather than waiting forever.
- **Target health**: before the write-ahead `merging` persist, `step` reads the check verdict of
  `target_branch`'s tip (the `ci-verdict.ts` selection, with the tip's workflow runs when a check did not pass; a cancelled `workflow_dispatch` run cannot be proved replaced and stays red; `ignored_checks` applies as for PR readiness; `required_checks` applies only for the
  names that ran on the tip, since a pull_request-only check such as `pr-lint` never runs there, and
  a tip where none of them ran is pending with `missing_config`, failing closed whatever else is green, unless a gating check there is red). When `merge_ready.ignored_paths` is set and no required check ran on the tip (and no check there is red), `evaluateTargetHealth` walks back through up to 10 consecutive commits touching only `ignored_paths` to judge the last non-ignored commit (failing closed on red checks, truncated file lists, non-ignored files, or unreadable reads). Under `merge_ready.target_health_policy: "strict"` (default) only green lets the merge proceed; under `"red_only"`, `pending` is allowed while `red`, `unreadable` and a `pending` with `missing_config` (a required check that never ran on the tip) still hold every
  ready PR `queued` and return `action: none` with `target: {branch, state, reason}`, where `state`
  is `red`, `pending` or `unreadable`. A later call merges once the target clears.
- **Gates `step` enforces**: an open, mergeable PR that is not a draft (a draft waits); every gate workflow passing; no failed or pending
  non-ignored check run; no `needs-chef` label; § 8's pre-merge base assertion against `target_branch`
  (or the entry's `stacked_into`); a fresh owner approval on a PR carrying the pending label; and the
  target health above.
- **Gates it does not run**, left to the caller or `merge_command`: `mergeEligible()` (the caller fills
  and orders `prs[]`), and from `phase-loop.md` § Merge protocol the pipeline verdict, stacked-child tip
  capture and repair, native stack guard, local HEAD match, review artifact promotion, `merge-risk.md`'s
  classification and merge method (`step` only reads an existing `needs-chef` label), and post-merge
  landing verification. Legacy commit statuses are not read. `merge_command` receives only
  `{pr}` and `{head}`, so one that asserts the base itself is not told about `stacked_into`.
- **Merge command exits**: 0 merged, 124 gate timeout (one rerun), `drift_exit_code` base drift
  (one rebase through `updatePrBranch`, never on an owner-gated PR), opt-in `transient_exit_code`
  (re-queued up to `MAX_TRANSIENT_RERUNS` = 3 times via `transient_reruns`, then blocks), anything else blocks the PR.
- **Exit codes**: 0 for every verdict (blocked, stuck and `locked` are data), 1 for an invalid
  queue file or a refused state write, 2 for usage.

## 5. Review artifact presence + content gate (ADR-021 D3, issue #445; content check issue #806)

When `docs_governance.enabled` resolves `true`, an
LGTM'd issue's PR must contain the promoted review artifact, and that artifact's content must
agree with the live findings ledger, before `mergeEligible(issue)` may proceed to
`phase-loop.md` step 4 (`gh pr merge`):

```
function reviewArtifactPresent(issue, pr_diff_paths, config):
    if resolve(config.docs_governance.enabled) != true: return true  # default: config-template.md
    expected = deriveReviewTargetPath(issue.title, issue.number)  # scripts/lib/concern-slug.ts
    return expected in pr_diff_paths
```

Presence alone is existence-only and does not catch a committed artifact whose content has drifted
from the ledger (wrong verdict, a dropped `### Deferred` section — PR #773's actual failure mode).
`mergeReadinessForReviewPromotion()` (`scripts/lib/merge-gate/review-artifact.ts`) therefore also
runs `reviewArtifactContentMatchesLedger()` once presence has already passed: it re-renders the
expected markdown via `renderReviewMarkdown()` (`scripts/lib/promote-review-artifact.ts:112`), a
pure function of the findings ledger — an input the promoter does not control, unlike the
manifest-based check this replaced (`manifestHasReviewRoute` was removed outright, issue #806: it
verified an input the party being checked itself wrote). The committed file's own `created:`
frontmatter date is extracted and passed back in as the re-render's `today` override, so a
cross-midnight gap between promotion and verification never causes a spurious mismatch — the only
two things that can differ are actual content.

Mechanical check: `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/check-review-artifact.ts --config <abs>
--issue <N> --title <title> --ledger <abs findings-ledger.json> --pr <P> --branch <branch> --head
<sha> --repo-root <abs repo-root> --diff-file <abs paths.txt>` — `--head` is the reviewed head
passed to promotion, not the post-promotion head (`implementer.md` § Promote Review Artifact);
`--cwd` MUST equal `--repo-root` (issue #798 — pins the entry file and every transitive relative
import to the tree named by `--repo-root`, closing the cwd-vs-repo-root module-resolution divergence
rather than only detecting it). Every path-shaped flag must be absolute (`path.isAbsolute()`), or
the CLI exits `2` with its usage message (issue #806 AC4; sidesteps the #798
cwd-relative-*argument*-resolution hazard class rather than sequencing behind it). Failure (missing
file, or content mismatch against the ledger re-render) is a **hard stop** at merge step 2.5 — same
class as a missing plan manifest declaration at implement time (`implementer.md` § Carry Staged
Artifacts). Inert when either governance flag is `false`.

## Review independence (unconditional)

Not gated by `docs_governance`. `review-aggregate.ts --reviewer-agent <type>` refuses a type outside
`GIT_CAPABLE_REVIEWER_AGENTS` (`scripts/lib/merge-gate/review-independence.ts`). At merge steps 2.5 and 2.7
(consumer `merge-pr.sh` / Pattern B included), `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/check-review-independence.ts --ledger <abs
findings-ledger.json> --pr <P> --head <sha> --reviewed-head <sha> --repo-root <abs repo-root>` exits
`1` for each `BLOCK`/`WARN` row of the PR with status `wrong`, `intentional` or `not-worth` whose
latest `recheck[]` entry is not from a git-capable `reviewer_agent` at the rechecked head (verdict not
`not_fixed`); exit `2` is usage or an unreadable ledger. The rechecked head is `--reviewed-head` when
`promotionGap()` accepts `--head` as a promotion of it, else `--head`. `--cwd` equals the repo root,
`--head` is the PR's current head (step 2.7: `<green sha>`), `--reviewed-head` the reviewed head. It does not catch a
wrong `--reviewer-agent`, a forged current-head entry, a null `pr_ref` (aggregate run without `--pr-ref`), or a merge path that never runs the CLI.

## 6. `pipelineVerdict(pr, queue) -> "lgtm" | "needs_changes" | "not_detected"` (ADR-026 D2)

Merge-readiness is independent of `merge_mode`; who merges is not (`merge_mode` names only the
merge **actor** — `phase-loop.md` § Merge protocol's trigger paragraph). This function is C1 of
the 3-criteria merge-ready gate (C1 pipeline verdict, C2 no conflict — Step 0.5, C3 CI green —
step 1); it is invoked from `phase-loop.md`'s Merge protocol as a new discrete **Step 0.6**,
between the existing Step 0.5 conflict preflight and step 1's CI-wait — mirroring the Step 0.5
precedent exactly (ADR-023 added a new discrete step for C2 rather than a 4th `mergeEligible()`
condition; C1 follows the same shape, never a fourth `mergeEligible()` condition).

```
function pipelineVerdict(pr, queue):
    if not queue.pipeline_detection.actionman_workclaude:
        return "not_detected"

    facts = queue.issues[pr.issue].pr_facts     # written by scripts/forge-sync.ts; re-run it after every push
    read = facts.verdict_read                    # absent on a forge that cannot date a label
    if read and read.head != pr.headRefOid:
        return "not_detected"                    # facts are of an older head

    if facts.verdict == "LGTM":
        return "lgtm"
    if facts.verdict in ("NEEDS_CHANGES", "CRITICAL_ISSUES"):
        return "needs_changes"
    return "not_detected"   # pipeline installed but hasn't verdicted this HEAD yet
```

The verdict is `pr_facts.verdict` from the forge sync, never the labels read by hand. On GitHub the
sync dates the label (its `labeled` event against the time the head reached its branch, as owner
approval is dated): a label older than the head, or one it cannot date, records `null`. The one
exception is an `LGTM` whose head moved while the entry awaits the artifact promotion (`forge-sync.md`
§ 5). Gitea and GitLab cannot date a label, so there the label is taken as it stands. `not_detected` is also the result when the
pipeline is installed (`queue.pipeline_detection.actionman_workclaude: true`) but has not yet
posted any verdict on the current HEAD — the merge protocol treats this the same as "no pipeline"
for this turn (proceeds to Step 1) and re-checks next turn; it does not block indefinitely on a
bot that has not run yet.

### Fix-loop routing on `needs_changes`

When Step 0.6 returns `needs_changes`, the orchestrator routes exactly like `ci-diagnosis.md`'s
existing CI-genuine-failure path — the identical `review_iteration` counter and escalation table
(`review-core.md` § Review convergence), a third consumer of an existing mechanism, never a
parallel counter (`V-INT-02`/`V-DRY-01`):

1. **`queue.json`**: set `phase: implement`, `status: ready`, `review_iteration += 1` for the issue.
2. **STOP** merge protocol steps 1–5 for this turn — do not attempt `gh pr merge`.
3. **Spawn implementer** on the next scheduling pass with the pipeline's comment content as the
   Objective — apply the findings via the implementer's existing standard workflow (never a
   bot-invoking slash comment, see `implementer.md` § ActionMan/Workclaude Discipline).

| `review_iteration` | Action |
|---------------------|--------|
| 0–2 | Auto-fix via implementer → re-check `pipelineVerdict()` on the new HEAD |
| >= 3 | `rethink` — stop auto-fix and escalate to coordinator (`AskQuestion` via `askOrPark()`, `clarify-gates.md` § C3 adapter); see `review-core.md` § Review convergence rule 1 |

`lgtm` and `not_detected` both proceed to step 1 unchanged (two-criteria run when `not_detected`).

## 7. Stacked-child tip capture and post-merge repair (issue #794)

Stacking is the only behavior (`queue-dag.md` Step 3b); this section owns how a stack is repaired, not whether one exists.

A squash-merging repo collapses a parent PR into one commit, so a child PR stacked on that parent
shares no history with the base ref the moment the parent lands: the child goes `mergeable: false`
while its own diff silently absorbs the parent's files, and a reviewer opening it sees work that is
already on the base branch. The repair is a retarget followed by a **replay merge**, never a
history rewrite: one new commit on the child whose tree is a three-way merge of the target branch
into the child with `<parent-tip>` as the merge base, published as a fast-forward push. A parent
merged with a merge commit needs no commit at all (retarget only). `<parent-tip>` is best captured *before* the
parent merges, which is why this section owns an obligation at stack-creation time and not only at
merge time. A child with no recorded tip (an owner or cross-session PR, an external `stacked_on_pr`
parent, a parent squashed by someone else) is not stuck: `repair` derives the base from the parent
PR's `head.sha`, which `refs/pull/<N>/head` still resolves after the branch is deleted, as the
merge base of the child and that head, and refuses a base already on the target under a head that is not. A recorded tip always wins, and is refused when the readable head does not descend from it.

Both obligations are mechanized by `scripts/stack-repair.ts`; only the judgment lives here.

**At stack creation** — whenever an issue's PR is opened against a sibling issue's branch instead
of `config.target_branch` — record `stacked_on` + `parent_tip_sha` on the child's `queue.json`
entry (`queue-dag.md` Field rules) and surface the squash-merge warning:

```
bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-repair.ts capture --queue <abs queue.json> \
  --repo-root <abs repo-root> --child-issue <N> --parent-issue <M> --repo-slug <owner/repo> --forge <config.forge> --apply
```

Dry-run without `--apply`. The write goes through `blackhole-state.md` § Write protocol's
state-write-guard and belongs to the orchestrator alone (§ Single-writer invariant) — a worker
never runs it with `--apply`. The warning it prints is graded: a repo that also allows merge
commits has an escape hatch for this stack, a squash-only repo does not.

**Around the parent's merge** — `phase-loop.md` Step 0.7 confirms every open child's tip is
recorded *before* step 4 merges, and its step 4.6 runs the repair per child afterwards:

```
bun run --cwd <abs child worktree> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-repair.ts repair --queue <abs queue.json> \
  --repo-root <abs child worktree> --repo-slug <owner/repo> --base <target branch> \
  --parent-issue <M> [--child-issue <N> --apply] [--forge <config.forge>]
```
On Gitea each recovery prints a `ci-retrigger:` line (push-only; `forge-channels.md` § Operation table).

**Recovery route per merge mode and landing.** The command is the same for each child
(`bun run --cwd <abs child worktree> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-repair.ts <command> ...` with the flags above);
the landing (merge commit, squash, rebase or closed unmerged) is classified by the script from git
ancestry and the forge state, so the orchestrator never guesses it. The mode decides the trigger
and what the child waits for. Every cell names a command and its HITL route (an `AskQuestion`
with an R-003 executive summary, `clarify-gates.md` § Gate Content Contract) for a non-zero exit.

| Mode and trigger | Parent merged with a merge commit | Parent squash-merged | Parent rebase-merged | Parent closed unmerged | Parent folded into top PR |
|---|---|---|---|---|---|
| `immediate`: phase-loop.md step 4.6, right after step 4.5. same turn, before the child's review or CI wait | `repair --apply --child-issue <N>`: retarget only, no commit, no push. HITL: a failed retarget read-back: AskQuestion, retry or hold the child | `repair --apply --child-issue <N>`: replay merge with the recorded parent tip, fast-forward push. HITL: a replay conflict: AskQuestion, resolve through merge-conflict-protocol.md § Worker delegation or hold | `repair --apply --child-issue <N>`: replay merge with the recorded parent tip, fast-forward push. HITL: a replay conflict: AskQuestion, resolve through merge-conflict-protocol.md § Worker delegation or hold | `repair --apply --child-issue <N> --parent-state closed-unmerged`: replay against the parent's own base, removing the parent's lines. HITL: a conflict, noted stack-parent-abandoned:#<P>: AskQuestion, keep the parent work, unstack or close the child | `repair --apply --child-issue <N>`: skip replay — parent commits are carried by the top folded PR; no commit, no push. HITL: none needed unless the top folded PR is closed or missing: AskQuestion, verify fold target or hold |
| `gated-batch`: merge-gate.md § 4 per-issue loop, after each parent's merge. the recovered child re-reaches CI green before its own turn in the batch | `repair --apply --child-issue <N>`: retarget only, no commit, no push. HITL: a failed retarget read-back: AskQuestion, retry or hold the child | `repair --apply --child-issue <N>`: replay merge with the recorded parent tip, fast-forward push. HITL: a replay conflict: AskQuestion, resolve through merge-conflict-protocol.md § Worker delegation or hold | `repair --apply --child-issue <N>`: replay merge with the recorded parent tip, fast-forward push. HITL: a replay conflict: AskQuestion, resolve through merge-conflict-protocol.md § Worker delegation or hold | `repair --apply --child-issue <N> --parent-state closed-unmerged`: replay against the parent's own base, removing the parent's lines. HITL: a conflict, noted stack-parent-abandoned:#<P>: AskQuestion, keep the parent work, unstack or close the child | `repair --apply --child-issue <N>`: skip replay — parent commits are carried by the top folded PR; no commit, no push. HITL: none needed unless the top folded PR is closed or missing: AskQuestion, verify fold target or hold |
| `leave-open`: merge-gate.md § 3 externally-observed merge, at turn start. same turn; the child's delivered-at-LGTM note is revoked until recovery and CI finish | `repair --apply --child-issue <N>`: retarget only, no commit, no push. HITL: a failed retarget read-back: AskQuestion, retry or hold the child | `repair --apply --child-issue <N>`: replay merge with the recorded parent tip, fast-forward push. HITL: a replay conflict: AskQuestion, resolve through merge-conflict-protocol.md § Worker delegation or hold | `repair --apply --child-issue <N>`: replay merge with the recorded parent tip, fast-forward push. HITL: a replay conflict: AskQuestion, resolve through merge-conflict-protocol.md § Worker delegation or hold | `repair --apply --child-issue <N> --parent-state closed-unmerged`: replay against the parent's own base, removing the parent's lines. HITL: a conflict, noted stack-parent-abandoned:#<P>: AskQuestion, keep the parent work, unstack or close the child | `repair --apply --child-issue <N>`: skip replay — parent commits are carried by the top folded PR; no commit, no push. HITL: none needed unless the top folded PR is closed or missing: AskQuestion, verify fold target or hold |

`scripts/lib/stack-lifecycle.ts` `recoveryRoute` is the source of these cells, and its test fails
when this table drifts from it.

**Review after recovery.** The repair prints `review_carry: true|false`. `true` means the child's
own patch-id is unchanged across a conflict-free replay, so the earlier review still applies and
`phase-review.md` carries it instead of spawning a reviewer; `false` means a review round is needed.
CI runs on the new base either way.

**Fix-round propagation is lazy.** A fix-round push to a parent is not merged into its children.
The child's three-dot diff against its parent branch does not change, so it is propagated only when
the child is `CONFLICTING` against the parent (`stack-repair.ts restack --apply`), or at the
parent's merge (the table above).

Planning is a read over `queue.json`, so a dry run covers every child at once; `--apply` is
per-child and requires `--child-issue`, because the replay fast-forwards the child branch locally and so
`--repo-root` must be that child's own worktree (`wt-<child>`, or under `route.worker_isolation`, the child's isolation worktree (`phase-implement.md` § Blocked worktrees)), never the main clone.

Three things the script refuses rather than guesses, each a case where proceeding would look like
success:

- a child with no recorded `parent_tip_sha` whose parent PR head cannot be read or fetched (no parent PR on its stack edge, a forge read failure, `refs/pull/<N>/head` gone) — nothing is derived, so nothing is guessed;
- a recorded tip that is not an ancestor of the child branch — the replay merge would drop or
  duplicate the parent's work;
- a retarget whose read-back `base.ref` does not equal the base. The PATCH's exit status is not
  evidence that it applied, so a PATCH that returns success is always followed by a read-back; a PATCH
  that errors fails the retarget closed, with no read-back. The retarget uses the REST form
  (`gh api -X PATCH repos/{owner}/{repo}/pulls/{N} -f base=<base>`; `gt api -X PATCH repos/{owner}/{repo}/pulls/{N} --input -` on Gitea), never `gh pr edit --base`,
  which on a repo with classic Projects enabled exits from a GraphQL deprecation before applying
  anything — the same CLI limitation `implementer.md` § Verify & Open PR already records for
  PR-body edits.

Repair success is measured, not assumed: the child's changed-file count against the base after the
replay must equal the count from the recorded parent tip to the child head measured before it —
the same number the PR showed while its base was still the parent branch.

**Has the parent landed?** Ask the forge, never git history: a squash or rebase landing is not an ancestor of the base, so waiting on ancestry never ends.
Never run `git merge-base --is-ancestor <parent head> origin/<base>` to decide landing. Run `bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-repair.ts parent-landed --repo-slug <owner/repo> --forge <config.forge> (--parent-pr <P> | --queue <abs queue.json> --child-issue <N>)`;
it prints `{"parentPr","state","landed","mergedAt","mergeCommitSha"}` and exits `0` merged, `1` open, `4` closed unmerged (the abandoned column above), `3` unreadable
(a waiter retries next turn, never reads `3` as open or landed). `repair` reads the same state.

Asserting the PR base before merging, and verifying the base branch afterwards, are a separate
concern — § 8 below, cited here and not restated. This section owns
only the stacked *children* of a merging parent.

## 8. `assertPreMergeBase(baseRefName, targetBranch, stackedInto)` + `verifyPostMergeLanding(pr, targetBranch)`

Merge eligibility decides *whether* a PR may merge; until this section, nothing decided *what it
merges into*. A stacked PR — base a sibling feature branch — produced output indistinguishable
from a merge onto the campaign base, and `queue.json` then recorded a landing that never reached
`target_branch`. Stacking stays legitimate; the silence around it does not. § 7 owns the stacked
*children* of a merging parent; this section owns the base the merging PR itself lands on.

**Native stack guard**: a PR that is a member of an open GitHub native stack merges only as the bottom of its stack and is never retargeted (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/native-stack.ts guard --action merge --pr <N> --repo-slug <owner/repo> --repo-root <abs>`, ADR-078; ADR-051 D4 is unchanged for Blackhole's own actions). The bottom uses `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-stacks.ts merge` (`merge-async` polled to `merged` or `pending`, never marking `pending` as merged). The top PR of a native stack can leave it for a fold with `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-stacks.ts merge --fold` (checked by `guardNativeMember('fold', pr)`): it sends `DELETE repos/<repo>/stacks/<n>`, an endpoint with no observed contract (ADR-078 amendment, 2026-12-11), and reports the stack dissolved only when a membership re-probe shows the PR left it, then advises sync merge transport. The caller retargets the top PR to `target_branch`. A native member is not repaired by replay: after the bottom merges GitHub retargets and rebases the next member itself (ADR-078 D5), so § 7's replay is skipped for children that remained in the same native stack (`nativeChildSkipsManualRepair`, `scripts/lib/native-stack.ts`).

**Pre-merge assertion** (`phase-loop.md` § Merge protocol **Step 0.8**). Read the PR's `baseRefName`
and require it to equal `config.json`'s `target_branch`. A different base proceeds only when
`--stacked-into` **names the branch being landed into**. That flag asserts where this one merge
lands; it is a per-merge assertion, not a stacking toggle (stacking is the only behavior,
`queue-dag.md` Step 3b); an opt-in naming any other branch, and an unreadable `baseRefName`, both
refuse. Refusal is a hard **STOP** for the turn, the same class as § 5's review-artifact stop — no
V-code and no ledger row of its own.

**Post-merge landing verification** (`phase-loop.md` § Merge protocol **step 4.7**). A
`git log <target_branch> --grep=#<PR>` miss is proof the merge did not land there, never evidence
of replication lag. The tolerance for lag is spent as a bounded retry budget inside the script,
and its exhaustion is terminal: the orchestrator is left no verdict meaning "tolerate the miss".

Mechanical check for both halves (ADR-003 — the judgment is above, the arithmetic is not here):

```
bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-base-guard.ts --mode pre-merge --base-ref <baseRefName> --target-branch <target_branch> [--stacked-into <branch>]
bun run --cwd <abs repo-root> "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-base-guard.ts --mode post-merge --pr <N> --target-branch <target_branch> --repo-root <abs repo-root> [--attempts <N>] [--interval-ms <N>]
```

Exit `0` proceed, `1` refuse (reason on stderr), `2` malformed usage — the same exit-code
contract `state-write-guard.ts` already uses (`blackhole-state.md` § Write protocol) — plus a
fourth, `3`, which the state guard has no analogue for because it reads a file rather than a
remote: **the verification could not be run at all**. A `git fetch` or `git log` that exits
non-zero, and a `target_branch` that resolves to no ref, all report `3`. Keeping that case out
of `1` is the whole point: a transport failure read as "the merge did not land there" would be
promoted to proof by step 4.7, and read as `0` it would certify a landing nobody checked. `3` is
terminal for the turn like `1`, but it says *re-run me*, not *the merge went somewhere else*.

Retry defaults are 3 attempts 20 s apart, each preceded by its own
`git fetch origin <target_branch>`, so a retry can actually change the answer; a failing fetch
ends the run at once with `3` rather than spending the remaining budget re-reading a local ref
the fetch never refreshed. `scripts/lib/merge-gate/merge-base.ts` holds the assertion, the
subject match, and the loop.

**Recording where it landed.** `merged_into` (`queue-dag.md` Field rules) is written by step 4.7
once the landing is *verified*, not by step 4, which knows only that the merge was attempted.
`mergedIntoVerdict()` reports `base` / `other` / `unknown`; an absent value is `unknown`, never
inferred as the base ref, so neither a failed verification nor a row predating the field is
mistaken for a verified base-ref landing.

## 9. Batched verification — opt-in, one consumer run per merge batch

Off by default. Both `wave_scheduling.pr_sizing.batch_verify` (the owner's opt-in) and
`wave_scheduling.pr_sizing.batch_gate_allows` (the consumer attests its gate tolerates a combined
run) must be `true`; either absent or `false` leaves `phase-loop.md` steps 1-2 per PR, unchanged.
Independent of `pr_sizing.mode`. `scripts/lib/merge-gate/batch-verify.ts` is the SSOT for who may
batch and what a verdict entitles; the orchestrator does the git and CI work and passes verdicts in.

1. **Plan.** `bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-batch.ts plan --config <abs consumer repo>/.blackhole/config.json --target-branch <b> --candidates <json>`
   (`--cwd` moves to the plugin root, so the consumer config path is absolute; one
   `{pr, issue, head_sha, base, stacked_on, eligible}` per merge-ready PR). Exit 1 (refused config) or 2
   (usage, a `head_sha` that is not 40-hex) means the per-PR path. `mode: "batch"` needs two or more members
   whose `mergeEligible` is true, whose base is `target_branch` and that are not stacked; every other PR is in
   `excluded` and takes the per-PR path.
2. **Verify once.** Build a throwaway integration ref of the member heads on the current
   `target_branch` tip, never pushed to `target_branch`, run the consumer gate on it once, and record
   each member's head SHA as the run saw it. Immediately write a **batch receipt** pinning that base:
   `merge-batch.ts receipt --integration-base-sha <tip> --target-branch <b> --batch-heads <json> --members <json>`
   (`integration_base_sha` is the `target_branch` commit the integration was built from). The
   orchestrator persists that JSON for every later `settle` on this batch.
3. **Settle.** Re-read `gh pr view <n> --json headRefOid` for every member right before each call and pass
   those values as `members[].head_sha`; plan-time heads are never reused. Read `target_branch`'s current
   tip and pass it with the receipt's `integration_base_sha`:
   `merge-batch.ts settle --members <json> --target-branch <b> --batch <green|red|pending> --batch-heads <json> --integration-base-sha <sha> --target-branch-tip <sha> [--singles <json>]`
   re-applies the plan's exclusions (an excluded member, or fewer than two members, never enters `merge`).
   - **Integration-base guard**: when `target_branch_tip` differs from `integration_base_sha`,
     `settle` voids the batch for every member (`verify_singly`) — the combination was verified on a
     base that has since moved, so no member may merge on the old verdict.
   - **Stale-verdict guard**: a green batch merges its members only when every member's current head is a
     40-hex SHA equal to the head the batch ran on. A moved, unrecorded or malformed head voids the verdict.
   - Red or void: every member lands in `verify_singly`; verify each per PR (steps 1-2) and call `settle`
     again with `--singles` and `--single-heads` (the head each single ran on); a green single merges only on
     that same current head, else the member stays in `verify_singly`. `merge` holds the green ones, `failing` the red ones, `pending` the rest.
4. **Merge** the `merge` list one PR at a time per § 4, steps 0-0.8, LGTM and step 4's automerge gate still
   per PR, pinned to the head `settle` was given: `gh pr merge <n> --match-head-commit <that sha>` (REST:
   `sha`). A head that moved since (a promotion commit included) is refused by the forge and the member goes back to
   the per-PR path. Name each `failing` PR in the issue note and
   `blocked` reason.
   - **Gate-dropout guard**: when a batch-settled member is refused at steps 0-0.8 (conflict, pipeline,
     review artifact, base assertion, automerge hold, and the like) after the batch went green, call
     `merge-batch.ts dropout --batch-merge-order <json> --dropped-pr <n> --already-merged <json>`. The
     remainder — every PR not yet merged, including those after the refused member in merge order —
     must be re-verified or re-planned; `dropout` never leaves them in `merge` on the stale batch verdict.

A red batch is a per-PR fallback, not a bisection: batches are small, so re-verifying each member is linear
and names the failing PR directly.

## Edge cases

| Scenario | Resolution |
|----------|------------|
| `merge_after: []` (default) | Condition 2 vacuously satisfied — matches `depends_on`'s empty-array semantics |
| `merge_after` entry has `status: closed` (not `merged`) | Satisfied — same `merged OR closed` rule as `depends_on` |
| `merge_after` entry's queue `folded_into` equals the top PR's own number | Satisfied: `scripts/stack-merge-after.ts` (`mapStackMergeAfter`) drops it from the top PR's list. `folded_into` is a PR number, never an issue number; the orchestrator writes it, and no script marks folded issues `done` |
| Self-referential or mutual cycle (`A merge_after [B]`, `B merge_after [A]`), including cross-graph via `depends_on` | § 2 cycle detector flags both, sets `status: blocked` on each with note `merge-order cycle with #N`, surfaced via `AskQuestion` (through `askOrPark()`, `clarify-gates.md` § C3 adapter) — never a silent deadlock |
| Gated-batch, exactly one in-scope issue | Condition 3's `all(...)` over a one-element set is vacuously true — identical behavior to immediate mode |
| Gated-batch, an in-scope sibling closed as wontfix/duplicate (never had a PR) | Excluded from Condition 3's sibling set (`closed`/`merged` excluded, mirroring Condition 2's rule) — does not permanently deadlock the whole scope's merges |
| `merge_hold: true` **and** an unresolved `merge_after` entry simultaneously | Either condition alone is sufficient to block; §1 short-circuits on Condition 1, so Condition 2 is never even evaluated — but the result is the same either way (see §1's ordering note) |
| PR merged externally while `merge_hold: true` (or `merge_after` unresolved), no `merged_by` marker | § 3 detects via `gh pr view --json state,mergedAt` on the next forge-sync; `merged_by` absent → logs `V-MERGE-02` WARN (external bypass) — audit only, the merge cannot be undone |
| PR merged while ineligible AND `merged_by: blackhole` marker present | § 3 detects the same way; `merged_by` present proves blackhole's own step 0 was bypassed; logs `V-MERGE-01` BLOCK instead of `V-MERGE-02` |
| `leave-open` PR merged externally after LGTM | Reconciled normally via forge-sync's generic externally-observed-merge path — no `V-MERGE-01`/`V-MERGE-02` logged (designed path, not drift; see § 3's `leave-open` carve-out) |
| Pipeline installed (`pipeline_detection.actionman_workclaude: true`) but has not yet verdicted the current HEAD SHA | `pipelineVerdict()` returns `not_detected` for this turn (§ 6) — proceeds to step 1 same as a genuinely undetected pipeline; re-checked next turn, never blocks indefinitely on a bot that has not run |
| Parent PR about to merge with an open stacked child whose `parent_tip_sha` was never recorded | `phase-loop.md` Step 0.7's dry run reads the parent PR head to derive the base and exits 0 when it can; when it cannot it exits non-zero and **STOPS** that issue's merge for the turn (§ 7) — capture the tip while the parent branch still exists |
| Parent PR merges with no open stacked children | § 7's repair is a no-op — Step 0.7 and step 4.6 both exit 0 immediately, no forge or git call made |
| `leave-open` PR under the merge-readiness dry run (§ Bypass note) | Step 0.5/0.6/1 (C2/C1/C3) all run; on all-green, `phase-loop.md`'s `mergeReady(issue)` (C1+C2+C3) gates the "delivered-at-LGTM" annotation together with `isLgtm(issue)` — no `gh pr merge` call regardless of outcome |
| PR base is a sibling feature branch, no stacked-merge opt-in | Step 0.8 refuses (§ 8) — hard STOP for the turn, naming both the PR's base and `target_branch`; re-evaluated next turn once the base is corrected or an opt-in is declared |
| PR base is a sibling feature branch, opt-in names that same branch | Step 0.8 proceeds (§ 8); step 4.7 verifies against that branch and records it in `merged_into`, so `merged` on this row is never read as a base-ref landing |
| Post-merge `git log <target_branch> --grep=#<PR>` finds nothing after the retry budget | Terminal (§ 8, step 4.7, exit `1`) — the merge did not land on the base ref; never reclassified as replication lag, `merged_into` stays absent, and the issue does not advance to `done` |
| Post-merge `git fetch`/`git log` exits non-zero, or `target_branch` resolves to no ref | Exit `3` (§ 8, step 4.7) — reported as *verification could not run*, never as a miss and never as `ok`; `merged_into` stays absent and the issue does not advance to `done`, but the failure names the transport, not the landing |
| `batch_verify` or `batch_gate_allows` absent or `false` | § 9 never runs; steps 1-2 verify each PR, exactly as before |
| Only one PR is merge-ready, or fewer than two are batchable | `merge-batch.ts plan` returns `per-pr`; no integration ref is built |
| A member's head moved after the batch ran (a push, a rebase) | `settle` voids the green batch for all members (`verify_singly`); each verifies on its own current head |
| `target_branch` advanced after verify once (`target_branch_tip` ≠ receipt `integration_base_sha`) | `settle` voids the batch (`verify_singly`) — the integration base is stale |
| A batch-settled member refused at per-PR gates (steps 0-0.8) mid-merge | `dropout` sends every not-yet-merged member to `reverify`; none merge as an unverified subset of the green batch |
| `merged_into` absent on an older `merged` row | `mergedIntoVerdict()` reports `unknown`, not `base` — an unverified landing stays visibly unverified rather than being backfilled by assumption |

## Consulted by

- `phase-loop.md` § Merge protocol, **step 0** — hard `mergeEligible(issue)` stop-gate before step 1, not merely a checklist reference one heading away.
- `phase-loop.md` § Merge protocol's **trigger** paragraph — when `merge_mode: gated-batch`, invokes **§ 4** (this doc) instead of applying steps 0-5 issue-by-issue; § 4 internally calls back into steps 0-5 per issue.
- `phase-loop.md` § Merge protocol, **Step 0.6** — hard `pipelineVerdict(pr, queue)` (§ 6) check between Step 0.5 and step 1.
- `phase-loop.md` § Merge protocol, **Step 0.7** and **step 4.6** — stacked-child tip capture check before the merge and replay-merge recovery after it (§ 7).
- `phase-loop.md` § Merge protocol, **Step 0.8** — hard pre-merge base assertion (§ 8) between Step 0.7 and step 1.
- `phase-loop.md` § Merge protocol, **step 4** — low-risk automerge gate (`merge-risk.md`) immediately before `gh pr merge` with the method it names; hold path applies `needs-chef`.
- `phase-loop.md` § Merge protocol, **step 4.7** — post-merge landing verification (§ 8) after step 4.6's stacked-child repair.
- `phase-loop.md` § Merge protocol, **steps 1-2** — opt-in batched verification (§ 9) in place of per-PR head match and CI-wait for the members it settles `merge`.
- `forge-sync.md` — cycle detection (§ 2), drift reconciliation (§ 3), and pipeline detection (§ 5.6, feeds § 6).
- `orchestrator.md` Phase 5 — pointer reference only, no inline logic.

None of these files duplicate the algorithm above inline — they cite this doc by pointer (``Per `merge-gate.md` § N`` style, matching `orchestrator.md`/`queue-dag.md`) and call `mergeEligible()` as a black box.
<!-- GENERATED by scripts/build.ts from src/references/merge-gate.md — do not hand-edit -->
