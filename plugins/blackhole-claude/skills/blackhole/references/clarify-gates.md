# Clarify Gates — when to AskQuestion (all issue sizes)

User is **always** the source of truth for direction. Sync is automatic;
**clarification is not** — use the host question channel when in doubt (see § C3 adapter below).

## C3 adapter (harness-neutral, issue #693)

Never instruct the model to call a question tool that is absent from the session schema.

**First, `askOrPark()`** (`decision-parking.md` § The choke point): unless `decisions.mode` is
`ask` and the owner is not away, no row below applies — the question is parked with
`campaign-record.ts park` and asked in the decide round (`/blackhole decide`). Parking is the
default. Owner-initiated rounds are the answer channel and use the rows below directly: the
launch configuration gate on an interactive start (its summary questions and the coordinator's
bootstrap form), the decide round's own cards, and a follow-up question about a message the owner
just sent (`coordinator.md` § Chat Feedback Intake Protocol).

| If the session exposes | Coordinator / orchestrator does |
|------------------------|--------------------------------|
| Cursor `AskQuestion` or ACP `cursor/ask_question` | Call it with the Gate Content Contract (R-003) payload |
| Claude `AskUserQuestion` | Unchanged — foreground Pattern C gate |
| Claude Project decision card (`ask_decision`) | One card per gate, Executive Summary in its context (`project-thread-mode.md` § Clarify gates) |
| Neither (Grok without picker, headless) | Lettered inline options in chat, `status: blocked`, end turn — **valid C3 backend**, not a failure |

Do not paraphrase gate outcomes when the native picker is available. When only inline C3 is
available, still emit the full Executive Summary before the lettered options.

> [confidence-gates.md](confidence-gates.md) is the escalation mechanism (ADR-014: autonomy
> is always active, no master switch) — the categorical triggers below are preserved and feed
> the Problem/Technical dimension inputs of the confidence kernel (ADR-010 D6). This file is
> the dimension-input source for that kernel, not a standalone fallback gate.

## Default: clarify before commit

Before promoting an issue from **handle → plan** or **plan → implement**:

| Signal | Action |
|--------|--------|
| Missing acceptance criteria | AskQuestion — block until clear. Exception: a member of a group while `wave_scheduling.pr_sizing.topic_issues` is set. The group plan derives its criteria from the issue text (`planner-tracks/02-standard-track.md`, Group plan), and only an unclear intent is asked about |
| Product / UX / data model choice | AskQuestion |
| Multiple valid technical approaches with trade-offs | AskQuestion |
| Destructive or irreversible (migration DROP, data delete) | AskQuestion — explicit approval |
| Issue body vague or contradictory | AskQuestion |
| Touch paths unclear | AskQuestion or explore worker, then confirm |
| User chat feedback ambiguous | AskQuestion before filing issue or implementing |

**Size label does not waive clarification.** `size:xs` with clear AC may
proceed after handle; `size:xs` with ambiguity still blocks on `status: blocked`,
`notes: awaiting-user-clarification`.

## Gate Content Contract (R-003)

**Failure mode** (owner ruling R-003, `documentation/reference/product-principles.md`): an issue
number, a V-code, and a confidence score are labels for context the owner does not have loaded —
never a substitute for it. A gate the owner cannot evaluate is not a gate; it is a rubber stamp
with an audit trail.

Every user-facing `AskQuestion` gate must be preceded by an **Executive Summary** carrying all
four elements:

| Element | Requirement |
|---------|-------------|
| **What** | The subject in substance, not by identifier — what is actually being decided. |
| **Why** | What triggered the gate — categorical signal, sub-threshold confidence, detected cycle, escalation budget exhausted. |
| **Evidence** | `file:line` citations or the named mechanism that produced the gate. |
| **per-option consequence** | What each option costs and what happens next — including the strongest case for the option not recommended (composes with, never duplicates, the existing Design Challenge Protocol counter-case posture). |

**Confidence-gate addendum**: a question triggered by `confidence-gates.md`'s two-band mapping
must disclose in its Why element that the composite score fell below
the fixed confidence threshold (`80`, `confidence-gates.md`) — a **threshold rule**, not a considered judgment that the
cautious default is correct. The owner is overriding a heuristic, not a conclusion.

Binds all eight gate classes, each detailed in its owning file:

| Gate class | Owning file |
|------------|-------------|
| clarify | `clarify-gates.md` (this file) |
| split sign-off | `issue-splitting.md`, `epic-orchestration.md` |
| initiative sign-off | `phase-handle.md`, `clarify-gates.md` (§ Initiative sign-off gate) |
| plan approval | `phase-plan.md` |
| design approval | `phase-plan.md` |
| UI interpretation | `planner.md` |
| merge escalation | `merge-gate.md` |
| review-iteration escalation | `phase-review.md` |

### Initiative sign-off gate (ADR-085)

One owner sign-off gate runs per initiative proposal from `phase-handle.md` § Initiative design step (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/initiative-design.ts [--initiative <id>]`), routed through `askOrPark()` (§ C3 adapter):

- **What**: approve, revise, or decline the proposed initiative (`id`, `topic`) and its ordered milestone list (issues, `depends_on`, and `touch_paths` per milestone) before persisting it as `active` in `queue.json`.
- **Why**: `scripts/initiative-design.ts` grouped initiative-less `ready` issues into topic milestones requiring owner sign-off before execution — explicitly call out any `cycles` or `budget.findings` when the script exited `1`.
- **Evidence**: the `scripts/initiative-design.ts` output summary — candidate count, proposed milestones (`id`, `topic`, `issues`, `priority`, `unscored`, `depends_on`, `budget`), `excluded` breakdown by reason, and any `cycles` (capped at 5 items + `+N more` per the efficient-output subset below). For an `--extend` proposal, show `extended` (each milestone with its `added` issues) beside the new milestones, and approve it with `--apply --activate --extend`.
- **Options**:
  - **Approve and activate** — persists `initiatives.<id>` (`status: active`, milestones `pending`) with `scripts/initiative-design.ts --apply --activate --initiative <id>` (through `installStateFile`); issues stay unclaimed until each milestone starts planning (`scripts/initiative-claim.ts`).
  - **Adjust milestones** — holds the proposal uncommitted until regrouped or re-scoped (strongest case when a milestone mixes concerns or reports an `over-budget` / cycle finding).
  - **Keep issue mode** — declines the initiative; issues stay in standard per-issue wave scheduling with no `initiatives` entry written.

The Executive Summary is layered on top of — never a replacement for — the existing payload
mechanics: every `AskQuestion` payload must still include all three wire elements:

| Element | Requirement |
|---------|-------------|
| **Decision** | The specific choice or approval being requested — lead with this. |
| **Evidence** | The finding that triggered the gate, with `file:line` citations or issue refs where applicable. |
| **Options** | Concrete alternatives with one-line trade-offs each (not bare signal-table labels like "Touch paths unclear"). |

**Efficient-output subset** (folded here — no standalone rule file):

- Lead with the decision being asked.
- Be precise about counts and scope (e.g. "3 children", not "several").
- Cap open-ended lists at 5 items; append an explicit "+N more" — never truncate silently.
- No preamble or closers ("Hope this helps", "Let me know").

Worked example: [epic-orchestration.md](epic-orchestration.md) §3 PO gate — the epic
split approval template demonstrates all three payload elements.

## Auto-proceed (narrow exception only)

Orchestrator may skip AskQuestion **only** when ALL true:

1. Acceptance criteria are testable and complete in the issue body
2. No product/UX/data ambiguity after reading issue + code touchpoints
3. Single obvious approach; no design docs or schema impact
4. One separately-revertable concern (see issue-splitting.md)
5. No open ledger BLOCK findings for this issue

Document in queue `notes: "clarify waived — narrow technical"` if proceeding.

## Queue status when waiting on user

```json
{
  "status": "blocked",
  "notes": "awaiting-user-clarification | awaiting-po-sign-off | awaiting-plan-approval | awaiting-owner-on-return"
}
```

Do **not** spawn implement workers while `blocked` for user gates.

## Chat feedback intake

User messages in coordinator/orchestrator chat:

**Classification fork (issue #422)**: before applying items 2 and 5 below, classify each input as
**task** (routes to item 2, unchanged) or **ruling** (routes to item 5, ledger append). When the
classification itself, or the ruling's scope, is ambiguous, `AskQuestion` before acting — never
silently pick a branch.

1. If ambiguous → AskQuestion
2. If new work → file `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-scope.ts create gh issue create …` (structured body) → auto-sync ingests
3. If queue reorder → update `user_queue_order` after user confirms
4. If correction to in-flight issue → resume implement worker with scope update
5. If a durable owner statement (chat message, issue comment by an `OWNER`, `MEMBER` or `COLLABORATOR`, or clarify-gate answer) reads as a
   ruling rather than a one-off task (per the classification fork above) → append it to
   `documentation/reference/product-principles.md` in the same turn:
   `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-ruling.ts --repo-root <abs> --slug <kebab> --source "<chat, issue #N comment or clarify-gate answer>" --verbatim "<exact words>" --interpretation "<durable constraint>" --surface "<glob>" --keywords "<term,term>" [--related "<refs>"]`.
   `--surface` (repeatable) names the files the ruling constrains, `--keywords` the terms in a diff
   that hint it applies. The script assigns the id, raises `rulings_revision` and takes the entry
   layout from the active mercure's template, else the bundled one; never write an entry by hand.
   `coordinator.md` § Chat Feedback Intake Protocol item 2 recognizes the resulting
   `awaiting-ruling-recheck` holds and drives the per-item close/amend/proceed disposition.

6. Every owner answer — to a gate (clarify, plan, design, ruling, merge escalation, blocker) or as
   a scope or priority instruction — is recorded the same turn as one dated line:
   `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts decision --text "<what the owner decided, one line>" [--refs <issues>]`.
   An answer that changes what the campaign covers ("add the dependency bumps", "park that, I do
   not own it") also updates the scope:
   `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope --kind <in|parked|deferred|blocked-upstream|out> --text "<what>" [--refs <issues>] [--reason "<why>"]`.
   One writer per pattern, so an answer is recorded once: in Pattern B the coordinator records
   every answer it relays, and the orchestrator records only an answer given to it directly, never
   one the coordinator relayed; in Pattern C the main-chat orchestrator records every answer.
   `status-page.md` § What the orchestrator records owns where each lands.

Never silently reinterpret user intent.
<!-- GENERATED by scripts/build.ts from src/references/clarify-gates.md — do not hand-edit -->
