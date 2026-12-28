# Epic Orchestration Runbook

Applies when `phase-handle.md` flags an issue as epic-shaped. The orchestrator follows this runbook instead of going directly
to `phase-plan.md`.

See also: `issue-splitting.md` (split triggers and child template).

---

## 1. Detect epic

An issue is epic-shaped when **any** of these hold:

- Labelled `epic`
- Body describes multiple separately-revertable concerns (`issue-splitting.md` § Revert-unit rule)

A `size:l` or `size:xl` label, an LOC estimate or a long duration estimate alone does not make
an epic: a single concern ships as one PR whatever its size.

---

## 2. Split into children

Use `issue-splitting.md` split triggers to decompose the epic into child issues.

```
bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/forge-scope.ts create gh issue create --title "Child: <concern>" \
  --body "Part of #<parent>
## Acceptance criteria
- [ ] ...
## Scope
In: ...  Out: ...
## Dependencies
Blocked by #N (if any)
## Touch hints
- path/glob" \
  --label "size:s"
```

- Target `size:s` or `size:m` per child. If a child still holds more than one separately-revertable concern, split again.
- Update `queue.json`: each child gets `epic_parent: <parent_number>` and `depends_on` as needed.
- After queue update, write-back each child's non-empty `depends_on` to its issue body ([forge-sync.md](forge-sync.md) §6.5).
- In the same write, hold each child for the sign-off (`status: blocked`, `phase: handle`, `notes: awaiting-plan-approval`): a child left `ready` is planned before the owner answers.
- Parent issue: `status: blocked`, `phase: done`, `notes: tracking issue: children #A, #B, #C` (`issue-splitting.md` § Parent issue after split). It is never planned again, before or after the sign-off.

---

## 3. PO gate (design sign-off)

Surface the sign-off to the coordinator. A parked question names the children, not the parent, in
`--refs <child,child,…>`: they are what it blocks, and what its answer unblocks.
Conforms to `clarify-gates.md` § Gate Content Contract (R-003) — split sign-off gate class.

```
AskQuestion:
**Decision:** Approve the epic split (or request changes) before implementation begins.

**Why this gate fired:** Epic #<N> holds separately-revertable concerns or carries the `epic` label (`epic-orchestration.md` § 1 detect-epic trigger) and has been decomposed into child issues that need sign-off before any child enters the pipeline.

**Evidence:** Epic #<N> decomposed into 3 children:
- #A — <title / concern>
- #B — <title / concern>
- #C — <title / concern>

**Options:**
- **Approve as-is** — unblocks the children; they enter the normal handle → plan → implement pipeline. Strongest case: the split follows the documented triggers and each child is independently reviewable now.
- **Request changes** — re-split required; the children stay blocked until the revised child set is approved. Strongest case: a wrong seam here compounds across every child PR — one extra review cycle is cheaper than unwinding 3 merged children later.
```

Do **not** spawn any `planner` or `implementer` workers for children
until the user explicitly approves the split.

---

## 4. Wave scheduling

Once the PO approves, set each child `status: ready`, `notes: null`; the parent stays a tracking issue. Then schedule children via topological wave sort (`queue-dag.md`):

1. Compute execution waves from `depends_on` links.
2. Log `WAVE <N>` before spawning each batch.
3. Parallelise non-overlapping children (2–4 per batch max).
4. Children with `depends_on` wait for their dependency PR to merge before entering `plan`.
5. Under effective `pr_sizing.mode: milestone`, schedule milestones, not children (§ 7).

---

## 5. Implement children (normal pipeline)

Each child follows the standard campaign flow:
`handle → plan → implement → review → done`

The orchestrator treats each child as an independent issue after wave scheduling.
Apply the 5-field delegation contract (`orchestrator.md`) to every worker spawn.
Under effective `pr_sizing.mode: milestone` the plan and PR unit is the milestone (§ 7).

---

## 6. Parent closure

Close the parent epic when **all** children reach `phase: done` (PRs merged):

```
gh issue comment <parent> --body "<!-- blackhole:epic-complete -->
All children merged. Epic complete."
gh issue close <parent>
```

The `<!-- blackhole:epic-complete -->` marker stamps this as a campaign-authored comment
(`forge-sync.md` § Campaign Comment Identity Marker).

Update `queue.json`: parent `phase: done`, `status: merged`.

If a child is deferred or archived, add a comment on the parent explaining what
was left out and why (stamped with the same `<!-- blackhole:epic-complete -->` marker), then
close the parent anyway.

---

## 7. Milestones as the unit

Mirrors Mercure `x-initiative`: a milestone is one goal, one plan and one PR. Auto-scaling may cut parts that touch
different paths off an initiative milestone, each with its own plan and PR (`queue-dag.md` § Steps 4-5).

- **Effective `pr_sizing.mode: milestone`**: the planner returns one milestone plan per goal, not
  per child. Each child carries a one-line `goal` from its `Part of` / scope line; children that
  share a goal form one milestone. Two milestones never come from one revert unit
  (`issue-splitting.md` § Revert-unit rule).
- **Grouping**: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/epic-milestones.ts --input <epic.json> --config <config.json>`
  (pure function of JSON, `scripts/lib/epic-milestones.ts`) prints each milestone's
  `milestone_plan_id` (`<epic>-m<k>`), `lead` (first child in topological order), `children` and
  `stack_on`. A cycle between milestones exits 1 naming the ids.
- **Stacking**: a milestone with a child that `depends_on` a child of another milestone gets
  `stack_on: <that milestone id>` (V-STACK-02); an independent milestone has `stack_on: null`.
- **One plan, one PR**: the plan is `plans/issue-<lead>.md` on branch `${lane}/issue-<lead>` (`blackhole/issue-<lead>` with no lane); its
  frontmatter adds `milestone_plan_id` and `children`, every child's `plan_path` points to it, and
  the PR body closes every child (`Closes #a, #b`).
- **Queue**: the planner returns the ids and children; the orchestrator, the sole queue writer,
  sets `milestone_plan_id` on each child (`queue-dag.md` § Per-issue fields).
- **`pr_sizing.mode: issue`**, and any effective mode that is still `issue` (`consumer_gate_ready` or
  `ac_tag_pattern` unmet), keeps one plan and one PR per child, unchanged.
- **Cross-issue initiatives (ADR-085)**: `§ 7` groups children of a single epic under `milestone_plan_id`.
  To cluster initiative-less `ready` issues across the backlog into long-lived topic milestones
  (`initiatives` / `milestone_id` in `queue.json`), run the design step in
  `phase-handle.md` § Initiative design step (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/initiative-design.ts [--initiative <id>]`;
  `--extend` adds issues to an existing initiative without regrouping it),
  obtain the one owner sign-off gate per initiative (`clarify-gates.md` § Initiative sign-off gate), and
  claim each milestone just in time at plan start (`phase-plan.md` § Initiative milestone claim).

---

## State summary

| Epic state | `queue.json` entry |
|------------|--------------------|
| Detected, not split yet | `phase: handle`, `status: ready` |
| Split, awaiting PO gate | parent `phase: done`, `status: blocked`, `notes: tracking issue: children #A, …`; each child `phase: handle`, `status: blocked`, `notes: awaiting-plan-approval` |
| Approved, children in-flight | parent unchanged; children progress normally |
| All children done | `phase: done`, `status: merged` |
<!-- GENERATED by scripts/build.ts from src/references/epic-orchestration.md — do not hand-edit -->
