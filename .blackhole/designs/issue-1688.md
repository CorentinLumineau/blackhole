---
issue: "#1688"
kind: concept-design
design_base_commit: 0eb9c6be0
status: awaiting-owner-concept-approval
---

# Concept design - #1688, route flags binding at dispatch

## 1. Problem and owner intent

Issue #1688 (bug, P3, priority 36), from the 2026-11-29 hand-rolled run:

> "The orchestrator ... dispatched about 110 issues with a hand-written rolling Workflow script that ran route -> plan -> implement -> review for every issue. It ignored the route flags. 27 issues were flagged `needs_design`, 2 `needs_brainstorm`, 41 `needs_research`, `needs_investigation` or `needs_analysis`, 8 `needs_split` and 3 `needs_clarification`."

> "Nothing in the plugin makes the route flags binding at dispatch time."

Done when: "A campaign run with a hand-written or canonical script cannot implement a `needs_design` issue without the owner's concept approval. A test dispatches one such issue and the implementer refuses."

Latest owner comment (binding, 2026-11-29): dispatch never claimed the issues, so `merge-pr.sh` refused 15 approved PRs with "missing in-progress:claude or a blackhole campaign label". The canonical workflow must "claim at dispatch" (consumer claim label from its contract, else the campaign label), and the merge step must report a missing claim "as one actionable line".

Owner rulings quoted in the issue: waves are cut by dependencies only, no concurrency cap (2026-11-29), a memory floor protects the host; the owner agrees at the concept stage, agents implement after.

Assumption (one line): "binding" means a mechanical refusal a brief cannot switch off, not better prose.

## 2. Constraints from the repo

- `scripts/route-artifacts.ts:48-52`: no route recorded exits 1 (already fail-closed) but only when reached.
- `scripts/route-artifacts.ts:38-42`: the whole check exits 0 ("skipped") when docs governance is off. That is a fail-open path the issue's "cannot be waived" ask must close for route flags that are not about documents.
- `scripts/lib/route-artifacts.ts:24-35`: `promisedRoutes` knows design/analyze/investigate/research artifacts; it has no notion of `needs_brainstorm`, `needs_split`, `needs_clarification`, nor of owner approval. It checks a staged manifest entry only.
- `src/references/phase-implement.md:8` and `src/references/claude-code-native.md:84`: the gate is a checklist line the worker is asked to run. Nothing records that it ran or what it returned. This is exactly the issue's root cause 1.
- `scripts/campaign-record.ts:217-224` and `:48-63`: `decision`, `park` and `resolve` already write `owner-decisions.json` / `pending-decisions.json` through the write guard. A concept approval can reuse `resolve`; no new owner-facing store is needed (V-INT-02).
- `src/references/orchestrator-dispatch.md:241-255`: `resume_context: design_approved` exists, set by the orchestrator only. The approval is currently a conversational fact, not a recorded one.
- `src/references/worker-schemas.md` plus `scripts/lib/worker-json/*`: the worker JSON validator is the one place every implementer return passes (V-BRIEF-01). A "implemented after a non-zero dispatch exit" rule can live there.
- No `workflows/` directory exists; `src/references/multitask-mode.md:8` and `claude-code-native.md:80-90` describe Pattern C only as prose. A shipped script must be a build input compiled to every target (`scripts/lib/build/targets.ts`).
- No `contributor-contract.json` exists in this repo, so no owner-gated paths are named here. The claim label comes from a consumer's contract at runtime; the claim step must treat an absent contract as "use the campaign label" (`config.json` `issue_labels.campaign`).
- `.blackhole/queue.json` writes are orchestrator-only (`blackhole-state.md` § Single-writer): a workflow script returns routes as JSON; a script records them.

## 3. Options

| Option | Complexity | Fail-closed strength | Reversibility | Consistency |
|---|---|---|---|---|
| A. Harden the gate script only (route-artifacts gains approval, brainstorm, split, clarification; no fail-open; implementer stub + worker-JSON rule) | Low | Strong for any script that still calls the gate; weak if a script never calls it | High | High: extends existing V-AUTO-03 |
| B. A + canonical workflow (`workflows/campaign-chains.js`), route-record script, claim step, lint | High | Strongest: the happy path is also the only shipped path | Medium | New artifact class (shipped workflow) |
| C. Move enforcement to the write side: the implementer worktree/branch creation refuses without a recorded dispatch token minted by the gate | Medium | Strongest against hand-rolled scripts, because the implementer cannot start without the token | Medium | New mechanism, close to ADR-065's "no blocking PreToolUse guards" territory |

Consequences:

- A alone repeats the 2026-11-29 failure mode: a hand-written script that never invokes the gate still passes, because the implementer is the only other line and today it trusts its brief.
- B fixes the happy path and the lint, but the implementer's own refusal (part of A) is still what stops a hand-rolled script. B without A is decoration.
- C makes the refusal independent of the caller, at the price of a token file the worker must find, and it must survive worker respawns and worktree moves.

## 4. Strongest case for the option I do not recommend

The case for C: the incident was a caller that skipped the gate, and the fix that survives any caller is the one the implementer cannot start without. Issue root cause 1 says "one sentence in a brief switched the gate off"; a token minted by `route-artifacts.ts` and verified by the implementer's own first command removes the brief from the loop entirely, so a hand-written script cannot forget the flags even if it never reads this repo's docs. It also gives the status page and the reviewer a single recorded fact ("dispatch cleared at T") instead of an inferred one.

Why I still do not pick it first: the implementer stub verifying the same script (A) gives the same property with no new state file, because the implementer can run `route-artifacts.ts --phase dispatch` itself as its first step and fail the worker JSON when it exits non-zero. C is the escalation if slice 2 shows briefs can still talk the implementer past it.

## 5. Recommendation

A then B, in slices, with the implementer-side refusal (A) landing first because it is what makes a hand-rolled script harmless. Concretely:

1. The gate becomes the single, unwaivable dispatch decision. It reads the route and refuses: no route; `needs_clarification` or `needs_split` (park); `needs_research`/`investigation`/`analysis` without the investigator artifact; `needs_design`/`needs_brainstorm` without a recorded owner concept approval for that issue and body hash. It no longer exits 0 on docs-governance-off for the route-flag checks.
2. Concept approval is recorded through the existing `campaign-record.ts resolve` path, keyed by issue and body hash, so an issue edited after approval needs approval again.
3. The implementer agent definition runs the gate first; a non-zero exit returns a non-implementing status. The worker-JSON validator rejects an implementer return that opened a PR after a recorded non-zero dispatch exit.
4. The canonical workflow, route-record script, claim step, lint and status-page row follow, each on the same gate.

## 6. Split proposal (needs_split)

| # | Title | Depends on | Acceptance criteria |
|---|---|---|---|
| S1 | `route-artifacts`: fail-closed dispatch gate with concept-approval and park rules | none | (a) no route, `needs_clarification`, `needs_split` each exit 1 with a distinct reason; (b) `needs_design`/`needs_brainstorm` exit 1 without a recorded approval matching issue number and body hash, exit 0 with one; (c) docs-governance-off no longer returns exit 0 for these checks; (d) unit tests cover every branch, red before green |
| S2 | Implementer refuses after a non-zero dispatch; worker-JSON rule | S1 | (a) `src/agents/implementer.md` states no brief overrides the gate and runs it first; (b) `validate-worker-json.ts` fails an implementer return that implemented after a recorded non-zero dispatch exit; (c) a test dispatches one `needs_design` issue and the implementer returns the refusal (the issue's Done-when); (d) `bun run build` second run leaves no diff |
| S3 | Route-record step and claim-at-dispatch | S1 | (a) a script records returned routes into `queue.json` before any implement pass, through the write guard; (b) claim adds the consumer contract's claim label, else `issue_labels.campaign`; (c) the merge step prints one line naming a missing claim, not the generic lane/approval message; (d) tests for contract-present and contract-absent |
| S4 | Canonical rolling-wave workflow (`workflows/campaign-chains.js`) | S1, S2, S3 | (a) per-issue branching exactly as the issue's list; (b) waves cut by dependencies only, no concurrency cap, memory floor honoured; (c) used by Pattern C and the orchestrator agent docs; (d) compiled into every target by the build, second build no diff |
| S5 | Lint / doctor and status-page concept row | S1 | (a) doctor flags a brief or script that tells workers to continue past a V-AUTO-03 refusal, with a fixture that fails then passes; (b) status page shows "awaiting your concept approval: N" with the design cards linked; (c) `V-CONFIG-03` status coverage satisfied if a block is added |

## 7. ADR needed

Yes, one short ADR: "Route flags are binding at dispatch; the gate is unwaivable and concept approval is a recorded fact." It records the fail-closed rule, the body-hash key, and the rejection of option C for now (with the escalation trigger). It must read ADR-065's amendments before citing it. Drafted in slice S1, not now.

## 8. Open questions for the owner

1. Is "recorded concept approval" a `campaign-record.ts resolve` answer on a parked decision (one tap on the decide round), or must it be a distinct explicit "approve concept" action? This changes S1's input shape and S5's UI.
2. Should an edit to the issue body after approval invalidate it (body hash), or only an edit to the design note?
3. `needs_brainstorm` is a thinking route: does approval of the brainstorm output count as the same concept approval, or is it a second gate before design?

## 9. What the owner needs to decide (R-003 executive summary)

- **Why**: a script skipped the gate and 110 issues ran without design; the gate must hold without anyone's cooperation.
- **Evidence**: gate skips on docs-governance-off (`route-artifacts.ts:38-42`), checks artifacts but not approval (`lib/route-artifacts.ts:24-35`), and runs only if asked (`phase-implement.md:8`).
- **Options**: A gate only, B gate plus canonical workflow, C token at implement start. Recommend A then B in 5 slices.
- **Decision**: approve the concept and the 5-slice split, and answer questions 1-3.

## 10. Concept card

1. The gate becomes the one unwaivable dispatch decision: no route, park flags, missing investigator output or missing owner concept approval all refuse.
2. The implementer runs that gate first and the worker-JSON validator rejects any implement-after-refusal; a shipped canonical workflow, route-record and claim step make the happy path the safe one.
3. Five reviewable slices (gate, implementer refusal, record and claim, workflow, lint and status row); one short ADR.
