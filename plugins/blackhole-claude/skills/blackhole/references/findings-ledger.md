# Findings Ledger — Schema + Write Protocol

Path: `.blackhole/findings-ledger.json` (gitignored at runtime).

## Schema

```json
{
  "refreshed_at": "2026-07-04T12:00:00.000Z",
  "next_id": 1,
  "findings": [
    {
      "id": "F-00001",
      "vcode": "V-DRY-01",
      "severity": "BLOCK",
      "phase": "plan",
      "issue_ref": 298,
      "pr_ref": null,
      "file": "lib/foo.ts",
      "line": 42,
      "summary": "Duplicated money formatting logic",
      "status": "open",
      "deferred_to_issue": null,
      "created_at": "2026-07-04T12:00:00.000Z",
      "resolved_at": null
    }
  ]
}
```

### Field rules

The published JSON Schema is `schemas/findings-ledger.json` at the plugin root. A field added here is added there in the same PR.

| Field | Values | Notes |
|-------|--------|-------|
| `id` | `F-NNNNN` | Zero-padded from `next_id`; increment after append. The write guard (`--live`) refuses a reused id or a new id not below `next_id` |
| `renumbered_from` | `F-NNNNN[]` \| absent | The ids this row had, oldest first, before state-branch merges found another machine's row under them (`state-branch.md` § Merge and retry). Notes and reviewer rechecks written before a merge cite these |
| `vcode` | `V-*` | Required on every row |
| `severity` | `BLOCK` \| `WARN` \| `INFO` | Matches vcodes rule and the reviewer return (`SEVERITIES`); a plan-critic row keeps the critic's own (`worker-schemas.md` § Plan Critic). A legacy `NOTE` row reads as `INFO`, and a mercure-style `CRITICAL`/`HIGH` as `BLOCK`, `MEDIUM`/`LOW` as `WARN`; `scripts/migrate-ledger-schema.ts` rewrites them and `V-LEDGER-01` reports them |
| `phase` | `handle` \| `plan` \| `implement` \| `review` \| `hunt` | When discovered |
| `issue_ref` | number | Parent campaign issue |
| `pr_ref` | number \| null | Set when PR exists |
| `external_issue_ref` | string \| absent | Preserves the original cross-repo ref (`repo#N` or `owner/repo#N`) when `scripts/migrate-ledger-schema.ts` coerces a cross-repo `issue_ref` to `null`; absent otherwise |
| `external_pr_ref` | string \| absent | Preserves the original cross-repo ref (`repo#N` or `owner/repo#N`) when `scripts/migrate-ledger-schema.ts` coerces a cross-repo `pr_ref` to `null`; absent otherwise |
| `rounds_to_lgtm` | number | Optional; copied from the issue's queue entry at merge; input to `scripts/review-noise-report.ts` |
| `status` | `open` \| `fixed-in-pr` \| `deferred` \| `resolved` \| `wrong` \| `intentional` \| `not-worth` | See state machine |
| `reason` | string \| absent | **Required, non-empty, one line** when `status` is `wrong`, `intentional` or `not-worth`; absent otherwise. Enforced by `V-LEDGER-01` |
| `deferred_to_issue` | number \| null | **Required** when `status: deferred` |
| `pattern` | kebab-case slug \| absent | Names the lesson a finding teaches; findings that teach the same one share it. Written by `scripts/triage-deferred-findings.ts --tag-pattern` |
| `promotion_issue` | number \| null \| absent | The `[Kaizen] promote: <pattern>` issue, stamped on every row of the pattern by `scripts/triage-deferred-findings.ts --promote` once two distinct findings share a `vcode` and a `pattern` |
| `reconciled_at` | ISO timestamp \| absent | Set the turn the reconciliation check/triage script transitions a `deferred` row off its terminal state (issue #809) — **recorded, not inferred at read time**. Absent means never reconciled; beside `manual-triage` it is the time the row was parked |
| `reconciliation_rule` | `closed-pr-title-match` \| `closed-pr-body-match` \| `merged-deferral-target` \| `manual-triage` \| absent | Which reproducible rule (issue #809, `scripts/triage-deferred-findings.ts`) classified the transition; `merged-deferral-target` resolves a deferred row whose tracked `deferred_to_issue` has queue status `merged` with no title match (issue titles name the module without its extension); `closed-pr-title-match` and `closed-pr-body-match` count only for a row that names a `deferred_to_issue`; `manual-triage` parks an `open` row no rule may decide. It is not final: every pass examines it again, and `phase-loop.md` § Ledger cleanup on merge settles the rest |
| `occurrences` | number \| absent | ADR-042 (issue #893) — legacy hook-derived rows only (`V-HOOK-01`/`V-HOOK-02`/`V-HOOK-03` from earlier campaigns, still valid; nothing writes them now). Counts how many events collapsed into this class-identity row (`vcode`, `pattern_id`, `worktree`); absent on every non-hook row |
| `last_seen_at` | ISO timestamp \| absent | ADR-042 (issue #893) — paired with `occurrences`: bumped every time a recurrence of the same class is ingested; absent on every non-hook row |

Legacy statuses (`archived`→`resolved`, `retracted`→`wrong`, `wontfix`→`not-worth`, `fixed`→`fixed-in-pr`, `superseded`→`resolved`, `accepted`→`intentional`, `noted`→`not-worth`, `deferred_to_issue`→`deferred`) are not part of the closed set above (and legacy `verification_mode` values `read`→`reasoned`, `static`→`reasoned` are not in `executed` \| `reasoned`): the write guard refuses a new or changed row carrying a legacy status, `V-LEDGER-01` reports legacy statuses and modes, and `bun run --cwd "${BLACKHOLE_PLUGIN_ROOT:-vendor/blackhole}" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/migrate-ledger-schema.ts --ledger <abs path>` (the `--ledger` flag points it at a consumer ledger) rewrites those legacy statuses and verification modes, `#N`/`-`/cross-repo `repo#N` refs (preserving cross-repo originals in `external_issue_ref`/`external_pr_ref`), and same-repo `deferred_to_issue` issue URLs.

### id shape & next-id computation

This repo's live ledger keeps `id` as a zero-padded `F-NNNNN` string for every row (verified
2026-09-03: `jq '[.findings[].id] | map(type) | unique' .blackhole/findings-ledger.json` →
`["string"]`, 408/408 rows, issue #796). A ledger inherited from a pre-migration schema (seen
on a consumer repo) may instead mix `F-NNNNN` strings with bare numeric ids in the same
`findings[]` array — `(.findings | map(.id) | max) + 1` breaks on that mix, since `jq`'s
`max` over mixed string/number types does not produce a usable numeric counter. Use a
shape-tolerant expression instead:

```bash
jq '(.findings | map(.id | if type == "string" then (ltrimstr("F-") | tonumber) else . end) | max) + 1' \
  .blackhole/findings-ledger.json
```

Re-pad the result back to `F-NNNNN` before writing the new row:

```bash
jq -n --argjson n <next-id> '"F-" + (("00000" + ($n | tostring))[-5:])'
```

Do not migrate a mixed ledger's ids in place to close this gap — rewriting hundreds of live
rows mid-campaign is higher-risk than computing `next_id` with the expression above (issue
#796). If a consumer ledger's ids are ever intentionally normalized, that is a separate,
explicitly-scoped migration issue, not a side effect of this doc fix.

### Status transitions

```
open → fixed-in-pr     (addressed in current PR, pre-merge)
open → deferred        (filed as new issue — deferred_to_issue required)
open → resolved        (fixed without deferral, or superseded)
fixed-in-pr → resolved (after merge)
deferred → resolved    (when deferred issue closes AND the work shipped — mandatory, not optional;
                         set reconciled_at + reconciliation_rule, issue #809)
open → wrong           (false positive — reason required)
open → intentional     (behaviour is wanted — reason required)
open → not-worth       (real but not worth fixing — reason required)
fixed-in-pr → wrong | intentional | not-worth   (author answers a finding after a fix attempt — reason required)
deferred → open        (deferred_to_issue closed WITHOUT the work shipping — reopened into the
                         normal open-finding flow rather than left permanently invisible behind a
                         closed issue; set reconciled_at + reconciliation_rule, issue #809)
```

`wrong`, `intentional` and `not-worth` are terminal: the one outgoing transition is `record-review.ts` reopening the row (`→ open`; `reason`, `reconciled_at` and `reconciliation_rule` removed) on a `recheck[]` `verdict: not_fixed` (which reopens a `fixed-in-pr` or `resolved` row too), and they count as closed (never `open`) in dashboards. The transitions above are documentation only; no code enforces them. The only mechanical check is `V-LEDGER-01`'s single-line `reason` requirement. Existing ledgers need no migration — `reason` is only required on these three statuses.

**Reconciliation (issue #809)**: nothing previously reconciled a `deferred` finding once its
`deferred_to_issue` target closed — the ledger's never-drop invariant was enforced at filing time
(§ Write protocol step 5) but not at closure time. `scripts/checks/deferred-reconciliation.check.ts`
(`V-DEFER-01` — see `blackhole-vcodes.md`: `BLOCK` when an unreconciled `BLOCK` deferral targets a closed issue in `queue.json`, advisory for non-`BLOCK` and untracked deferrals) surfaces every `deferred` row whose target has
closed (`queue.json` status `merged`/`closed`, or the target is absent from `queue.json` entirely —
an "untracked" category) with no `reconciled_at` set, at the same per-turn cadence as forge sync
(`forge-sync.md` § Native auto-sync). `scripts/triage-deferred-findings.ts` is the one-time
migration that classifies the existing backlog via a reproducible rule (closed via a merged PR
whose title/body references the finding's `vcode`/`file` → `resolved`; every other closed-target
row → reopened to `open`, flagged `manual-triage`). A flagged row is examined again on every pass:
one that still names `deferred_to_issue` is judged by that issue alone (merged → `resolved`, live
again → back to `deferred`). No rule settles a row without one: its `issue_ref` says where the finding
was found, not that it was fixed. Nor does a rule settle an `open` row whose last `recheck[]` is
`not_fixed`: a reviewer saw the defect in the code. It is flagged `manual-triage` once its `issue_ref` is closed, or at once when `queue.json` holds no such issue. Deferred again, it is
reconciled like any deferral.

### Known limitation: prose-only sub-deferrals are not mechanically detected

A deferral recorded only as prose inside an issue body, a PR description, or a rule-file decision
record — with no `deferred_to_issue` field anywhere — cannot be found by grepping
`findings-ledger.json`, because the ledger has no row to examine in the first place. Detecting
this shape would require full-text NLP/semantic search across every closed issue's body and every
merged PR's description looking for deferral-shaped language ("deferred to", "follow-up issue",
"tracked separately") with no structured anchor — explicitly out of scope
(`V-KISS-01`/`V-YAGNI-01`: no speculative NLP pipeline for a problem with no current reproducible
trigger). Worked example: issue `#551` recorded such a prose-only sub-deferral in its own body/PR
with no `deferred_to_issue` field pointing at it; the gap went unnoticed for 3 weeks until
independently rediscovered and re-filed as `#803`. This plan does not solve that shape — it is
**not mechanically detected**, documented here as a known, accepted limitation.

**`companion_repairs[]` consumer** (issue #453): on an implementer `status: complete`, the
orchestrator matches each `companion_repairs[]` row's `(vcode, file)` against open/deferred
ledger rows using the **V-ADA-01/V-ADA-05 dedup** rule below (ignore `issue_ref`). For each
match: set `status: fixed-in-pr`, `pr_ref` from the worker's PR, append
`companion-repair: <action>` to `summary`. Unmatched rows are no-ops (repair without a prior
ledger finding is valid).

A `recheck[]` entry is `{verdict, evidence?, at?, reviewer_agent?, head?}`. `reviewer_agent` (the
agent type the orchestrator spawned) and `head` (the PR head it re-checked) are what make an entry
count as an independent confirmation at merge (`merge-gate.md` § Review independence). The
orchestrator writes them: when a git-capable reviewer's `recheck[]` item answers a closed row, append
`{verdict, evidence, at, reviewer_agent: <the `--reviewer-agent` value passed to aggregate>, head: <PR head sha
re-checked>}` to that row; no script stamps them.

A `recheck[]` `verdict: fixed` prior row (issue #485) transitions `open → resolved` before the
orchestrator runs § Write protocol step 3's dedup check for the current append batch — this is
what keeps that check's `open`/`deferred` status filter (step 3, above) from silently absorbing
a new, distinct finding sharing the resolved row's key. When a state merge left two rows of the
issue or the PR that answer to the cited id (`id` or `renumbered_from`), `review-aggregate.ts` clears neither and
lists the id in `unresolved_recheck`, and `record-review.ts` exits 1 with nothing written. Cite every
finding by its present id in the reviewer JSON, then aggregate and record again: a renumbered row that
is cited by its present id no longer answers to its old one.

## Write protocol

1. **Initialize** if missing:

```json
{ "refreshed_at": "<ISO>", "next_id": 1, "findings": [] }
```

2. **Validate** before any read-dependent step:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/state-write-guard.ts --tmp .blackhole/findings-ledger.json --entity-key findings
```

Never `jq empty` alone — `blackhole-state.md` § Write protocol.

3. **Dedup** before append — key `(vcode, file, line, issue_ref)`, scoped to `open`/`deferred`
   rows only (issue #485: a `resolved` row — e.g. one whose `recheck[]` verdict came back
   `fixed`, see § Status transitions below — must never suppress append of a new, distinct
   finding that happens to share its key; this is the write-time counterpart to
   `review-aggregate.ts`'s in-memory recheck exclusion, `review-core.md` § Dedup key):

```bash
jq --arg v "V-DRY-01" --arg f "lib/foo.ts" --argjson l 42 --argjson i 298 \
  'any(.findings[]; .vcode == $v and .file == $f and .line == $l and .issue_ref == $i and (.status == "open" or .status == "deferred"))' \
  .blackhole/findings-ledger.json
```

If `true`, skip append.

**V-ADA-01/V-ADA-05 exception**: these two vcodes are structural-presence
checks (repo either has `ARCHITECTURE.md`/`AGENTS.md` at its root or it
doesn't, independent of any single issue's diff), so they dedup by
`(vcode, file)` **ignoring `issue_ref`** — skip append if an open/deferred row
already exists for that `(vcode, file)` under any `issue_ref`:

```bash
jq --arg v "V-ADA-01" --arg f "ARCHITECTURE.md" \
  'any(.findings[]; .vcode == $v and .file == $f and (.status == "open" or .status == "deferred"))' \
  .blackhole/findings-ledger.json
```

See `phase-review.md` § Checklist for the orchestrator-side mechanism.

4. **Append** — read-modify-write atomically (tmp + mv), validating the `.tmp` file before
   install (`blackhole-state.md` § Write protocol):

```bash
# Pseudocode: orchestrator builds JSON patch, writes via jq
jq '.findings += [$new] | .next_id += 1 | .refreshed_at = (now | todate)' \
  .blackhole/findings-ledger.json > .blackhole/findings-ledger.json.tmp \
  && bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/lib/state-write-guard.ts --tmp .blackhole/findings-ledger.json.tmp \
       --live .blackhole/findings-ledger.json --entity-key findings \
  && mv .blackhole/findings-ledger.json.tmp .blackhole/findings-ledger.json
```

`$new`'s `issue_ref`/`pr_ref` are copied verbatim from `review-aggregate.ts`'s stamped output
(`review-core.md` § Aggregate invocation) — never re-typed or re-derived by hand at append time
(V-LEDGER-01, `scripts/checks/ledger-schema.check.ts`).

5. **Deferral** — never set `status: deferred` without filing issue first:

```bash
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-scope.ts create gh issue create --title "..." --body "..."
# then append with deferred_to_issue: <number>
```

6. **Retention** — never remove a row, whatever its status or the ledger's size. `archive/` is
   not tracked, so a row moved there is lost to every other checkout, and a two-way state merge
   brings it back.

## Routing decision records (ADR-004)

Schema-only addition — no write logic ships in this issue (that lands in step 5, the
`router` agent). Mirrors the `findings` array convention rather than overloading it: a
routing decision has no `vcode`/`severity`/fixed-deferred lifecycle, so it lives in its own
sibling array instead of weakening the `findings` "vcode required on every row" rule.

New top-level `routing_decisions` array (sibling to `findings`), with its own
`next_routing_id` counter (mirrors `next_id`):

```json
{
  "refreshed_at": "2026-07-04T12:00:00.000Z",
  "next_id": 1,
  "findings": [],
  "next_routing_id": 1,
  "routing_decisions": [
    {
      "id": "R-00001",
      "issue_ref": 298,
      "trigger": "initial",
      "route": {
        "needs_split": false,
        "needs_clarification": false,
        "needs_research": false,
        "needs_investigation": true,
        "needs_design": false,
        "task_type": "bugfix",
        "plan_mode": "quick",
        "security_review_required": false,
        "confidence": { "split": 95, "design": 80, "plan_mode": 70, "security": 90 },
        "body_hash": "<sha256 hex digest — see queue-dag.md § body_hash algorithm for the exact convention>",
        "computed_at_phase": "handle",
        "revision": 1
      },
      "local_analyze": {
        "triggered": true,
        "reason": "plan_mode confidence 55 < threshold 70",
        "touch_paths_scanned": ["src/auth/session.ts"],
        "matches": [
          {
            "file": "src/auth/session.ts",
            "line": 12,
            "pattern": "auth/",
            "verified": true,
            "classification": "real"
          }
        ],
        "security_review_required_raised": true,
        "plan_mode_confidence_boosted": false
      },
      "rationale": "plan_mode confidence 55 is below threshold 70; cautious full plan_mode default applies pending local-analyze scan.",
      "created_at": "2026-07-04T12:00:00.000Z"
    }
  ]
}
```

### Field rules

| Field | Values | Notes |
|-------|--------|-------|
| `id` | `R-NNNNN` | Zero-padded from `next_routing_id`; increment after append |
| `issue_ref` | number | Parent campaign issue |
| `trigger` | `initial` \| `clarify-resolved` \| `research-landed` \| `investigation-landed` \| `analysis-landed` \| `adoption` | Matches the ADR's four re-route checkpoints plus the initial pass and the adoption checkpoint |
| `route` | object | Same shape as `queue.json` issue `route` object — see `queue-dag.md` `### \`route\` object` |
| `rationale` | string \| absent | Copied verbatim from the router return when present; omitted on historical rows predating this field |
| `local_analyze` | object \| `null` | ADR-004 step 5b confidence-boost scan record; `null` when the scan did not trigger (confidence already ≥ threshold, or the row predates this mechanism) |
| `local_analyze.triggered` | boolean | Always `true` when the object is non-null |
| `local_analyze.reason` | string | Human-readable trigger justification (which confidence score, threshold) |
| `local_analyze.touch_paths_scanned` | string[] | The exact globs scanned — the routed issue's own `touch_paths`, never repo-wide |
| `local_analyze.matches` | array | One entry per candidate grep/glob hit, including hits later discarded by verification |
| `local_analyze.matches[].file` / `.line` | string / number | Location of the candidate match |
| `local_analyze.matches[].pattern` | string | Which security-adjacent pattern matched |
| `local_analyze.matches[].verified` | boolean | Result of the one-line verification step |
| `local_analyze.matches[].classification` | `real` \| `comment` \| `fixture` \| `string-literal` | Only `real` may raise `security_review_required` |
| `local_analyze.security_review_required_raised` | boolean | Did this scan raise the flag from `false`→`true`? Auditable proof of the monotonicity invariant, not just the final value |
| `local_analyze.plan_mode_confidence_boosted` | boolean | Did this scan raise `route.confidence.plan_mode`? |
| `created_at` | ISO timestamp | Record creation time |

One entry appended per route computation/revision — **append-only, never mutated**, for
human spot-audit. Same `.tmp` + `mv` atomic-write protocol as the `findings` write protocol
above (validate with `state-write-guard.ts` — never `jq empty` alone, `blackhole-state.md`
§ Write protocol — then read-modify-write atomically, bumping `next_routing_id` and
`refreshed_at`).

## Hunt state (ADR-006)

Schema-only addition — no write logic ships in this issue (that lands with the `hunter`
agent, #199, and orchestrator dispatch, #200). Unlike `routing_decisions[]`, `hunt_state` is
**not** an append-only array of records — it is a single object keyed by kind, a per-kind
watermark of hunt progress:

```json
{
  "refreshed_at": "2026-07-04T12:00:00.000Z",
  "next_id": 1,
  "findings": [],
  "next_routing_id": 1,
  "routing_decisions": [],
  "hunt_state": {
    "kinds": {
      "quickwins": {
        "bands_done": ["src/agents", "src/references"],
        "waves": 2,
        "exhausted": false,
        "last_wave_at": "2026-07-04T12:00:00.000Z"
      }
    }
  }
}
```

### Field rules

| Field | Values | Notes |
|-------|--------|-------|
| `hunt_state.kinds` | object | Keyed by `kaizen.kinds` entry (`quickwins`, `best-practices`, `coverage`, `refactor`, `bug`, ...) |
| `hunt_state.kinds.<kind>.bands_done` | string[] | Territory bands (e.g. directory globs) already scanned for this kind, in scan order |
| `hunt_state.kinds.<kind>.waves` | number | Number of the last hunt wave of this kind, over every campaign. It never goes down, because it numbers the wave notes and the reports |
| `hunt_state.kinds.<kind>.waves_at_reset` | number | `waves` when the current campaign started, set by `scripts/hunt-reset.ts` and raised by `scripts/hunt-wave.ts` when notes on disk push the wave number up; absent reads as `0`. `waves - waves_at_reset` is the count of waves in this campaign, compared against `kaizen.max_waves` |
| `hunt_state.kinds.<kind>.dry_waves` | number | Consecutive waves that ran and filed nothing (`phase-loop.md` § Kaizen hunt dispatch, step 5); absent reads as `0` |
| `hunt_state.kinds.<kind>.exhausted` | boolean | `true` once every band is scanned or `dry_waves` reaches `3` — no further waves dispatch for this kind until `scripts/hunt-reset.ts` clears it at the start of a new campaign |
| `hunt_state.kinds.<kind>.last_wave_at` | ISO timestamp \| `null` | When the most recent wave for this kind completed |

`hunt_state` is a watermark, not a decision log: each key is read-modify-written in place as
hunt waves complete, never appended to as a growing history. Same atomic write protocol as
every other ledger mutation — validate via `state-write-guard.ts` (never `jq empty` alone),
then read-modify-write via `.tmp` + `mv`, bumping `refreshed_at` (`blackhole-state.md`
§ Write protocol).

**Consumer sweep**: no code under `scripts/` or `src/` currently switches/matches on the
findings-ledger row's `phase` field (distinct from the unrelated queue-issue `IssuePhase` enum
in `scripts/campaign-status.ts`, which is unaffected by this
change). Only `fixtures/findings-ledger.example.json` and doc prose reference finding `phase`
values today — adding `hunt` to the enum is a clean additive extension with zero consumer risk.

## Binding obligations

- Every V-code mentioned in any phase → one ledger row before orchestrator ends turn.
- Chat-only findings are invalid.
- Session handoff includes `LEDGER OPEN: <count of open+deferred>`.
<!-- GENERATED by scripts/build.ts from src/references/findings-ledger.md — do not hand-edit -->
