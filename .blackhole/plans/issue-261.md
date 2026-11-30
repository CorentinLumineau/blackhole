---
issue: #261
plan_base_commit: 2e0af02
track: skip
route:
  plan_mode: skip
  task_type: docs
  needs_clarification: false
  needs_design: false
  needs_split: false
  confidence:
    plan_mode: 92
---

# Plan - Issue #261

## Objective

Add an **Iron Law statement + a 2-column anti-rationalization table (excuse → reality)** to
`src/agents/reviewer.md`'s BLOCK-severity enforcement, phrased in blackhole's own V-code
language (NOT copied verbatim from mercure). The table must defend the reviewer against
rationalizing the **downgrade or suppression of a legitimate BLOCK finding** (SOLID CRITICAL,
`V-SEC-01/02`, `V-TEST-01/02`, `V-PAT-01`) under "looks mostly fine" / small-change /
time-pressure framing. Pure prompt-content change to one existing file. No new skill, mode,
schema, or config gate.

## Touch-Paths

- `src/agents/reviewer.md`  (source of truth)

Note: `bun run build` regenerates the platform mirrors (`.claude/agents/reviewer.md`,
`.agents/build/agents/`, `plugins/blackhole/`, `codex-agents/reviewer.yaml`, etc.) from this
source. The implementer MUST run the build so generated outputs stay in sync (`verify.ts`
build-in-sync check), but must NOT hand-edit any generated file.

## Design notes for the implementer

1. **Distinct from the existing §12 table.** `reviewer.md` §12 ("Suggestion Proportionality
   Gate") already has a "Rationalization Table" — but it guards the *opposite* direction:
   rejecting the reviewer's own **over-scoped** findings ("while we're here, also fix…"). The
   #261 gap is the reverse: defending a *real* CRITICAL/HIGH BLOCK finding against improper
   **downgrade/suppression**. Do NOT merge into or restate §12; add a new, clearly-scoped block
   near the top of the Audit Checklist (a new `### 0. Iron Law — BLOCK Findings Are Not
   Negotiable` section before `### 1`, or an equivalent top-of-checklist placement) so it frames
   the whole audit.

2. **Iron Law**, blackhole-native phrasing, e.g.:
   *"NO BLOCK FINDING IS DOWNGRADED OR SUPPRESSED WITHOUT CONCRETE, CITED EVIDENCE THAT THE
   VIOLATION DOES NOT EXIST."* A BLOCK severity (per `blackhole-vcodes.md`) is fixed by the
   V-code table, never by reviewer mood or PR framing.

3. **Anti-rationalization table** — 2 columns (Excuse → Reality). Pre-name the specific excuses
   from the issue, each pointing back to the concrete blackhole V-code / severity, e.g.:

   | Excuse | Reality |
   |--------|---------|
   | "The PR looks mostly fine overall." | Review is checklist-driven, not impression-driven. A single `V-SEC-01`/`V-SOLID-01` BLOCK stands regardless of overall polish. |
   | "It's just a small change." | Small diffs with a CRITICAL violation are still CRITICAL — `size:xs` never lowers a V-code's severity. |
   | "Tests mostly pass." | `V-TEST-01/02` is BLOCK if *any* new logic is untested or tests weren't written first — "mostly" is a fail. |
   | "I'll score its confidence <50 and suppress it." | §11 confidence bands gate genuine uncertainty, not inconvenience — a statically-confirmable BLOCK finding is >80 confidence by §11's own signals. |
   | "The user seems in a hurry." | Quality gates exist to protect the campaign from urgency; time pressure is never a downgrade rationale. |

   (Implementer may refine wording/rows, but must keep it blackhole-V-code-anchored and cover the
   issue's named excuses: "looks mostly fine", "small change", "tests mostly pass".)

4. **Interaction with §11.** Explicitly tie the Iron Law to §11's confidence gate so the table
   can't be bypassed by mis-scoring a finding <50 — reference §11's "Confidence-raising signals".

## Verification

- `bun run verify` passes (build-in-sync + schema checks).
- `grep -n "rationaliz\|Iron Law\|Excuse" src/agents/reviewer.md` now returns matches (the gap
  the issue cites — `grep` returned zero — is closed).
- Generated mirror (`.claude/agents/reviewer.md` / `codex-agents/reviewer.yaml`) reflects the
  new content after build.

## Rollback

Revert the single-file edit + regenerated build outputs on the `blackhole/issue-261` branch.
No schema/config/API surface touched (`V-API-01` N/A).
