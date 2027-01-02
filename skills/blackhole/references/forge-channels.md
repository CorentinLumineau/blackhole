# Forge Channels

A Gitea or GitLab repo has its own rows: § Gitea and GitLab. GitHub work reaches the forge through one of three channels. `.blackhole/run-context.json`
records which one this run uses (`route.forge_channel`, `run-context.md`). The decision is in
`documentation/decisions/ADR-048-github-rest-forge-channel.md`.

| Channel | When | What it needs |
|---------|------|---------------|
| `gh` | `gh auth status` succeeds | The GitHub CLI, logged in |
| `rest` | `gh auth status` fails but a token works (cloud sessions, Project threads, CI) | The `gh` binary, and `GH_TOKEN`/`GITHUB_TOKEN` or a login that `gh api` can use; only `gh api` is used |
| `mcp` | No working `gh`, but GitHub MCP tools (`mcp__github__*`) are in the agent's tool list | The MCP tools; the agent makes each call itself. **No campaign runs on it** (below) |

**Scripts** (`scripts/**`) make every GitHub call as a REST call through `gh api`
(`scripts/lib/forge-adapter/github.ts`), so they work on both the `gh` and `rest` channels. On
`mcp` they cannot reach the forge. Exception: `forge-scope.ts list|create`
runs the CLI command you give it; off the `gh` channel read the flags with `list-args`/`create-args`. A second one: when an issue's
text was last edited is stated in GraphQL alone, so where that is blocked no acceptance is read (`trusted-authors.md`).

**A campaign needs `gh` or `rest`.** The forge sync, the claim and the issue read (`issue-text.ts`) are scripts, so on `mcp`
alone no worker could start and every issue would come back as not read. `run-context.ts` therefore exits 1 with the line
`missing: forge: GitHub MCP tools alone; …`. The owner logs `gh` in, or gives the session a `GH_TOKEN` or `GITHUB_TOKEN`. Never pass
a script an issue that an MCP tool returned: the author in it would be the agent's word and no longer the forge's
(`trusted-authors.md`). The `mcp` column below serves one step whose `gh` call fails while a campaign runs, and
a step done by hand outside one; run a script there with its no-forge option (`campaign-status.ts --no-gh`, `stack-check.ts --open-prs <json>`).

**Prose commands.** The playbooks write forge steps as `gh` porcelain commands (`gh pr view`,
`gh issue list`, …). Those commands use GraphQL. GraphQL is blocked in Claude Code cloud
sessions and fails on repositories that still carry a classic Project. On any channel other than
`gh`, run the matching row below instead. Same inputs, same outputs; only the transport changes.

**Name the repository on every call.** `gh` resolves the repository from the working directory,
not from the number, and a PR or issue number can exist in two repos of one multi-repo campaign.
Every `gh pr`, `gh issue` and `gh run` call (create, edit, comment, view, diff, checks, merge,
close, list, rerun) carries `--repo <owner/name>`; the bare forms in the playbooks and the table
below are shorthand, so add the flag when you run them. Every REST call spells
`repos/<owner>/<repo>/...` from the repo the brief names, never from the cwd. A body or comment
write is verified by reading the PR back from that repo. A `Closes #N` in a PR body must resolve
to an issue in the PR's own repo.

## Operation table

`{repo}` is `owner/name`. REST bodies go on stdin: `gh api -X POST <endpoint> --input - <<<'<json>'`.

| Operation | `gh` porcelain | `rest` (`gh api`) | `mcp` tool |
|-----------|----------------|-------------------|------------|
| Auth probe | `gh auth status` | `gh api rate_limit` | `get_me` |
| List issues | `gh issue list --state open --json …` | `GET repos/{repo}/issues?state=open&per_page=100&page=N` (drop rows with `pull_request`; match milestone by title) | `list_issues` |
| View issue | `gh issue view N --json …` | `GET repos/{repo}/issues/N` | `issue_read` (`get`) |
| Create issue | `gh issue create --title … --body … --label …` | `POST repos/{repo}/issues` `{title, body, labels, milestone}` | `issue_write` (`create`) |
| Edit issue body or title | `gh issue edit N --body-file -` | `PATCH repos/{repo}/issues/N` `{body}` | `issue_write` (`update`) |
| Close issue | `gh issue close N --reason …` | `PATCH repos/{repo}/issues/N` `{state: "closed", state_reason}` | `issue_write` (`update`, `state: closed`) |
| Comment on issue or PR | `gh issue comment N` / `gh pr comment N` | `POST repos/{repo}/issues/N/comments` `{body}` | `add_issue_comment` |
| Add labels | `gh issue edit N --add-label …` | `POST repos/{repo}/issues/N/labels` `{labels}` | `issue_write` (`update`, full label set) |
| Remove a label | `gh issue edit N --remove-label L` | `DELETE repos/{repo}/issues/N/labels/L` (404 means already absent) | `issue_write` (`update`, full label set) |
| List labels | `gh label list --json name --limit 1000` | `GET repos/{repo}/labels?per_page=100&page=N` until a short page | `get_label` per name |
| List PRs | `gh pr list --state open --json …` | `GET repos/{repo}/pulls?state=open&per_page=100` | `list_pull_requests` |
| View PR | `gh pr view N --json state,mergedAt,headRefOid,…` | `GET repos/{repo}/pulls/N` (`merged_at` set means MERGED; head sha is `head.sha`) | `pull_request_read` (`get`) |
| Create PR | `gh pr create --title … --body … --head … --base …` | `POST repos/{repo}/pulls` `{title, body, head, base}` | `create_pull_request` |
| Change PR base | `gh api -X PATCH repos/{repo}/pulls/N -f base=B` | `PATCH repos/{repo}/pulls/N` `{base}`, then `GET` and compare `base.ref`: the PATCH exit status is not evidence | `update_pull_request` (`base`) |
| Add a PR label | `gh api -X POST repos/{repo}/issues/N/labels -f 'labels[]=L'` | `POST repos/{repo}/issues/N/labels` `{labels}` | `issue_write` (`update`, full label set) |
| Replace a PR body | `gh api -X PATCH repos/{repo}/pulls/N -F body=@file` | `PATCH repos/{repo}/pulls/N` `{body}` | `update_pull_request` (`body`) |
| PR changed files | `gh pr diff N --name-only` | `GET repos/{repo}/pulls/N/files?per_page=100&page=N` until a short page (a rename lists `filename` and `previous_filename`; 3000 files is the cap) | `pull_request_read` (`get_files`) |
| PR head as a git ref | `git fetch origin +refs/pull/N/head:refs/blackhole/pr/N` | same: git, no API call. One fetch serves every open PR, so the open-PR snapshot (`queue-dag.md` Step 3b) reads files locally; a PR without that ref is fetched from its branch, never a fork's, and one with neither is listed from the forge | same: git |
| List stacks | `gh api repos/{repo}/stacks` | `GET repos/{repo}/stacks?per_page=100&page=N` until a short page (`open: true` stacks, `state: open` members; GitHub only, read when the recorded `stack_api` is `available`) | none, use rest |
| PR checks | `gh pr checks N` | `GET repos/{repo}/commits/{sha}/check-runs?per_page=100&page=N` and `GET repos/{repo}/commits/{sha}/status?per_page=100&page=N`, each until a short page (the default page is 30 rows), plus `GET repos/{repo}/actions/runs?head_sha={sha}&per_page=100` saved for `ci-verdict.ts --runs`. Merge the pages into one `check_runs` list and one `statuses` list, and carry the check-runs `total_count` as `check_runs_total_count`; `ci-verdict.ts` is pending when a list is shorter than its count, when a snapshot holding both lists has a bare `total_count` and no `check_runs_total_count` (a statuses count can equal a truncated check-runs page), or when the combined `state` is not `success` while every listed status passes | `pull_request_read` (`get_check_runs`, `get_status`), reading every page through the tool's page parameters (100 rows per page where it allows) and merging the pages the same way; `actions_list` for the runs |
| Merge PR | `gh pr merge N --squash` | `PUT repos/{repo}/pulls/N/merge` `{merge_method: "squash", sha: "<head sha>"}` for a PR outside any native stack; a native-stack **bottom** only: `PUT repos/{repo}/pulls/N/merge-async` `{sha, merge_method}`, then poll `GET .../pulls/N/merge-async/{uuid}` until `merged` or the budget exhausts (`scripts/merge-stacks.ts`, `merge_stacks`) | `merge_pull_request` (`squash`, `expectedHeadSha`) |
| List workflow runs | `gh run list --branch B` | `GET repos/{repo}/actions/runs?branch=B` or `?head_sha=S` | `actions_list` |
| Failed run log | `gh run view R --log-failed` | `GET repos/{repo}/actions/runs/R/jobs`, then `GET repos/{repo}/actions/jobs/J/logs` per failed job | `get_job_logs` (`run_id`, `failed_only`) |
| Re-run failed jobs | `gh run rerun R --failed` | `POST repos/{repo}/actions/runs/R/rerun-failed-jobs` | `actions_run_trigger` (`rerun_failed_jobs`) |
| View release | `gh release view T` | `GET repos/{repo}/releases/tags/T` | `get_release_by_tag` |
| Create release (forge capability only, never a campaign duty) | `gh release create T --notes …` | `POST repos/{repo}/releases` `{tag_name, name, body}` | none, use `rest` |

On Gitea the base change is `PATCH repos/{owner}/{repo}/pulls/N` with `{base}`, read back with `GET`
and compared on `base.ref`; the Gitea adapter (`scripts/lib/forge-adapter/gitea.ts`) does both
(`changeGiteaPrBase`, which `stack-repair.ts --forge gitea` calls), and its PR files come from
`GET repos/{owner}/{repo}/pulls/N/files`. Gitea does not re-run CI when a base changes and no
re-run endpoint is assumed: CI is re-triggered by a push only. So after a Gitea retarget,
`stack-repair.ts repair`/`restack` print one `ci-retrigger:` line: a recovery that pushed (a replay
or a restack merge) says its push re-triggered CI; one that did not (retarget only, or already up
to date) tells the operator to push the child branch. The repo's merge switches come from
`GET repos/{owner}/{repo}` (`allow_merge_commits`, `allow_rebase`, `allow_squash_merge`).

When `stack-repair.ts merge-method` names a `bodyFile` (`merge-risk.md`, squash body), send its text with the merge:
`--body-file` on `gh`, `commit_message` on REST and MCP.

Always pass the head sha when merging over REST or MCP. The merge is then refused if the PR moved
since the merge gate read it, the same guard `gh pr merge --match-head-commit` gives.

## Gitea and GitLab

No `gh` command reaches these repos. Scripts go through the adapter (`scripts/lib/forge-adapter/gitea.ts`,
`gitlab.ts`), except the ones that only know GitHub. For a step the playbooks write as a `gh` command, run the row
below. `{repo}` is `owner/name`; `{project}` is the GitLab path with each `/` written `%2F`. A Gitea body goes on
stdin: `gt api -X POST <endpoint> --input - <<<'<json>'`, and `GITEA_CLI_HOST=<host>` in front picks the instance. Every
`glab mr` and `glab issue` call also carries `--repo <group/project>`.

| Operation | Gitea (`gt api`) | GitLab (`glab`) |
|-----------|------------------|-----------------|
| Merge PR, pinned to the reviewed head | `POST repos/{repo}/pulls/N/merge` `{"do": "squash", "head_commit_id": "<green sha>", "delete_branch_after_merge": false}`. For another method, `do` is `merge` or `rebase` | `glab mr merge N --squash --sha <green sha> --auto-merge=false --yes`. For another method, leave `--squash` out (merge commit) or write `--rebase` |
| View PR | `GET repos/{repo}/pulls/N` (head sha is `head.sha`) | `glab api projects/{project}/merge_requests/N` (head sha is `sha`; `merge_status: can_be_merged` means no conflict) |
| List PRs | `GET repos/{repo}/pulls?state=open&page=N&limit=50` until a short page | `glab mr list --output json --per-page 100 --page N` until a short page |
| PR checks | `GET repos/{repo}/commits/{sha}/status?page=N&limit=50` | `glab api projects/{project}/merge_requests/N/pipelines`, then `glab api projects/{project}/pipelines/<id>/jobs?per_page=100` and the pipeline's own `status`, which alone tells a failed child pipeline |
| Create PR | `POST repos/{repo}/pulls` `{title, body, head, base}` | `glab api projects/{project}/merge_requests --method POST --input - --header 'Content-Type: application/json'` with `{title, description, source_branch, target_branch}` |
| Comment | `POST repos/{repo}/issues/N/comments` `{body}`, issues and PRs alike | `glab issue note N --message …` or `glab mr note N --message …` |
| Labels | `POST repos/{repo}/issues/N/labels` `{labels: [<id>]}`, `DELETE repos/{repo}/issues/N/labels/<id>` (ids from `GET repos/{repo}/labels`) | `glab issue update N` or `glab mr update N`, with `--label L` or `--unlabel L` |
| Close issue | `PATCH repos/{repo}/issues/N` `{"state": "closed"}` | `glab issue close N` |

- **Read the checks of that exact head first.** Run the "PR checks" row on `<green sha>` and merge only when every check has
  passed. The pin compares commits only, and nothing in the merge rows looks at a pipeline or a status.
- **Merge now, or not at all.** `glab mr merge` waits for a running pipeline and merges later unless `--auto-merge=false`
  is given, and Gitea's `merge_when_checks_succeed` also schedules a later merge. Neither fits a gate that has read green CI.
  Never send Gitea's `force_merge`.
- **No merge row asks to delete the head branch.** From 1.25 on, Gitea falls back to the repository's own default when
  `delete_branch_after_merge` is missing, so it is always sent. `glab` has no flag that refuses: the merge request's own
  "delete source branch" setting still applies. It reads as `force_remove_source_branch`; the project setting only pre-fills
  it on a new merge request.
- **GitLab numbers merge requests apart from issues.** `#N` is an issue and `!N` a merge request; one never stands for the other.
- The merge rows, field names included, come from Gitea's `MergePullRequestForm` source and the `glab mr merge` manual page.
  They were not run on a real instance: read the PR back after the first merge before you write `merged`.
<!-- GENERATED by scripts/build.ts from src/references/forge-channels.md — do not hand-edit -->
