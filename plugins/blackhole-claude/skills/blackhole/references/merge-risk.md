# Merge Risk — Merge Method and Low-Risk Merge Gate

Split out of `merge-gate.md` (formerly its § 9). The merge-eligibility algorithm stays there; this
file owns only the merge method and the low-risk automerge gate. Consulted by `phase-loop.md`
§ Merge protocol **step 4**, and by `merge-gate.md` § 4 for each merge in a gated batch.

## `classifyMergeRisk(pr) -> automerge | needs-chef` — low-risk merge gate

**Merge method.** Blackhole merges with `--squash` by default. A PR that has open stacked children
is merged with `--merge` (a merge commit) when the repo allows it, because the child then already
contains the parent's tip and recovery (`merge-gate.md` § 7) is a retarget with no commit, no push
and no CI rerun. When the repo allows no merge commit, it stays `--squash` and `merge-gate.md` § 7's
replay is mandatory. `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-repair.ts merge-method --queue <abs queue.json>
--repo-slug <owner/repo> --forge <config.forge> --issue <N>` prints the choice as JSON (`method`,
`flag`, `reason`); with unreadable repo settings and open stacked children it prints `hold: true`
and exits 3 instead of choosing squash; `phase-loop.md` step 4 runs it.

Blackhole may merge **its own** PRs only when CI is already green (step 1 / C3) **and** the
diff is low-risk. Any other PR that has reached this point stays open for Chef (the owner,
§ After the decision) with label `needs-chef` and a short comment saying why. This is a PR-quality signal, not a
fourth `mergeEligible()` condition (same shape as `merge-gate.md` § 6 / Step 0.6).

**Own PR:** head ref is `<lane>/issue-N` or `<lane>/issue-N-<slug>` (`V-BRANCH-03`; `blackhole/` when no lane is set). An omitted head ref is treated as own
(the merge protocol already only considers campaign issues), an empty one exits `2`. Any other head is a hold, and so is a head in a fork whatever its branch name.

**Low-risk:** the changed-file list (and optional unified diff) touches **none** of:

| Category | Typical paths / content |
|----------|-------------------------|
| `auth-login` | `auth/`, `login`, `oauth`, `sso`, `passport`, `*password*`, `*jwt*` |
| `secrets-env` | `.env*`, `secrets`, `credentials`, `*.pem`/`*.key`, `.ssh/`, `.aws/credentials` |
| `prod-db` | paths combining prod/production with db/database/sql/postgres/mysql/mongo |
| `migrations` | `migrations/`, `migrate/`, `prisma/migrations/`, alembic, knexfile, flyway |
| `github-workflows` | `.github/workflows/**` |
| `release-tag` | `.releaserc*`, `release-please*`, `semantic-release*`, any path matching `release.hold_paths` (`config-template.md`), and `package.json` version bump (only when the repo's `release.version_bump` is `at-cut`, the default; under `per-pr` a version change is routine) |
| `deletes-data` | `data/`/`dumps/`/`*.sql`/`*.csv` files deleted or renamed away, or `DROP TABLE`/`TRUNCATE TABLE x`/`DELETE FROM`, or `TRUNCATE` followed by a table name (`TRUNCATE x`, `TRUNCATE ${t}`; the word `truncate` followed by a quote, comma or `(`, as in shell command lists and calls, does not count), in a patch to a `.sql`/`.dump`/migration file or to non-test, non-markdown code (the classifier's own source and its built copies are exempt) |

Mechanical check (exit `0` automerge, `1` hold, `2` usage or empty/malformed diff) — judgment is above, arithmetic is not
here:

```
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-risk.ts --name-status <abs> [--patches <abs unified diff>] --head-ref <branch> --head-is-fork <true|false> [--config <abs .blackhole/config.json>]
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/merge-risk.ts --files <abs json> [--config <abs .blackhole/config.json>]
```

`--config` resolves `release.version_bump` through `readVersionBump` and `release.hold_paths`
through `readReleaseHoldPaths` (`config-template.md`); without `--config` the model is `at-cut`
with no extra held paths, and an invalid value for either key is a usage error (exit 2).

`--files` JSON is `{ files: [{path, status, previousPath?}], patches?: [{path, patch}], headRef?, headIsFork? }`; `status` is a git letter or a forge word (`added`, `modified`, `changed`, `removed`, `deleted`, `renamed`, `copied`), and any other exits `2`, as does a rename without `previousPath`.
`--head-is-fork` (`headIsFork`) is required with a head ref: `gh api repos/<owner>/<repo>/pulls/<n> --jq '.head.repo.full_name != .base.repo.full_name'`.
`--name-status` is `git diff --name-status origin/<target_branch>...<PR head sha>`, the head fetched first (or, for GitHub API
without a local fetch, `gh api --paginate repos/<owner>/<repo>/pulls/<n>/files --jq '.[] | if .status == "renamed" and .previous_filename then "R\t\(.previous_filename)\t\(.filename)" elif .status == "copied" and .previous_filename then "C\t\(.previous_filename)\t\(.filename)" elif .status == "removed" then "D\t\(.filename)" elif .status == "added" then "A\t\(.filename)" else "M\t\(.filename)" end'`).
`--patches` is `git diff origin/<target_branch>...<PR head sha>`, which has no size limit (`gh pr diff` fails above 300 files); without it, `deletes-data` is path/status only.
Every file of the list must be in it, whole: an empty, partial, cut or unreadable one exits `2` and names the files. `patches` in the `--files` JSON follows the same rule and must be a list. An empty or
malformed diff snapshot exits `2` (fail-closed) rather than certifying `automerge: true`. Stdout
is the verdict JSON including a ready-to-post `comment` that starts with `needs-chef:`.

Hold mechanics (`phase-loop.md` step 4, not here): create label `needs-chef` if missing, add it to
the PR, comment once (skip if a `needs-chef:` comment already exists), set `queue.json` `notes` to
`needs-chef: <categories>`, do not call `gh pr merge`.

## After the decision

A yes lifts this one hold, for one head SHA and one verdict of the script. Nothing else is waived, and a new head is classified again.

1. **Ask**: a merge is an owner gate in every mode (`decision-parking.md` § Switch), so the question goes through `askOrPark()` as owner-gated.
   In `ask` as in `park` mode it is recorded by `park` then `resolve`, here with `park --json-in <file>`, because the text holds paths and a branch
   name that a shell would expand. `question` is one line: the PR, the full head SHA, and the script's `comment` with its lines joined (the
   categories, or why the PR is not the campaign's own). `options` are `Approve` (merges this head with these risks) and `Hold` (nothing
   changes), `recommended` is `Hold`, `refs` are the PR's queue issues, and there is no `gate`. The issue keeps its `status` and its `needs-chef`
   note while it waits: this hold replaces the `blocked` and `awaiting-owner-on-return` of the park contract.
2. **What counts as the yes**: the rows of that question's `PD-` id in `owner-decisions.json`, which only `resolve` writes, and only when each of
   them is a bare approval. A `Hold`, a condition or a later refusal of that id leaves the hold in place, and `resolve` refuses a later yes to it.
   Ask again, under a new id, only for a new head, a new verdict or when the owner asks for it. A row without an `id` is the agent's own
   `decision`, never a permission; nor is a comment, a label or a commit, which anyone who can write on the PR can fake.
3. **On a yes**: remove the label **and** clear the `needs-chef` note, since either one alone keeps the hold. Take the PR out of the merge train's
   `prs[]`: that label is the only part of this hold the train reads. Comment who decided, the head and the categories, for people who read the PR.
4. **Merge**: run `phase-loop.md` § Merge protocol from step 0. The script exits `1` again; step 4 reads the rows again and goes on to its merge
   call only when the yes still counts and its question names this head and all that the script prints now, `own_pr: false` included. It pins
   that head. Otherwise it is a new hold.

Under `leave-open` a person merges on the forge, which is also the other valid end in every mode. Closing the PR or sending it back to
`phase: implement` takes an answer that says so; `Hold` does neither.

## Edge cases

| Scenario | Resolution |
|----------|------------|
| Green CI, low-risk campaign PR (`<lane>/issue-N` or `<lane>/issue-N-<slug>`, none of the categories above) | `phase-loop.md` step 4 squash-merges (`automerge: true`) |
| Green CI, but the diff touches a high-risk category above (or head is not `<lane>/issue-N[-slug]`) | Step 4 **does not merge**. Label `needs-chef`, comment the script's `comment` field, leave the PR open for Chef |
| `needs-chef` already on the PR from a prior turn | Do not post a second `needs-chef:` comment; re-evaluate next turn if the diff changed |
| `DELETE FROM` / `DROP TABLE` only in a test, fixture or markdown file, or in the classifier's own source (including its built copies) | Not `deletes-data` — `isTestPath()`, `isDocPath()` (any `.md`/`.mdx`) and the matcher's own path suffix are exempt; a `.sql`/`.dump` or migration path is always scanned, even under a test or docs directory |
| `merge_mode: leave-open`, high-risk, CI green | Same hold half (label + comment); still no `gh pr merge` |
| Empty or malformed diff snapshot (e.g. failed upstream command or `--name-only` output without tabs) | Script exits `2` (fail-closed) rather than certifying `automerge: true`; fix the snapshot and retry |
<!-- GENERATED by scripts/build.ts from src/references/merge-risk.md — do not hand-edit -->
