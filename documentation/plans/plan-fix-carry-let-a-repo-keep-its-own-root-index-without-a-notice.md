---
type: plan
summary: "docs_governance.root_index: own tells the carry that the repo keeps its own documentation/INDEX.md, so it neither touches the file nor prints a note"
status: archived
outcome: implemented
review_trigger: "on issue-close #4149"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4149"
track: quick
related: [documentation/plans/plan-carry-step-guards-a-foreign-root-documentation-index-header.md]
---

# Plan - Issue #4149

## Objective

A repo that keeps `documentation/INDEX.md` by hand still gets one `note:` line on every carry. The first
criterion of the issue (a pull request that leaves its issue open keeps the plan live) is already met by
the `--issue-stays-open` switch. This plan covers the second one only.

Root cause: the carry can only guess from the shape of the file that the repo owns it, so it has to say
so each time. The repo knows, and had no way to state it.

## Decision

A config key, `docs_governance.root_index`, with the values `"generated"` (default) and `"own"`.

- **Printing once per config** was the other accepted option. It needs a stored "already said" mark that
  every worktree and machine would have to share, for one line of text.
- **Dropping the note for everyone** would hide the case where a generated index was edited by hand and
  silently stops being refreshed.

`"own"` switches the whole step off, not only the line: a repo that owns the file does not want it
created or rewritten when its shape happens to look generated. The cost is that a damaged index is not
reported either, and the config reference says so.

## Public surface

- New config key `docs_governance.root_index`. Any value other than the two above stops the carry with
  exit 1 and names the key, before anything is written. It is not read when `docs_governance` is off.

## Touch-Paths

- `scripts/carry-staged-artifacts.ts` and its test
- `scripts/lib/carry-staged-artifacts.ts` and its test
- `scripts/lib/carry-writer.ts` and its test
- `scripts/lib/merge-gate/review-artifact.ts`
- `src/references/config-template.md`
- `src/references/doc-governance.md`
- `documentation/INDEX.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Task Breakdown

- [ ] **Resolve the key**: **AC**: `resolveOwnRootIndex is true only for "own"; an absent file, block or key keeps the generated index` passes in `scripts/lib/carry-staged-artifacts.test.ts`.
- [ ] **Leave the index alone**: **AC**: `ownRootIndex never creates a root index and never rewrites one blackhole could regenerate` passes in `scripts/lib/carry-writer.test.ts`.
- [ ] **Print nothing**: **AC**: `docs_governance.root_index "own" carries the plan, leaves the index alone and prints nothing about it` passes in `scripts/carry-staged-artifacts.test.ts`.
- [ ] **Refuse a typo**: **AC**: `an unknown docs_governance.root_index exits 1, names the key and carries nothing` passes in the same file.
- [ ] **Document it**: **AC**: the config reference has a row for the key and `doc-governance.md` § Foreign root index names it.
