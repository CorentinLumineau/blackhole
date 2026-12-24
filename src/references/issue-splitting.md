# Issue Splitting — when to split (not only epics)

Split when an issue holds **more than one separately-revertable concern**: a part one could
revert alone while the rest stays correct. Applies to **any** size label. Size alone never
splits: a `size:xl` issue with a single concern ships as one PR, and the plan keeps it
reviewable by ordering commits, not by filing children.

## Revert-unit rule

Ask of each candidate seam: "if this part were reverted, would the rest still build, pass and
make sense?" Yes for two or more parts means they are separate concerns, so split along that
seam. No means one concern, however many files or lines it touches.

## Split triggers

| Trigger | Action |
|---------|--------|
| Multiple unrelated concerns in one issue | Split by concern |
| Schema, lib and UI that each ship and revert alone | Split: schema → lib → UI |
| Explicit phases in body, each separately-revertable | One child per phase |
| Review would need domain + security + math passes on unrelated files | Split |
| `size:m` but spans 3+ separately-revertable concerns | Split to `size:s` children |
| Parent is epic | Orchestrator-led split (see `epic-orchestration.md`) |

Not triggers: size label, LOC estimate, estimated duration, file count, touch-path breadth.

## Grouping (the other direction)

When issues share an epic, milestone plan or overlapping touch-paths and each carries parsed
acceptance criteria, `wave_scheduling.pr_sizing` in effective `milestone` mode may **group** them
into one chain and one PR instead of splitting. Grouping and splitting are independent: several
small, same-concern issues ship together; one issue that mixes separately-revertable concerns
still splits. Consumer CI must attest an affected-test lane before effective `milestone` mode
activates — see `documentation/runbooks/pr-sizing-consumer-gate.md`.

## Do not split

- Single-file bug with clear AC and one test
- Docs-only change in one directory
- One concern that is large: an issue whose parts cannot be reverted independently
- User explicitly wants one PR (confirm via AskQuestion — carries `clarify-gates.md` § Gate Content Contract (R-003)'s Evidence: the "do not split" trigger that applies plus the estimated single-PR size)

## Child issue template

Every child from split:

```markdown
Part of #<parent>

## Acceptance criteria
- [ ] Testable item

## Scope
In: ...
Out: ...

## Dependencies
Blocked by #N (if any)

## Touch hints
- path/glob
```

Labels: target `size:s` or `size:m`. If a child still holds more than one separately-revertable concern → split again in handle.

## Parent issue after split

- Parent `status: blocked`, `phase: done` (tracking only)
- Remove the forge `ready` label at once (`gh issue edit <parent> --repo <owner/name> --remove-label ready`, or the REST fallback in `forge-channels.md`) and comment the child issue list on the parent, so no other lane claims it (#1901/#1884 on #1846/#1870)
- Word the parent's queue `notes` to contain `tracking issue` (e.g. `tracking issue: children #A, #B`): forge sync releases a blocked entry once every `#N` in its notes landed, unless the notes match `NEVER_RELEASE` (`scripts/lib/forge-sync.ts`), which has `tracking issue` as a member. A range such as `#2300-#2306` parses only its first `#N`, so without the phrase the parent is released early (#2118, #2137)
- Close parent when all children merged, or keep open as epic tracker
- Update queue: children `epic_parent: <parent>`, `depends_on` as needed

## Small issue that grows

During **plan** or **implement**, if scope expands by a new separately-revertable concern (growth in size alone is not a reason):

1. Stop implement worker if not yet merged
2. AskQuestion — user confirms split vs continue single PR, per `clarify-gates.md` § Gate
   Content Contract (R-003) (split sign-off gate class): Evidence names the specific § Split
   triggers row that fired plus the estimated PR size/domain count.
3. File children; move remaining work to child issues
4. Ledger any findings; defer to new issues as needed

Anti-pattern: one worker with "implement #N" and unbounded epic body.
