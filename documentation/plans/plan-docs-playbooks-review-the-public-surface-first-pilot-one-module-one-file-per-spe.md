---
type: plan
summary: "docs(playbooks): review the public surface first, pilot one module, one file per spec"
status: archived
outcome: implemented
review_trigger: "on issue-close #2835"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2835"
track: quick
supersedes_adr: null
---

# Plan - Issue #2835

## Objective
The playbooks ask for one pilot module before scaling, review the public surface before the internals, and re-read a waiting document against `main`.

## Design decisions
- **The public surface** is what something outside a module depends on: exported names used elsewhere, command line flags, file schemas and config keys, worker return contracts, and playbook text another agent follows. Everything else is internal.
- **One sentence per rule, in one place.** `planner.md` owns the pilot rule and the split in a plan; `reviewer.md` owns the review order and states the list above once; `planner.md` refers to it.
- **Placement, to stay clear of the other open changes.** `planner.md`: both sentences go in step 7, "Generate Plan Sections", not in step 6 (#2832) or step 3 (#2834). `reviewer.md`: a new `### Review Order: Public Surface First` after "No-Checkout Rule" and before "Audit Checklist". `doc-governance.md`: a new `## Waiting Behind a Code Merge` after "Search-Before-Write".
- **One file per spec** (in the title, not in the acceptance criteria): `doc-governance.md`, "Canonical Naming", already says one file per concern. Add that a spec or a plan never shares a file with another concern, and that indexes, logs and journals are aggregates by design, since the process appends to them.
- **Wording tests, not checks.** The issue puts new checks out of scope; one test file reads the three documents.

## Touch-Paths
- `src/agents/planner.md`
- `src/agents/reviewer.md`
- `src/references/doc-governance.md`
- `scripts/public-surface-playbooks.test.ts`
- `fixtures/evals/fixtures.lock.json`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

Overlap: #2832 and #2834 also edit `src/agents/planner.md`, in other steps.

## Documentation Impact
The three playbooks are the change. No other document.

The route says `task_type: docs`, so review treats the pull request as docs-only: its description needs a Drift-Check Table, one row per changed rule, and a confirmation for any changed code block.

## Task Breakdown
- [ ] **Failing tests**: in the new test file, one test per row below. — **AC**: all four fail before the wording exists.
- [ ] **Wording**: the edits placed above, then `bun run build`. — **AC**: the four tests pass, and `reviewer.md` and `planner.md` stay within their content budgets.
- [ ] **Eval lock**: `bun run eval:lock write` for the changed reviewer text. — **AC**: `bun run verify` passes; only reviewer fixtures change in the lock.
- [ ] **Mutations**: apply each mutation once and revert it. — **AC**: each fails its named test.

## Issue acceptance criteria, red tests and mutations
| # | criterion | red test reads | mutation it must kill |
|---|---|---|---|
| 1 | `planner.md` asks for one pilot module, then the rules drawn from it, before scaling | step 7 names a pilot module, then the rules drawn from it, then scaling, in that order | swap the order or delete the sentence |
| 2a | `reviewer.md` separates surface from internals and starts with the surface | the new section exists before "Audit Checklist" and says the surface is reviewed first | move the section after the checklist; delete "first" |
| 2b | `planner.md` separates the two | step 7 asks a plan to name public surface changes apart from internal ones | delete the sentence |
| 3 | `doc-governance.md` covers a waiting document | the new section says it is read again against `main` before it merges | delete "against `main`" |

## Execution Strategy & Stop Conditions
- If the eval lock changes a fixture other than a reviewer one, stop and find which edit caused it.
- If a recorded reviewer fixture now fails its assertions, stop: it needs a new recording, not only a new lock.
- If #2832 or #2834 merged first, stop and rebase the sentences rather than rewriting their steps.

## Quality Gate Results
Checked on 2026-12-23, before implementation.

- touch_paths_declared: PASS (judged by hand)
- schema_baseline: PASS (judged by hand: no schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`)
