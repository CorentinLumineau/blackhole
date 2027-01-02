---
type: plan
summary: "Whitelist editable fields and normalize assignees in fake-forge patchIssue (issue #4182)"
status: current
review_trigger: "on issue-close #4182"
created: 2027-01-02
last_updated: 2027-01-02
issue: "#4182"
track: quick
---

# Plan: Whitelist editable fields and normalize assignees in fake-forge `patchIssue`

Issue #4182. `patchIssue` in `scripts/lib/e2e/fake-forge-routes.ts` previously spread the raw REST patch object directly onto `state.issues[idx]`. Because GitHub's `PATCH /repos/{owner}/{repo}/issues/{id}` sends `assignees` as `string[]`, storing that array verbatim corrupted `RestIssueRow.assignees` (`Array<{ login: string }>`), causing `mapRestIssue` to read `[undefined]` and subsequent `POST /assignees` calls to lose existing logins. Spreading arbitrary keys also allowed `{"number": 99}` to overwrite the issue's primary key.

## Touch-Paths
- `scripts/lib/e2e/fake-forge-routes.ts`
- `scripts/lib/e2e/fake-forge-state.ts`
- `scripts/lib/e2e/fake-forge-routes.test.ts`
- `documentation/plans/plan-kaizen-fake-forge-patch-issue-whitelist-assignees.md`
- `documentation/INDEX.md`

## Changes
1. Mirror `patchPull`'s whitelist pattern in `patchIssue` (`scripts/lib/e2e/fake-forge-routes.ts`), permitting only `title`, `body`, `state`, `state_reason`, `labels`, `assignees`, and `milestone`, preserving `state_reason` through `issueRow` (`scripts/lib/e2e/fake-forge-state.ts`), logging only applied fields in `write.fields`, and never overwriting `number` or arbitrary unknown keys.
2. Deduplicate list normalization into a single parameterized helper `normalizeNamedList(raw, key)` (`'login'` / `'name'`) rejecting arrays with invalid entries rather than emptying existing values, and normalize `milestone` per GitHub's REST API shape (finite positive integer → `{ number, title: String(number) }` or `null`).
3. Add falsifiable unit tests in `scripts/lib/e2e/fake-forge-routes.test.ts` asserting directly on stored `ForgeState` (`labels`, `assignees`, `milestone`, `state_reason`) plus invalid-entry rejection, preservation across subsequent `POST /assignees`, primary key protection (`number`), unknown-key rejection, and applied-fields logging.
4. Verify `documentation/INDEX.md` and run narrow verification checks (`bun run scripts/generate-doc-index.ts --check`, targeted `bun test`, `bun run typecheck`).
