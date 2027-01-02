# Phase 2 — Plan

## Checklist

```
- [ ] queue entry: phase plan (from handle)
- [ ] Spawn planner to create Plan artifact → plans/<issue>.md or issue comment (directive derived from `route` when present, see § Route-derived planner spawn)
- [ ] Plan-time V-code scan → findings-ledger (phase: plan)
- [ ] Security/authz requirement (`V-SEC-13`): if scope touches a security-sensitive path or adds/changes an endpoint per Mercure `mercure-plugin/rules/references/security-sensitive-surfaces.md` (single source of truth: the installed Mercure plugin at `rules/references/security-sensitive-surfaces.md`, pinned to Mercure edd7acc; Mercure is private, so do not link its GitHub URL — do not copy its lists here) §1–§2, the plan lists each endpoint, includes a RED-first authz-test task + acceptance criterion (§3: 401, cross-account 403/404 forged ids, scope 403, middleware/proxy.ts matcher) and sets `security_review_required: true`; a planned skip only under §4 and carried to the PR body (§5)
- [ ] Out-of-scope → gh issue create + ledger deferred_to_issue
- [ ] issue-splitting.md — if plan reveals multi-PR scope, split NOW
- [ ] clarify-gates.md — AskQuestion if still ambiguous
- [ ] User plan approval if scope was unclear or split occurred
- [ ] Planner returns worker-schemas.md contract (`status`, `plan_path`, `failing_checks`)
- [ ] Ruling re-check evaluated before the phase transition (issue #422 — `orchestrator.md` § Ruling Re-Check Gate)
- [ ] Plan artifact exists: `{repo_root}/.blackhole/plans/issue-N.md`
- [ ] Planner JSON `status: ready` — do NOT spawn implementer if `blocked`
- [ ] Standard or group plan: run the plan critic and record its audits (`orchestrator-dispatch.md` § Plan Critic; in a `campaign-chains` run, only the `record` step is left)
- [ ] Group plan (`group_members` has two or more entries): run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/group-check.ts --plan-file <abs plan> --queue <abs queue.json> --issue <lead> --config <abs config.json>`. On exit 1 with an `over-budget`, a `solo-path` or a `solo-label` finding, demote the group with `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-group.ts --campaign-dir <abs .blackhole> --demote <lead>`, then set every former member `phase: plan`, `status: ready` so each one is planned and shipped alone (one issue, one PR)
- [ ] Reformulation posting (issue #456) — when planner JSON validates with `status: ready` and `track` is `quick` or `standard`, post it to the issue thread before implement spawn with the command of § Reformulation posting (skip when `status: blocked`, `track: skip|design|brainstorm`, or `reformulation` fails validation — treat as validation failure, do not advance). See `confidence-gates.md` § Async Two-Band Mapping.
- [ ] queue.json: phase implement, status ready OR blocked (awaiting-plan-approval); in the same atomic write, set `touch_paths` to the output of `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-parent.ts --queue <abs queue.json> --plan-touch-paths <issue>` when it is not `null` (the plan's `## Touch-Paths` plus `## Scope Amendments`), so the Step 3 overlap deferral (`queue-dag.md`) stops reading the config default globs
```

## Planner return format

See [worker-schemas.md](worker-schemas.md) planner contract. On `status: blocked`, set queue `notes: awaiting-user-clarification` or `awaiting-plan-approval` per failing checks, or `awaiting-design-approval` when `track: design` (`failing_checks` includes `design_pending_approval`) — and also, regardless of track, when `failing_checks` includes `ui_pending_approval` (ADR-017; no new `QUEUE_NOTES` token — `awaiting-design-approval` is reused for both the design-track block and the plan-time UI gate block). Independently of `status`, a non-empty `ruling_conflicts[]` on the planner return sets `notes: awaiting-ruling-recheck` instead of advancing the phase (issue #422 — `worker-schemas.md` § Rulings ledger (read-input); `orchestrator.md` § Ruling Re-Check Gate).
`failing_checks` includes `low_roi`: keep `phase: plan` and, in one write, set `status: blocked` and `low_roi_asked: true` (never cleared: one question per issue). Route "#N scores below 30: plan it anyway or close it?" through `askOrPark()` as an owner gate, since closing needs the owner (`ask --owner-gated`), with `--options "Keep: plan it anyway|Archive: close the issue" --recommended "Archive"` (park with `--gate clarify`). On `park` set `notes: awaiting-owner-on-return`; on `ask` set `notes: awaiting-user-clarification: low ROI`. Whatever path returns the answer: Keep sets `status: ready`, `notes: null` (an `awaiting-user` note would still hold it); Archive means close the issue on the forge, not promote it.
See [multitask-mode.md](multitask-mode.md) § Claude Code harness notes for how to verify a blocked/idle worker's status without chat polling.

## Reformulation posting

On the confidence-gate proceed path (`track: quick` or `track: standard`, `status: ready`,
valid `reformulation` per `worker-schemas.md` § Reformulation (async veto surface)), the
orchestrator posts the formatted understanding to the issue thread **before** spawning
`implementer`:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/validate-worker-json.ts --role planner --file <planner return JSON> \
  --print reformulation-comment > <body.md> && gh issue comment <issue_number> --body-file <body.md>
```

The `<!-- blackhole:reformulation -->` marker on the first line stamps this as a campaign-authored comment
(`forge-sync.md` § Campaign Comment Identity Marker).

Do not post when `status: blocked`, when `track` is `skip`, `design`, or `brainstorm`, or when
`reformulation` is missing or fails validation — validation failure blocks phase advance.
No `queue.json` field; this is a forge side-effect only (`confidence-gates.md` § Async Two-Band
Mapping).

## Route-derived planner spawn (ADR-004)

When the issue has a `route` object on its `queue.json` entry, the orchestrator derives
the `planner` spawn directive from it before running the checklist above. See
`orchestrator-delegation.md` § Route-derived dispatch for the full precedence rules
(`needs_split` > `needs_design` > `plan_mode`, each gated by `route.confidence.<flag>`
against the fixed 70 threshold). Zero-regression guarantee: absent/void `route`
preserves today's exact behavior — no explicit directive,
planner self-assesses Quick/Standard unchanged.

For the `track: design` and `resume_context: design_approved` spawn cases, the orchestrator
passes `.blackhole/staged/<issue>/` as an absolute repo-root path per `blackhole-state.md` §
Staging (ADR-021 D1) — not restated here. Whenever the orchestrator, not the planner, owns spawning (Pattern B and
unharnessed always), it spawns the design track through `orchestrator-dispatch.md` § Caller-side Design Fan-out.

Campaign-chains decide mode checks the finished plan's `ui_gate` and `threat_screen_passed` with
`bun run --cwd "$BLACKHOLE_PLUGIN_ROOT" "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/plan-gate.ts --issue <N> --campaign-dir <abs .blackhole> --ui <true|false> --security-review-required <true|false>` and parks the issue instead of returning `implement` or `investigate` when either is missing.

## Plan approval gate

Every `AskQuestion` row below conforms to
`clarify-gates.md` § Gate Content Contract (R-003) — plan approval and design approval gate
classes.

| Situation | Before implement |
|-----------|------------------|
| Clear AC from start, single PR, no product choices | May set `ready` (note waive in queue) |
| Any AskQuestion during handle/plan | User confirms plan → unblock |
| Split filed during plan | User confirms child breakdown |
| Epic / PO gate | User sign-off per runbook |
| Plan critic reported a `blocker` or `major` | One revision and one re-audit, no AskQuestion; what is left is recorded and the issue proceeds (`orchestrator-dispatch.md` § Plan Critic) |
| Design track (ADR-004) | ALWAYS AskQuestion — no confidence bypass, regardless of AC clarity |
| Design track, autonomy gate ready (`design_autonomy`, `design-aggregate.ts` verdict `ready`) | Promoted without a design question, then parked for one owner approval: dispatch needs it (ADR-069) |
| Brainstorm track (ADR-010) | Confidence-gated — AskQuestion only on `status: blocked` (low-confidence product choice); `status: ready` proceeds to terminal handling without a question here; dispatching the issue still needs a recorded owner approval (ADR-069, `decision-parking.md` § Design and concept approvals) |

Design-track artifact content depth (Options + trade-off matrix, adversarial evaluation via
multiplicity, component decomposition, principles validation, refactoring impact, assumption
audit — see `planner.md` § Design Track) does not change this gate's mechanics. The autonomy gate
only decides whether the planner promotes the design itself; the owner approval is asked either
way, with the same mechanics.

Set `notes: awaiting-plan-approval` until user confirms.

## V-code scan (plan-time)
 
- Touch paths: V-INT-02, V-DRY-01/02, V-KISS-01 → ledger before turn end.
- **Touch-Paths Definition**: The plan MUST explicitly declare the exact list of files allowed to be modified during implementation. This serves as the scope boundary baseline (`V-SCOPE-02`).
- **API/Schema Baseline**: The plan MUST declare any changes to public APIs, database columns, or configuration keys (`V-API-01`).
- `touch_paths_declared` (`V-SCOPE-02`) and `schema_baseline` (`V-API-01`) quality gates apply to `quick`/`standard` tracks only. Design-track plan-artifact naming is `issue-N-design.md` (distinct from `issue-N.md`). Design-track content depth (full analytical substance per `planner.md` § Design Track) does not add new quality-gate checks here — `design_pending_approval` (see worker-schemas.md) remains the track's sole gate.
- **Documentation Impact** (when `docs_governance.enabled`, see config-template.md): the plan declares which companion/consumer docs the Touch-Paths affect, or `None — <justification>`.
 
 ## Scope growth
 
 If plan holds more than one separately-revertable concern (size alone does not count) → stop, split per `issue-splitting.md`,
 AskQuestion (through `askOrPark()`, `clarify-gates.md` § C3 adapter), do not spawn implement.

## Initiative milestone claim (ADR-085 § Claim timing)

When the wave plan offers the issue as a member of a milestone unit (`wave-plan.ts plan`, `milestoneUnits`; the
entry gains `initiative` and `milestone_id` only from the claim itself), the first issue of its milestone to
enter this phase runs `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/initiative-claim.ts --initiative <id> --milestone <M> --campaign-dir .blackhole`
before the planner spawns. Exit 1 (milestone not eligible, forge or `ls-remote` failure) parks nothing: retry next turn.
An issue the output lists under `dropped` as `closed` or `moved` leaves the milestone; one under `unaccepted` or `held` waits for the owner and stays in it; plan the `claimed` ones. Run the claim again when the plan offers a member that has no `milestone_id` because it was `held` or `unaccepted` and has been freed since, and before any step on it. On that run a member claimed before is `claimed` again, its pushed branch included while its claim ref stands. One whose pull request is open, or whose branch is pushed where the forge took no claim ref, comes back under `dropped` as `claimed-elsewhere`: it stays in the milestone and keeps its entry and label, and its claim ref too once the entry records that pull request (run the forge sync first when it does not), so go on with it; the claim check before a push or merge still decides who holds it. Hand the planner each
claimed issue's `reuse` entry (existing plan, design note, staged manifest) and have it extend those instead of
starting over. When the output carries a `brief` (the initiative's goals and not-goals), end every planner,
implementer and reviewer prompt of each claimed issue with it, unchanged: fix rounds, re-reviews and members planned
alone included. For a round that no longer has the claim output, take the entry's `initiative` and run
`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/initiative-claim.ts --brief --initiative <id> --campaign-dir .blackhole`, which only reads the queue. Never
re-run a claim only for the brief. Design proposals come from `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/initiative-design.ts [--initiative <id>]`. To add
newly `ready` issues to an existing initiative, pass `--extend --initiative <id>`: without `--extend` its pending milestones are
designed again (`phase-handle.md` § Initiative design step).

When the entry's initiative has a `plan_file`, say so in the implementer's Objective, with the initiative and milestone id, and
tell it to follow `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/initiative-outcome.md`: the pull request then carries the
milestone's result. The implementer prompt does not name that file, so without this line the result is lost. The claim reads the plan
file of the main clone, so fast-forward that clone first (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/repo-state-guard.ts fast-forward`). A claim refused
because the plan file shows the milestone over, started or taken elsewhere is not retried: re-run `phase-handle.md` § Initiatives from a plan file.

## Phase label

On planner spawn, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/phase-label.ts --set plan --issue <N> [--wave <W> --run-id <id> --lane <lane>]` (`forge-sync.md` § Phase labels); run `--clear` if blocked at an owner gate.
<!-- GENERATED by scripts/build.ts from src/references/phase-plan.md — do not hand-edit -->
