---
type: plan
summary: "Every merge path runs the whole merge gate, and the gate says what it does not cover without branch protection"
status: archived
outcome: implemented
review_trigger: "on issue-close #3210"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3210"
track: standard
supersedes_adr: null
---

# Plan - Issue #3210

## Objective
Every path in the playbooks and scripts that can merge a pull request is listed in one place, each one runs the whole merge gate, and the text says what the gate does not cover when the forge protects no branch.

Constraints: the text names no repository and works for GitHub, Gitea and GitLab. `merge-gate.md` and the Merge protocol section of `phase-loop.md` are at their line limit, so edits there add no line. A decision on a `needs-chef` hold follows the rule that exists: a merge is an owner gate in every mode (`decision-parking.md` § Switch).

## Touch-Paths
- `scripts/lib/merge-modes.ts`
- `scripts/merge-train.ts`
- `scripts/merge-train.test.ts`
- `scripts/merge-stacks.ts`
- `scripts/merge-stacks.test.ts`
- `scripts/lib/merge-gate/merge-risk.ts` and its test (the comment names the owner)
- `scripts/lib/merge-gate/batch-verify.ts` (comment only)
- `e2e/scenarios/capacity-and-merge-risk/golden/trace.json`
- `src/references/orchestrator-dispatch.md` (the resume after a semantic conflict)
- `ARCHITECTURE.md` (one line that names who decides a held pull request)
- `src/references/phase-loop.md`
- `src/references/merge-gate.md`
- `src/references/merge-risk.md`
- `src/references/queue-dag.md`
- `src/references/project-thread-mode.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

Not touched: `scripts/lib/pareto-order.ts` and `mergeEligible` in `merge-gate.md` § 1 (the open pull request 3196 fixes the shared pull request there), `scripts/merge-risk.ts` (an override flag would let one command line lift the hold).

## Documentation Impact
- `phase-loop.md`: new section `## Merge paths and a target branch without protection`, after the Merge protocol. The train sentence states the rule: `merge_command` is a wrapper that runs every gate `step` leaves out and pins its merge to the head it checked; a bare forge merge command is not allowed. Step 4 names the one exception to its hold: a recorded owner answer for this head and this verdict. After the CI wait, step 2 runs the protocol again from step 0. The file has room for 60 lines.
- `merge-gate.md`: the list of gates the train does not run, and the list of steps that stay per pull request in a batch, are complete. The head of the file points to the new section.
- `merge-risk.md`: what happens after a decision on a held pull request: the question is parked for the owner, the recorded answer is the only permission, the label and the note are both cleared, the pull request leaves the train.
- `project-thread-mode.md`: a CI event runs the protocol from step 0, not from 2.5.
- `queue-dag.md`: the fold names the check of the folded issues.

## Critical Files
- `scripts/merge-train.ts` (`makeDeps`): throws a usage reason for an unusable config; exit 2.
- `scripts/merge-stacks.ts` (`main`): the only shipped script that lands a pull request with a fixed call.
- `src/references/phase-loop.md` § Merge protocol: the one procedure all paths must run.

## Codebase Conventions
- `scripts/lib/merge-modes.ts` holds the values of `merge_mode` and imports nothing.
- `readJsonFile(file, label)` reads a config; `makeDeps` treats a missing file as an empty config.
- A refusal in `merge-stacks.ts` is exit 1, and a state that could not be read is exit 3; neither may be written as `merged`.
- Specs of `merge-stacks` run the command against the fake forge; specs of `merge-train` call `makeDeps`.

## Database/API Schema Changes
None.

## Threat Model
| Threat | Description | Severity | Status |
|---|---|---|---|
| Spoofing | A comment on the pull request, or a decision row an agent wrote, claims that a held change was approved | High | Mitigated: the permission is the owner's bare approval of that question's `PD-` id, which only `resolve` writes; a refusal of the id voids it |
| Tampering | Commits are pushed after the decision on a held pull request | High | Mitigated: the decision covers one head SHA, and the merge call pins it |
| Repudiation | A held pull request lands with no trace of who decided | Medium | Mitigated: the answer, the head and the categories are recorded in `owner-decisions.json` and repeated on the pull request |
| Information Disclosure | None: no new output beyond the merge mode | Low | Accepted Risk: a config value the operator set |
| Denial of Service | A campaign in `leave-open` that used the train or the stack script stops merging | Medium | Mitigated: that mode promises that the campaign never merges; the refusal names the config key |
| Elevation of Privilege | A path merges without review, hold check or merge risk because its text leaves them out | High | Mitigated: this change |
| Elevation of Privilege | The train starts a `merge_command` that checks nothing | Medium | Accepted Risk: whoever can write the train's queue file and start the train can already run a forge merge with the same credentials, so nobody gains a right; the script cannot know what a command checks, the text forbids it and the new section lists it as not covered |
| Elevation of Privilege | A person, or an agent that skips a step, merges or pushes on an unprotected branch | Medium | Accepted Risk: the forge already gives them that right and this change neither adds to it nor can take it away; the new section says so and names branch protection as the control |

## Dependency Blast-Radius
| Consumer | Class | Note | Verification |
|---|---|---|---|
| `scripts/merge-train.ts` with `merge_mode: "leave-open"` | BREAKING, wanted | `step` exits 2 and names the key; before, it merged | reasoned: one spec for each mode |
| `scripts/merge-stacks.ts` with `merge_mode: "leave-open"` in the campaign config under `--repo-root` | BREAKING, wanted | exit 1 before any call to the forge; `--fold` still works, because it merges nothing | reasoned: a spec asserts the exit and that the forge log is empty |
| both scripts with another mode, no mode, or no config file | TRANSPARENT | judged as before | reasoned: no existing spec sets a mode; one new spec has `immediate` |
| `phase-loop.md` step 4 | TRANSPARENT | exit 1 already means "no merge, never write `merged`" | reasoned: text read |
| `lib/campaign-status/launch-flags.ts` (reads `MERGE_MODES`) | TRANSPARENT | the constant is unchanged | reasoned: one new export beside it |

## Root cause
Each path that came after the first one names the part of the gate it replaces, not the part it must still run. No place lists the paths, so the gaps were not visible.

- **Chosen**: complete the texts at the point where each path is described, turn the one rule that is simple in every repository (`leave-open` never merges) into code in the two scripts that can merge, and add one section that lists the paths and the limits.
- **Rejected**: one script that runs every step and then merges. It is the harder and stronger answer, because code would tie the checks to the merge call. It has to cover three forges, stacks, batches and the train, and it replaces the merge step of every campaign. That is a design of its own, not a part of this issue; the pull request names it as the next step.
- **Rejected**: require `{head}` in the train's `merge_command`. A wrapper that takes only the number and reads the head itself is valid today, is in use, and would stop.

## Task Breakdown
- [ ] **Specs**: `merge-train` and `merge-stacks` refuse `leave-open` and keep working with `immediate`. — **AC**: the `leave-open` cases fail before the change; the stack spec shows that no request reached the forge.
- [ ] **Scripts**: `leaveOpenRefusal(config)` in `merge-modes.ts` returns the reason or `null`; both scripts call it. — **AC**: `merge-train.ts step` exits 2 and `merge-stacks.ts merge` exits 1, both with a text that names `merge_mode`; typecheck passes.
- [ ] **Texts**: the four references. — **AC**: each path of the investigation has a row; each row says what runs before the merge; the limits without branch protection are listed; the content gates pass and the build leaves no drift.

## Execution Strategy & Stop Conditions
- If a text needs a new line in a section that is at its limit, shorten that text; do not raise the limit.
- The pull request 3196 holds the code half of the row for a shared pull request. If it is closed without a merge, that half comes back here.
- If `git merge-tree` against an open pull request reports a conflict in a hand-written file, stop and wait for that pull request.

## Sprint Contract
- Every merge path has a row that names what runs before the merge.
- A `leave-open` campaign cannot merge through a shipped script.
- A held pull request has one written way to merge after the decision, and it runs the rest of the gate.
- The text says that without branch protection the gate is a procedure, and what it cannot stop.

## Plan Critic Results

- Audit 1: completed, 7 findings
- Audit 2: completed, 4 findings

| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |
|---|---|---|---|---|---|---|
| 1 | implementation-readiness | major | Touch-Paths / Documentation Impact (merge-risk.md 'after a decision', phase-loop.md step 4 | Step 4 of the protocol holds a decided pull request again, because it does not name the exception | At HEAD 1d9133f6a: src/references/phase-loop.md:226-231 ('Exit 1: **do not merge** ... **STOP** this issue's merge for the turn') and :232-233 (leave-open still runs the hold half). scripts/merge-risk.ts:91 returns 1 whenever auto | resolved: the plan was revised for it |
| 1 | implementation-readiness | major | Threat Model (Spoofing, Repudiation) / Sprint Contract 'one written way to merge after the | The decision has no trusted place that survives a turn | src/references/decision-parking.md:113-123 (the three sources), :143-152 (resolve writes owner-decisions.json), :169-170 (campaign-record.ts decision --refs). scripts/lib/forge-sync.ts:694-699: the label re-adds the note, and only | resolved: the plan was revised for it |
| 1 | implementation-readiness | major | Threat Model (Elevation of Privilege 'Mitigated') / Constraints 'Who may take a needs-chef | The agent that was refused could approve itself, against the owner-gate rule | src/references/merge-risk.md:18-20 at HEAD ('stays open for Chef (the orchestrator / owner)'). src/references/phase-loop.md:230-231. src/references/decision-parking.md:17-20 ('Owner gates stay blocking in every mode: ... merges, m | resolved: the plan was revised for it |
| 1 | implementation-readiness | major | Task Breakdown 'each path of the investigation has a row' / issue acceptance criterion 1 | The path list misses the host repository's merge script and two resume points that skip steps | At HEAD: src/references/phase-loop.md:176 and src/references/merge-gate.md:304-305 ('consumer `merge-pr.sh` / Pattern B included'). src/references/phase-loop.md:150 ('to resume steps 3-5 once the CI-green signal lands'). src/refer | resolved: the plan was revised for it |
| 1 | implementation-readiness | major | Critical Files (merge-train.ts) / Threat Model 'A path merges without review, hold check o | The train still reaches a merge without the gate, and cannot be told of a decision | scripts/lib/merge-gate/merge-train.ts:110-113 (merge_command only has to be a non-empty array of strings), :242 (the label is the only needs-chef check), :270-274 (substitution does nothing when {head} is absent). src/references/m | resolved: the plan was revised for it |
| 1 | implementation-readiness | nit | Dependency Blast-Radius (scripts/merge-stacks.ts with leave-open) | The refusal also covers `--fold`, which merges nothing | scripts/lib/native-stack.ts:363-376 (the fold branch dissolves and returns 'advised', no merge call) and :262 and :366 (single caller of dissolveNativeStack). src/references/merge-gate.md:474. src/references/queue-dag.md:377-396 ( | resolved: the plan was revised for it |
| 1 | implementation-readiness | nit | Investigation row 'one PR that closes several issues' / Execution Strategy | The row for a shared pull request is true in code only with pull request 3196 | scripts/lib/pareto-order.ts:142-150 at HEAD. src/references/merge-gate.md:29-53 at HEAD (mergeEligible(issue)). Plan § Touch-Paths 'Not touched' and § Execution Strategy. PR 3196 is OPEN and also edits merge-gate.md and queue-dag. | resolved: the plan was revised for it |
| 2 | comprehension | major | Documentation Impact (phase-loop.md train sentence) / Task Breakdown | The rule for `merge_command` is announced and never stated | At 1d9133f6a, src/references/merge-gate.md:222-223 only describes merge_command as an argv array with {pr} and {head}; lines 250-254 leave mergeEligible, the pipeline verdict, review artifact promotion and merge-risk classificatio | resolved: the plan was revised for it |
| 2 | comprehension | nit | Documentation Impact (merge-risk.md: after a decision on a held PR) | Step 4 needs a pointer, and the label must be named | At 1d9133f6a, src/references/merge-risk.md:59-61 reads 'Hold mechanics (`phase-loop.md` step 4, not here)'; src/references/merge-gate.md:247 makes 'no `needs-chef` label' a gate of the train's step. | resolved: the plan was revised for it |
| 2 | comprehension | nit | Dependency Blast-Radius | The specs of merge-train do write a config file | At 1d9133f6a, scripts/merge-train.test.ts:690 defines `config()`, which writes config.json, and it is passed to makeDeps at lines 707, 708, 717, 742 and later. | resolved: the plan was revised for it |
| 2 | comprehension | nit | Codebase Conventions / Execution Strategy & Stop Conditions | The file limit of `phase-loop.md` decides the size of the section | src/references/phase-loop.md is 546 lines at 1d9133f6a; scripts/lib/build/content-gate-facts.ts sets 'src/references/*.md' to maxFileLoc 606 and CONTENT_GATE_WARN_RATIO = 0.85. | resolved: the plan was revised for it |
