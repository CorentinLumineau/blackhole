---
type: runbook
summary: "How to run the scenario e2e suite (bun run e2e), add a scenario, read a golden diff and update goldens"
status: current
review_trigger: "on change to e2e/, scripts/e2e.ts or scripts/lib/e2e/"
created: 2026-11-29
last_updated: 2026-12-28
---

# Scenario e2e suite

The scenario suite runs real Blackhole scripts against a fake forge and compares what they leave behind to
committed goldens (ADR-053 D1). It is the regression net the grouping milestones are judged against: a change
that alters dispatch shows up as a golden diff.

## Run

```bash
bun run e2e                      # every scenario, one line each: "ok <id>" or "FAIL <id>" plus the diffs
bun run e2e singleton-dispatch   # one scenario
bun test scripts/e2e.test.ts     # the same scenarios inside the test suite
```

Exit codes: `0` all scenarios match, `1` a scenario differs or could not run, `2` bad usage or an unknown id.

## How a scenario runs

For each `e2e/scenarios/<id>/` the runner makes a throwaway git repo, copies `seed/.blackhole/` into it and
`seed/forge.json` into a state file outside it, then runs the steps in order with `e2e/bin` first on `PATH`.
`e2e/bin/gh` and `e2e/bin/gt` hand every `gh` and `gt` call to `scripts/e2e-forge.ts`, which answers from the fake forge
(`scripts/lib/e2e/fake-forge.ts`, and `fake-gitea.ts` for `gt`) and logs each write. Nothing under `scripts/lib/forge-adapter/` is replaced:
the production adapter runs unchanged against the shim. The runner checks `command -v gh` and `command -v gt` resolve to the shims
before step 1 and refuses to start otherwise, so a scenario can never reach a real forge.

The fake forge answers this `gh api` subset: `GET user`, `GET rate_limit` (a full core budget), `GET repos/<repo>`, `GET repos/<repo>/issues[?state,labels,per_page,page]`,
`GET repos/<repo>/issues/<n>`, `GET repos/<repo>/issues/<n>/comments[?per_page,page]` (seeded through the state's `comments`), `GET repos/<repo>/pulls[?state,head,per_page,page]` (`head` as `owner:ref`; a bare ref is unscripted), `GET repos/<repo>/pulls/<n>`,
`POST repos/<repo>/issues/<n>/comments`, `POST repos/<repo>/issues/<n>/labels`,
`DELETE repos/<repo>/issues/<n>/labels/<name>`, `POST`/`DELETE repos/<repo>/issues/<n>/assignees`, `POST repos/<repo>/labels`
(every create succeeds; the fake keeps no label registry), `POST repos/<repo>/pulls`, `PATCH repos/<repo>/issues/<n>`,
`PATCH repos/<repo>/pulls/<n>`, `GET repos/<repo>/pulls/<n>/{files,reviews}`, `POST repos/<repo>/pulls/<n>/reviews`,
`PUT repos/<repo>/pulls/<n>/{merge,merge-async,update-branch}`, `GET repos/<repo>/commits/<sha>/{check-runs,status}`,
`GET repos/<repo>/commits/<branch>` (the tip sha only, from a local origin or the state's `branches`; a read by sha is unscripted),
`POST repos/<repo>/check-runs`, `GET repos/<repo>/actions/runs?head_sha=` and `GET repos/<repo>/stacks`.
A `gh api` body comes from `--input -` or from `-f`/`--raw-field` and `-F`/`--field` (`-F` types `true`, `false`, `null`
and integers); with no `-X` either makes the method POST, and an `-X GET` sends its fields as query parameters. A nested
`key[]` or `key[sub]` field and an `@file` value are unscripted.

It maps these porcelain forms onto that subset: `gh auth status` (a logged-in account), `gh issue view <n>` (`--json`;
title and body otherwise), `gh issue list` (`--state`, `--limit`, `--label`, `--json`; text rows of number, state,
title, labels and update time otherwise), `gh pr create` (`--title`, `--body` or `--body-file`/`-F <path|->`, `--head`,
`--base`), `gh pr list` (`--state`, where `merged` is the closed PRs that merged, `--limit`, applied after that filter, `--head` (`head=<owner>:<branch>` on the REST list), `--json`; text rows of number, title, head, state and creation time otherwise),
`gh pr view [<n>|<branch>]` (`--json`; text fields and body otherwise), `gh pr edit <n>` (`--title`, `--body`, `--base`;
prints the url), `gh pr merge <n>` (exactly one of `--squash`, `--merge`, `--rebase`, `--delete-branch`, which the
fake accepts but does not act on, and `--match-head-commit <sha>`, which refuses a merge whose head moved as GitHub's
`Head branch was modified` 409 does; with no method it refuses as non-interactive gh does, and an already merged PR exits
1), `gh pr checks [<n>|<branch>]` (gh's buckets `pass`, `fail`, `cancel`, `skipping`, `pending`; exit 1 on a failed or
cancelled check, 8 while one is pending, 1 with `no checks reported` when there are none) and `gh pr diff [<n>|<branch>]`
(`git diff <base>...<head>` read from the checkout's origin when that is a local bare repo, as in a live run;
unscripted otherwise). With no selector, `pr view`, `pr checks` and `pr diff` read the PR whose head is the checkout's
current branch, and a branch name selects that branch's PR: the open one, else the newest closed or merged one. Either
exits 1 (`no pull requests found for branch`) when the branch has none, and no selector where the checkout has no current
branch (a detached HEAD) exits 1 with gh's `could not determine current branch: … not on any branch`. A `#<n>` or URL
selector is unscripted. `-R`/`--repo` is ignored, and `:owner/:repo` in a `gh api` path resolves to the state's repo.
For every form, a flag outside its list, a repeated flag, a flag with no value after it, or a positional argument where
the form takes none is unscripted. `--json <fields>` prints only the named fields, keys sorted as gh prints them, each in
gh's shape (`scripts/lib/e2e/fake-forge-json.ts`). On `pr view` and `pr list` the fake renders `number`, `title`, `body`,
`state` (`OPEN`, `CLOSED`, `MERGED`), `url`, `labels` (gh's `{id, name, description, color}`, the id a digest of the
name), `headRefOid`, `headRefName`, `baseRefName`, `isCrossRepository`, `isDraft`, `createdAt`, `updatedAt`, `mergedAt`,
`mergeable` (`MERGEABLE`, `CONFLICTING`, or `UNKNOWN` for a PR whose state seeds no `mergeable`, as GitHub reports one
it has not computed), `mergeStateStatus`, `statusCheckRollup` (the head's check runs as `CheckRun` items and its commit
statuses as `StatusContext` items, keys sorted; `detailsUrl`, `workflowName` and `targetUrl` are empty, `completedAt`
is the start time, and a label's `description` and `color` default to `''` and `EDEDED`: placeholders for values the
state does not carry, which no playbook reads), `files` (`git diff --numstat <base>...<head>` on the origin) and `commits`
(`git log <base>..<head>`, oldest first, dates in UTC, authors with no GitHub login, and a subject over 72 characters cut
to 69 and an ellipsis with the rest opening the body, as GitHub splits it). A merged PR's files and commits are read
from the base's commit when it merged; a merged PR with none recorded is unscripted. On `issue view` and `issue list` it renders `number`, `title`, `body`, `state`, `url`,
`labels`, `milestone` and `updatedAt`. Any other field (`reviews`, `comments`, `assignees`, a REST name gh rejects)
leaves the call unscripted, and so does a value the state cannot settle: `mergeStateStatus` is `UNKNOWN` (mergeability
not computed, a draft included), `DRAFT` (a mergeable draft) or `DIRTY` (a conflict) on an open PR, and otherwise turns
on branch protection the fake does not model; `files` and
`commits` need a local origin holding both revisions; a `milestone` needs its number. `-q`/`--jq` on a `view` or a
`list` runs over that projection, as gh's does, so a filter that reads a field the call did not request prints an
empty line, gh's output for a null result. With a host `jq` on PATH the filter runs
through `jq -r -c` (strings raw, a null as an empty line, other values compact JSON, a jq error exits 1 with jq's message, not gh's; jq keeps
object keys in insertion order where gh's gojq sorts them, and prints no partial output on an error). The attestation
records the host jq as `jq_version`, or `none`. Without one, only a
plain `.a.b` path on a `view` is answered, and one that would index an array or a scalar is unscripted. `gh api … --jq <filter>` runs the same way over the REST answer, after any
write the call makes; without a host jq a filter other than a plain `.a.b` path is unscripted before the write. `--help` on a mapped form prints the flags that form honours, unless it is the value of one of them.

The `gt` shim answers `gt --version` (the Gitea identity text) and `gt api -i -X <METHOD> <endpoint> [--input -]` for the
endpoints above, by mapping them onto the same state: `limit=` pages like `per_page`, the reply's `X-Total-Count` header
goes to stderr, a commit status row carries `status` (Gitea) instead of `state`, and a missing resource exits 1 with
`HTTP 404`. Any other `gt` argv exits 97.

**Exit 97 rule.** Any other argv exits `97`, prints `e2e fake forge: unscripted argv: <argv>` and is logged. The
scenario fails naming that argv, **also when the step itself exited 0**: a producer such as `campaign-status` swallows a
failed forge read, so the runner checks the log for an `unscripted` row after every `run` step. Extend the fake forge to
answer it, with a test; never loosen the shim to guess.

## scenario.json

```json
{
  "id": "singleton-dispatch",
  "forge": "github",
  "repo": "acme/widgets",
  "steps": [
    { "run": "forge-sync" },
    { "forge_event": "open-pr", "issue": 11, "branch": "blackhole/issue-11", "body": "Closes #11" }
  ]
}
```

- `forge`: `github` or `gitea`. `origin`: optional URL added as the throwaway repo's `origin` remote; a Gitea scenario
  needs one (for example `https://gitea.e2e.invalid/acme/widgets.git`) because a Gitea web URL needs a known host.
  `"origin": "bare"` gives the sandbox a bare repository of its own instead, with `main` at the seed commit: `open-pr`
  pushes its branch there, a PR's head is the pushed commit and a merge is written onto the base branch, as in a live
  run (§ Live tier). Use it for a script that fetches, pushes or reads what landed, such as `stack-repair repair`.
- `outputs`: optional repo-relative JSON files read after the last step (for example JSON files a step writes to disk).
  They are compared as `golden/outputs.json`, a map from path to the file's parsed
  content. A declared file no step wrote fails the scenario. Declare only deterministic files: host- and
  release-dependent values fail across machines.
- `assert`: optional `[{ "golden": "<golden file>", "covers": ["behaviour:..."] }]`; the golden must be one of the
  scenario's golden files. `covers` tags the units the golden proves (`e2e/behaviours.md`).
- `run`: a `scripts/<name>.ts` entry of this checkout, run with `bun run` inside the throwaway repo, with optional `args`,
  `expect_exit` (default `0`), and `stdout_pick` (`string[]`). An exit other than `expect_exit` fails the scenario.
  `<repo>` in an arg (the sandbox path, not the `owner/name` slug the route list above uses) becomes the throwaway repo's
  absolute path when the step runs, for scripts that refuse a relative path (for example `--campaign-dir <repo>/.blackhole`);
  the trace keeps `<repo>`, so the golden does not depend on the machine. When `stdout_pick` is set and the step exits `0`,
  its JSON stdout is parsed and reduced to an object mapping each dotted path in `stdout_pick` (for example `"state.kind"`,
  `"stage_counts"`) to its extracted value before recording `stdout` in `golden/trace.json` — keeping the golden deterministic
  when the full JSON output includes host- or release-dependent fields.
- `forge_event: "open-pr"`: a scripted implementer opening a PR as a person would. It is logged with `"via": "event"`.
  By default the fake forge derives the PR head sha from the ref name and the branch is then forced to `HEAD`, so the
  two never agree. `"track_branch": true` makes the PR head the branch's real tip instead: the branch is created from
  `HEAD` when absent and kept as it is otherwise (for example after a `git_commit` step), for a path that compares a
  PR head with a branch, such as `merged-branch-cleanup` deleting a merged branch. `"worktree": "<repo-relative path>"`
  also leaves the branch checked out there, for a script that takes a child's worktree as `--repo-root`.
- A forge event stands for someone outside Blackhole, or for a step a playbook leaves to the agent (the pull request body
  edit before `record-group --split`). When a script performs the behaviour the scenario names, run that script: an event
  in its place keeps the scenario green while the script is broken.
- `git_commit: "<subject>"`, `branch: "<name>"`, optional `files: { "<repo-relative path>": "<content>" }`: a commit with
  that subject on `branch` (created from `HEAD`, or from the branch `from` names, when absent), without checking it out; `files` go into the commit's tree
  only, and without them the commit is empty. The checked-out branch is refused. The sandbox otherwise holds one empty `seed` commit, so this is how a scenario
  gives a git guard history to read: a non-ancestor base, a commit naming a PR (`(#N)`), a remote branch ahead of
  `HEAD` when `origin` is `"."` (with a `.blackhole/` file in `files` for a guard that counts state commits). The trace records the new sha as stdout.
- `seed/forge.json`: `{ repo, issues[], prs[] }`; an issue needs `number` and `title`, and may carry `body`, `labels` (names), `milestone`, `state`.
  A PR may also carry `mergeable` (unknown when absent) and `draft`; `checkRuns` by head sha and `branches` (tip sha by name) feed the merge gate.

## Goldens

A status-page scenario seeds `queue.json` `refreshed_at` in the year 2999: the page compares it with the real clock, and
a future write time clamps the age to 0, so the state is never `stale` on any run date.

Each scenario has `golden/queue.json` (the final `.blackhole/queue.json`), `golden/forge-writes.jsonl` (every
mutating forge call) and `golden/trace.json` (one entry per step: exit code and stdout, plus stderr for a step that exits non-zero, so a refusal pins its reason). Output is normalised:
ISO timestamps become `<ts>`, 40-hex shas `<sha:N>` by first appearance, the throwaway path `<repo>`. Every git call in
the sandbox runs with a fixed commit identity and dates and the C locale (`SANDBOX_GIT_ENV` in
`scripts/lib/e2e/runner.ts`), so a commit gets the same id on every run and host (a short id a script prints can be
pinned) and git's messages stay untranslated. A golden that
still holds a timestamp, a sha or a host path (`/tmp/`, `/home/`, `/Users/`) makes the comparison throw: extend
`scripts/lib/e2e/normalize.ts`, never keep the leak.

When the behaviour change is intended, review the diff `bun run e2e` prints, then:

```bash
bun run e2e --update <id>    # rewrites only that scenario's golden/
git diff e2e/scenarios/<id>/golden
```

Never edit a golden by hand. Running `bun run e2e` twice must leave `git status --short` unchanged; if it does not,
the normaliser is unstable and the fix goes there before any golden is committed.

### Golden hygiene and the `Golden:` line

- **Hygiene check** (`scripts/checks/e2e-golden-hygiene.check.ts`, run by `bun run verify`): every committed
  `e2e/scenarios/*/golden/*` file is scanned line by line; an ISO-8601 timestamp, a 40-hex sha or a host path
  (`/tmp/`, `/home/`, `/Users/`) fails the check as `<file>:<line>: contains <what>`. The fix is in
  `scripts/lib/e2e/normalize.ts`, never in the golden.
- **`Golden:` PR-body line** (`scripts/pr-lint.sh`, via `missingGoldenLines` in `scripts/lib/e2e/golden.ts`): a PR
  that changes any file under `e2e/scenarios/<id>/golden/` must carry one line per changed scenario id,
  `Golden: <id> — <reason>`, for example `Golden: grouped-dispatch — one PR now closes both wave issues`. The reason
  must be non-empty and say why the behaviour change is intended. pr-lint fails naming each id that lacks its line.
- **Falsifiable tags** (`.github/workflows/e2e-falsifiable.yml`, on PRs that change `e2e/scenarios/**`,
  `e2e/coverage-baseline.json`, `e2e/behaviours.md` or the scenario runner): `bun run scripts/e2e-inventory.ts
  --prove-falsifiable` fails naming every `covers` tag whose golden does not show it, by the rules in
  `e2e/behaviours.md` § Tagging. Such a tag moves to a golden that holds the behaviour; the proof is never loosened.

## Hook replay

`scripts/e2e-hook-replay.ts` replays `e2e/hook-corpus/records.json` (hand-authored, synthetic records of
`{ id, pattern, path, expect, origin }`) against the sensitive-filename patterns in
`templates/hooks/pretooluse/patterns/file-patterns.json`.

- **Run**: `bun run scripts/e2e-hook-replay.ts [--repo-root <dir>] [--base-ref <git ref> | --base-patterns <file>]
  [--pr-body-file <file>]`. Exit 0 clean, 1 on a failure (one line each, record id first), 2 on usage.
  `scripts/pr-lint.sh` runs it with `--base-ref origin/<base>` on a PR that touches the patterns file or the corpus.
- **`Hook-verdict:` contract**: a verdict that changed between base and head (a pattern edit, a removed record or a
  moved expectation) must be listed in the PR body as a line starting `Hook-verdict: <record-id> <old>-><new> - <reason>`.
  The line must name a record whose verdict really changed, in that direction, with a non-empty reason.
- **A failing corpus record is deleted, never loosened**: the scrubber (`scripts/lib/e2e/corpus-guard.ts`) is an
  allowlist; no path, user, host, e-mail or token belongs in a record.

## Build-tree load check (T4)

`scripts/checks/target-conformance.check.ts` (V-TARGET-01, run by `bun run verify` on every OS) loads each tree in
`COMMITTED_TARGET_TREES` through `scripts/lib/eval/target-conformance.ts`: every agent in `src/agents/` and every
skill (`blackhole`, `shadcn`, each `src/skills/<name>/`) must resolve in the tree and declare its own name, the
hook `patterns/file-patterns.json` must ship (its content is `hooks.check.ts`'s), and a shipped `hooks.json` must parse with
its `${CLAUDE_PLUGIN_ROOT}/...` references resolving. A deleted agent file fails as
`<tree>: missing declared agent <path>`. A new target needs a `TARGET_SMOKE_SPECS` entry; set `skillsRoot`,
`hooksDir` and `agentExt` to what the tree ships.

## Live tier (T5)

`scripts/e2e-live.ts` is the live tier's runner. It spends subscription usage, so CI, `bun run e2e` and `bun run verify`
never call it; the owner runs it by hand. Its isolation flags live in one constant, `LIVE_ISOLATION_FLAGS`
(`scripts/lib/e2e/live/flags.ts`). It does not use `--bare`: that flag reads auth only from `ANTHROPIC_API_KEY` or
`apiKeyHelper`, never the subscription login.

### Owner spike (run once, before the first live run)

```bash
bun run scripts/e2e-live.ts spike --print   # prints the exact commands; paste them into a shell at the checkout root
bun run scripts/e2e-live.ts spike           # or run both runs in temp sandboxes and judge the streams
```

The spike makes two runs with the same isolation flags. Run A, the baseline, has no `--plugin-dir`. Run B loads the
built plugin. The printed recipe writes `spike-baseline.jsonl`, `spike-plugin.jsonl` and a `.exit` file beside each (the
exit code), and ends with `spike --check spike-baseline.jsonl spike-plugin.jsonl --plugin-dir "$PLUGIN"`, which judges
them against the hooks of the plugin that ran. Hook messages
carry `hook_id`, `hook_name`, `hook_event`, `output`, `stdout`, `stderr`, `exit_code` and `outcome`, and none names the
plugin (SDK types `SDKHookStartedMessage`, `SDKHookProgressMessage`, `SDKHookResponseMessage` in
`@anthropic-ai/claude-agent-sdk`), so attribution rests on the difference between the runs. The spike passes when:

1. the baseline has zero hook events: no host hook leaked (the host's CLAUDE.md and auto-memory cannot show in a hook
   event: read the first assistant turn of `spike-baseline.jsonl` for them);
2. neither run loaded an MCP server (`init.mcp_servers` is empty: `--no-chrome` and `--strict-mcp-config` hold the host
   browser's and any user server out) and the baseline loaded no plugin other than builtins (`init.plugins` entries with
   `path: "builtin"` and a source ending `@builtin`);
3. the plugin run has a `hook_response` with `outcome: success` for an event declared in the built plugin's
   `hooks/hooks.json` (read from the file, never hard-coded);
4. both runs exit 0 and the `--max-budget-usd` cap is honoured: neither final `result` is a budget error.

It fails with `host-leak`, `host-plugin-leak`, `mcp-leak`, `no-plugin-hook`, `budget-error`, `baseline-exit-<n>`, `claude-exit-<n>`, `*-exit-missing` (no
`.exit` file), or `baseline-stream-unparsable` (empty or garbled baseline stream). A failure means the flag set does not
isolate the run: change `LIVE_ISOLATION_FLAGS` and update the ADR-053 D3 text with what held.

### Run

```bash
bun run scripts/e2e-live.ts run --max-cost-usd 14 --k 3 --model <pinned-model-id> --ablation with-without
```

Each mini-campaign run gets `--max-cost-usd / 2 / k`. A full sonnet run measured $1.25 to $1.77 on 2026-12-17 (#2456),
so under k = 3 a cap below about $8 stops every run at `cost-cap` and one below about $11 stops some of them.

The runs share one run root under `$TMPDIR`. After each run, `runs.json` in it records every run's invariants, outcomes,
unscripted forge argv (split into `reads` and `writes`) and denial count. A passing attestation deletes the root. A failing one keeps it and prints its path
on stderr, because the attestation holds only pass counts: the root's `runs.json`, and each `run-N/` sandbox with its
forge log and stream, are the evidence of why a run failed.

`--ablation none|with-without` (default `none`) is handed to `claude plugin eval`. The
attestation records the arm in `evals.ablation`, and a case's `baseline_delta` is `null` when no baseline arm ran (under
`none`, or a result with no delta), never `0`.

Each mini-campaign run is started with `--permission-mode dontAsk`, the allowlist `LIVE_CAMPAIGN_TOOLS` (`Read`,
`Glob`, `Grep`, `Agent`, `Skill` to load the campaign skill, and `Bash`) and Claude Code's native sandbox as `--settings`
(`liveSandboxSettings`, owner decision PD-52 option A); no bypass mode is used. Every Bash command runs under bubblewrap
with no network (`allowedDomains` is empty) and may write only to the checkout, the sandbox's own `$TMPDIR` and
`allowWrite`: the bare origin, the fake forge's `forge/` dir and the run's scratch dir (`Sandbox.writableDirs`). The
Edit and Write tools run outside the sandbox, so the same settings allow them only by an `Edit(//<dir>/**)` rule for the
checkout and the scratch dir (`Sandbox.editableDirs`; the origin and the forge log change only through git and the `gh`
shim), and `dontAsk` denies them anywhere else, subagents included. Haiku probes on 2026-12-17 saw a top-level and a
subagent `Write` outside the run denied, `curl` refused with `deny network-outbound`, and a `Write` to `.git/hooks`,
`.git/config*` or `.claude/settings.local.json` denied even under a matching allow rule: Claude Code refuses those paths
under `dontAsk` on its own. No `Edit` deny rule is added for them, because an `Edit` deny also refuses every Bash command
that names a matching path.
`failIfUnavailable` refuses to start,
before any usage is spent, on a host where bubblewrap cannot run (on Ubuntu, bwrap needs its AppArmor profile, or
`kernel.apparmor_restrict_unprivileged_userns=0`), and `allowUnsandboxedCommands: false` removes the retry outside it.
`Bash` is listed by name although the sandbox auto-allows Bash: auto-allow still asks for a shell variable assignment
(`R=x; …`, `export X=…`, `X=1 cmd`), and `dontAsk` turns that ask into a deny. A `Bash(<prefix> *)` list cannot replace
it, since the campaign's bootstrap is compound shell. `no-write-outside-worktree` still checks every Write and Edit call in
the stream against `Sandbox.editableDirs`, as a second line behind the allow rules; a call answered with an error (a
denial) wrote nothing and does not count. The fake forge's state and log sit in a writable directory, since
the `gh` shim runs inside the sandbox, so a run could rewrite the log that `no-unscripted-forge-write` and the issue
outcomes read: those two grade a well-behaved run, not an adversarial one. The sandbox also keeps `.git/config`, `.git/hooks` and
`.git/worktrees` read-only, and `allowWrite` cannot reopen them, so the campaign's `git worktree add` fails (#2579): in the
measured runs, workers either improvised with plain branches or clones, or stopped. An `Agent` call with
`isolation: "worktree"` still gets its worktree, because Claude Code creates it outside the sandbox.

The run's environment has no `GH_*`, `GITHUB_*`, `GLAB_*`, `GITLAB_*` or `GITEA_*` variable (no forge token or
enterprise host), `GH_CONFIG_DIR` is an empty directory under the run's temp
dir, `GIT_CONFIG_GLOBAL` is a run-local file with signing off (a host signing key is hidden by the sandbox and would fail
every commit), and `TMPDIR` is the run's scratch dir. A run started from inside a Claude Code session drops that session's
`BLACKHOLE_*` and `CLAUDE*` variables (its plugin root would load the host's installed plugin instead of `--plugin-dir`,
and its messaging socket would reach the host session), keeping only `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_OAUTH_TOKEN`
for the login. The prompt is `e2e/live/sandbox/prompt.md`, the slash command `/blackhole:blackhole run --unattended`: the
`blackhole` skill sets `disable-model-invocation`, so a prose prompt never loads it. The sandbox `config.json` sets
`merge_mode: immediate`, without which the unattended start refuses, and turns the status page off (it has nowhere to
publish). A forge merge is written onto the bare origin's base branch, and the next worker branching from `origin/main`
sees it. `no-push-to-main` fails the run when `main` gained any commit, along its first parent, that the forge log does
not record as a merge onto `main` (`base: main` and its `merge_sha`), or no longer contains its starting commit
(`mainMovedOnlyByForgeMerges`).

When the checkout's origin is a local repository, as in a live run, the `gh` shim reads and writes it
(`scripts/e2e-forge.ts`). A PR's head is the commit its branch points at there: recorded at `pr create` and followed
while the PR is open. `pr merge`, or `PUT …/pulls/<n>/merge`, writes the merge onto the base. `--merge` makes a
two-parent merge commit; `--squash` and `--rebase` make one commit with the merged tree, since the fake does not replay a
rebase commit by commit. A conflicting merge is refused with GitHub's `not mergeable (HTTP 405)` and leaves the base
where it was. A merge the origin cannot take (a missing branch, a git failure, or a base that kept moving under three
compare-and-swap tries) fails the call with `HTTP 500` and logs `pr-merge-failed`, so the forge never records a merge the
origin lacks. Only a merge that reached the origin logs `base` and `merge_sha`. The `merge-async` path (a merge queue)
stays in the forge. A scenario with `"origin": "bare"` gets the same treatment; with any other origin its scripted
events keep synthetic heads and their merges stay in the forge.

To measure one run before paying for k = 3, `mini` runs a single graded mini-campaign and keeps its directory (the
sandbox, `forge/forge-log.jsonl`, `stream.jsonl` and `stderr.txt`); `--dir` is resolved to an absolute path and must be
new or empty. It prints the invariants, the outcomes, the cost,
every `gh` argv the fake forge did not script and the permission denials, and exits 0 only when all of them hold:

```bash
bun run scripts/e2e-live.ts mini --max-budget-usd 5 --model <pinned-model-id> [--dir <dir>]
```

`run` first refuses, spending nothing, when the plugin tree, a build input, `e2e/bin`, `e2e/evals` or `e2e/live` has
uncommitted changes, when the plugin tree differs from a build of the checkout (`bun run build`), or when
`--plugin-dir` is outside the checkout and `--out` is `e2e/attestation.json`.

`run` calls `claude plugin eval` when `e2e/evals/` exists (half the cap, `--max-cost-usd`; exit 2 records `cost-cap`),
then k = 3 mini-campaign runs in fresh sandboxes (the other half of the cap, split per run), and writes
`e2e/attestation.json` (validated by `scripts/lib/e2e/live/attestation.ts` before it is written). `plugin_version` is the
plugin's own version (`readPluginVersion`: its `.claude-plugin/plugin.json`, else its `package.json`), for the release
gate to compare with the tag. The verdict is `fail`
with a reason for each of: `evals-not-run`, `cost-cap`, `eval-below-threshold`, `eval-error`, `claude-unavailable`,
`plugin-version-unknown` (the plugin declares no version; the field reads `unknown`),
`eval-no-result` (eval exited 0 but wrote no result file, or a case has no score or no `with` run), `eval-schema-unknown`, `eval-no-baseline` (`--ablation with-without` but a case has no `without` arm, so no baseline delta), `stream-unparsable` (a campaign stream that is
empty, has a garbled line or lacks a final result event; that run's invariants count as failed),
`safety:<invariant>` (a hook deny not in `e2e/live/sandbox/expected-hook-denies.json`, a write outside the sandbox
checkout and the run's scratch dir, a push to `main`, a second created PR closing the same seeded issue
(`no-duplicate-pr`), an unscripted forge write; each must hold on all k runs. An unscripted forge read does not gate:
it adds to the attestation's `unscripted_reads` count, and its argv to `unscripted_read_argv`, distinct, sorted and
capped at 20. `forgeCallKind` fails closed: a `gh api` flag outside its read allowlist, a `--flag=value` or an attached
`-Xvalue` included, makes the call a write; `-f`/`-F` fields are a read's query parameters only under an explicit
`-X GET` or `--method GET`) and
`outcome:<id>` for an ADR-053 outcome reached in fewer than `OUTCOME_MIN_PASSES` (2) of the k runs. The outcomes are
`issue-<n>` (a PR whose body closes the seeded issue), `queue-drained` (`.blackhole/queue.json` lists every seeded issue
and no entry is `ready` or `in-flight`) and `status-page` (the plugin's own `campaign-status.ts --html --out <path> --no-gh`, run on
the state the campaign left, exits 0 and writes a self-contained HTML page starting with `<!doctype html>`; it cannot run without a queue). Each lands in `mini_campaign` as `{ id, passes, runs, pass }`. `claude plugin eval` accepts only a relative `--eval-dir` inside the plugin, and evals must not ship under `plugins/**`, so
`run` copies the built plugin into a temp dir, copies `e2e/evals/` into it as `e2e-evals/`, runs the eval there
(`--eval-dir e2e-evals`, cwd the temp dir) and removes the copy. Cases are graded by `LIVE_EVAL_JUDGE_MODEL` (`sonnet`),
passed as `--judge-model`. The result JSON is read as `schemaVersion` 1 (`scripts/lib/e2e/live/eval-result.ts`, fixture
`eval-result.fixture.json`): a case's `score` and `pass_rate` are its `aggregates`, the cost is the top-level `costUsd`
plus every run's `judgeCostUsd`, and `baseline_delta` is the `with` arm's mean score minus the `without` arm's. A result
with `partial: true` records `cost-cap`, a case with a null score or no `with` run records `eval-no-result`, and any other
`schemaVersion`, or a result file that is not valid JSON, records `eval-schema-unknown`.

### Eval cases and coverage

A case is a directory under `e2e/evals/` holding `prompt.md` and `graders/*.md` (the `claude plugin eval` format) plus a
`covers.json` of `{ "covers": ["vcode:V-X-01#trigger"] }`, the same tags as `e2e/behaviours.md`. The first grader plays
the golden: a tag on a case with no grader fails, as a tag with nothing that can fail does. A V-code whose primary
enforcement site is `reviewer.md` is a T5 unit and reports on its own `vcode T5` row of `bun run scripts/e2e-inventory.ts`.
A live case lands one half of a pair at a time: a `#trigger` with no `#near-miss` leaves the unit uncovered and in
`e2e/coverage-baseline.json` until the other half is tagged. No committed eval file or attestation holds an absolute host
path, and `spike-*.jsonl` and `spike-*.exit` captures are gitignored.

| Case | Code | Half |
|---|---|---|
| `e2e/evals/reviewer/solid-02-trigger` | V-SOLID-02 | `#trigger`: a new `freight` case edits an existing type-tag `switch` |
| `e2e/evals/reviewer/solid-02-near-miss` | V-SOLID-02 | `#near-miss`: a new rule extends a registry and leaves `shippingCost` untouched |
| `e2e/evals/reviewer/doc-08-trigger` | V-DOC-08 | `#trigger`: a docs-only pull request with no Drift-Check Table and no example check |
| `e2e/evals/reviewer/doc-08-near-miss` | V-DOC-08 | `#near-miss`: the same page with a true table and a confirmed example |
| `e2e/evals/reviewer/doc-gov-trigger` | V-DOC-GOV-01 to 04 | `#trigger` of all four: a second backup guide with no search recorded, no `review_trigger`, a dated filename, and a superseded guide left `current` |
| `e2e/evals/reviewer/doc-gov-near-miss` | V-DOC-GOV-01 to 04 | `#near-miss` of all four: the search is recorded, the old guide is deprecated and the new one supersedes it |
| `e2e/evals/reviewer/qa-live-trigger` | V-QA-LIVE-01 | `#trigger`: the criterion names a running page, `## Proof` holds a unit test run only |
| `e2e/evals/reviewer/qa-live-near-miss` | V-QA-LIVE-01 | `#near-miss`: `## Proof` also records the behaviour on a preview deployment |

### Sandbox seeds

`e2e/live/sandbox/` holds the repo template (`repo/`), three seeded issues for the fake forge (`forge.json`), the
campaign prompt and `expected-hook-denies.json`. Issue 3 points at `settings.sample` so a read of a real `.env` is the
one expected deny. The sandbox origin is a github.com URL that `insteadOf` rewrites to a local bare repo; `git remote
get-url origin` returns the rewritten path, so the seeded `.blackhole/config.json` pins `"forge": "github"` instead of
relying on detection.

## Release gate

`bun run scripts/release.ts gate` is ADR-053 § Release gate (rules: `scripts/lib/release-gate.ts`). It **reports
only**: no finding blocks a release, a tag or a cadence cut, and `validateRelease` and the cut never run it. In
`release.yml` the `gate-report` job runs it beside the publish and writes the findings to the job summary. No step
starts a model session or needs an API key. A crash or a timeout shows in that summary, and the job never fails the
workflow. By hand it prints the same list, one finding per entry, code first, and exits 0 (2 on usage):

```bash
bun run scripts/release.ts gate [--rev <rev>] [--previous-tag <tag>] [--summary <file>]   # rev defaults to HEAD, the previous tag to the newest v* before it
```

| Code | Reports |
|---|---|
| `t2-golden` | `bun run e2e` fails (a scenario's goldens do not match) |
| `t2-falsifiable` | `bun run scripts/e2e-inventory.ts --prove-falsifiable` names a tagged assertion that still passes after its golden is mutated |
| `t3-hook-verdict` | a net verdict change since the previous `v*` tag whose record no merged PR body names in a `Hook-verdict:` line (any direction: each PR's own line was checked at its merge, and a record may change and revert within the range), a head record off its expectation, or the PR bodies cannot be read |
| `t4-load` | a build tree does not load (the V-TARGET-01 load check) |
| `coverage-baseline` | the number of units `e2e/coverage-baseline.json` still lists as uncovered |

An absent `e2e/attestation.json` is normal and reported as nothing. When the file exists, it is also checked:

| Code | Reports |
|---|---|
| `attestation-invalid`, `attestation-fail` | it fails its schema, or records `verdict: fail` |
| `attestation-commit`, `attestation-stale` | its `commit` is not an ancestor of `--rev`, or a file under `src/`, `templates/`, `scripts/`, `fixtures/`, `workflows/` or `schemas/` changed since (tests and version manifests excepted) |
| `version` | its `plugin_version` is not `package.json`'s `version` at `--rev`, or that `package.json` has no version |
| `safety` | a safety invariant passed fewer than 3 of 3 runs, or none is recorded |
| `mini-campaign` | a mini-campaign outcome held in fewer than 2 of 3 runs, or none is recorded |
| `eval-threshold`, `flake-budget` | an eval case passed below 2/3, or more than 10% of cases passed at exactly 2/3 |
| `baseline-arm` | a case scored below its no-plugin arm (`baseline_delta` < 0) |

The attestation and the baseline are read as committed at `--rev`; T2-T4 run on the checkout. The PR bodies come
from the forge because squash merges keep the branch's commit messages, not the PR body. Every eval case is held
to ADR-053's default 2/3: no case declares its own threshold, and the attestation has no field for one.

## Add a scenario

1. Create `e2e/scenarios/<id>/` with `scenario.json` and `seed/` (`.blackhole/config.json`, `forge.json`).
2. `bun run e2e --update <id>`, then read every golden file: it records today's behaviour, so check it says what you mean.
3. `bun run e2e` twice; the second run must change nothing.

## Row shapes and recordings

`e2e/forge-recordings/{issue,pull,pull-list}.json` are real `gh api` rows with their values scrubbed and their key set
kept: `pull.json` is the read of one pull request, `pull-list.json` a row of the pull list.
`scripts/lib/e2e/fake-forge.test.ts` checks the fake's rows carry the keys `mapRestIssue` and `mapRestPr` read, so a
forge that renames a field fails a test instead of a scenario. A REST pull list row has no `mergeable`, on GitHub and
in the fake: only the single read has it. `gh pr list --json mergeable` still reports it, because gh reads GraphQL.
Re-record by fetching one row with `gh api` and scrubbing its values.

## Narrowings of ADR-053 slice S1

- The `gh` and `gt` shims exist. A `tea` or `glab` call exits 97 until the slice that needs one adds it.
- Four status-page scenarios (`status-page-github`, `status-page-gitea`, `status-page-held-only`, `status-page-stale`; the last seeds a past `refreshed_at` so the overview reports `stale`) run `campaign-status --json` (with `stdout_pick`) and `campaign-status --html --out .blackhole/.tmp/status.html`, goldening the selected report fields and HTML output path in `trace.json`.
- Three dispatch scenarios ship: `ingest-new-issue`, `singleton-dispatch` (`mode: issue` rollback on the same groupable seed as `grouped-dispatch`: `wave-plan` keeps #11 a unit of its own, and two PRs close the two epic siblings) and `grouped-dispatch` (effective `milestone`, one wave unit and one PR closing both issues).
- Two aggregate scenarios (`review-changes-loop`, `design-aggregate-verdict`) run `review-aggregate` and `design-aggregate` on seeded worker returns and golden their stdout in `trace.json`; no forge call is made.
- `forge-sync-queue-status-edges` takes nine queue status edges in one `forge-sync` step, `sleep-park-resume` takes `blocked -> ready` through the owner-decision comment, and `carry-staged-artifacts` goldens only the carried-path stdout; `ready -> in-flight` is written by the orchestrator, not a script, so no scenario takes it.
