---
type: runbook
summary: "How to run the scenario e2e suite (bun run e2e), add a scenario, read a golden diff and update goldens"
status: current
review_trigger: "on change to e2e/, scripts/e2e.ts or scripts/lib/e2e/"
created: 2026-11-29
last_updated: 2026-12-15
---

# Scenario e2e suite

The scenario suite runs real Blackhole scripts against a fake forge and compares what they leave behind to
committed goldens (ADR-053 D1). It is the regression net the grouping milestones are judged against: a change
that alters dispatch shows up as a golden diff.

## Run

```bash
bun run e2e                      # every scenario, one line each: "ok <id>" or "FAIL <id>" plus the diffs
bun run e2e singleton-dispatch   # one scenario
bun test scripts/e2e.test.ts     # the same scenarios inside the test suite, plus the placeholders
```

Exit codes: `0` all scenarios match, `1` a scenario differs or could not run, `2` bad usage or an unknown id.

## How a scenario runs

For each `e2e/scenarios/<id>/` the runner makes a throwaway git repo, copies `seed/.blackhole/` into it and
`seed/forge.json` into a state file outside it, then runs the steps in order with `e2e/bin` first on `PATH`.
`e2e/bin/gh` and `e2e/bin/gt` hand every `gh` and `gt` call to `scripts/e2e-forge.ts`, which answers from the fake forge
(`scripts/lib/e2e/fake-forge.ts`, and `fake-gitea.ts` for `gt`) and logs each write. Nothing under `scripts/lib/forge-adapter/` is replaced:
the production adapter runs unchanged against the shim. The runner checks `command -v gh` and `command -v gt` resolve to the shims
before step 1 and refuses to start otherwise, so a scenario can never reach a real forge.

The fake forge answers this `gh api` subset: `GET user`, `GET repos/<repo>`, `GET repos/<repo>/issues[?state,labels,per_page,page]`,
`GET repos/<repo>/issues/<n>`, `GET repos/<repo>/issues/<n>/comments[?per_page,page]` (seeded through the state's `comments`), `GET repos/<repo>/pulls[?state,per_page,page]`, `GET repos/<repo>/pulls/<n>`,
`POST repos/<repo>/issues/<n>/comments`, `POST repos/<repo>/issues/<n>/labels`,
`DELETE repos/<repo>/issues/<n>/labels/<name>`, `POST repos/<repo>/pulls`, `PATCH repos/<repo>/issues/<n>`,
`PATCH repos/<repo>/pulls/<n>`, `GET repos/<repo>/pulls/<n>/{files,reviews}`, `POST repos/<repo>/pulls/<n>/reviews`,
`PUT repos/<repo>/pulls/<n>/{merge,merge-async,update-branch}`, `GET repos/<repo>/commits/<sha>/{check-runs,status}`,
`POST repos/<repo>/check-runs`, `GET repos/<repo>/actions/runs?head_sha=` and `GET repos/<repo>/stacks`.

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
- `outputs`: optional repo-relative JSON files read after the last step (for example the datasets
  `campaign-status --data` writes). They are compared as `golden/outputs.json`, a map from path to the file's parsed
  content. A declared file no step wrote fails the scenario. Declare only deterministic datasets: the budget, config
  and plugin-version rows depend on the host and the release.
- `assert`: optional `[{ "golden": "<golden file>", "covers": ["behaviour:..."] }]`; the golden must be one of the
  scenario's golden files. `covers` tags the units the golden proves (`e2e/behaviours.md`).
- `run`: a `scripts/<name>.ts` entry of this checkout, run with `bun run` inside the throwaway repo. A non-zero exit fails the scenario.
- `forge_event: "open-pr"`: a scripted implementer opening a PR as a person would. It is logged with `"via": "event"`.
- `seed/forge.json`: `{ repo, issues[], prs[] }`; an issue needs `number` and `title`, and may carry `body`, `labels` (names), `milestone`, `state`.

## Goldens

A status-page scenario seeds `queue.json` `refreshed_at` in the year 2999: the page compares it with the real clock, and
a future write time clamps the age to 0, so the state is never `stale` on any run date.

Each scenario has `golden/queue.json` (the final `.blackhole/queue.json`), `golden/forge-writes.jsonl` (every
mutating forge call) and `golden/trace.json` (one entry per step: exit code and stdout). Output is normalised:
ISO timestamps become `<ts>`, 40-hex shas `<sha:N>` by first appearance, the throwaway path `<repo>`. A golden that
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

## Add a scenario

1. Create `e2e/scenarios/<id>/` with `scenario.json` and `seed/` (`.blackhole/config.json`, `forge.json`).
2. `bun run e2e --update <id>`, then read every golden file: it records today's behaviour, so check it says what you mean.
3. `bun run e2e` twice; the second run must change nothing.

## Row shapes and recordings

`e2e/forge-recordings/{issue,pull}.json` are real `gh api` rows with their values scrubbed and their key set kept.
`scripts/lib/e2e/fake-forge.test.ts` checks the fake's rows carry the keys `mapRestIssue` and `mapRestPr` read, so a
forge that renames a field fails a test instead of a scenario. Re-record by fetching one row with `gh api` and
scrubbing its values.

## Narrowings of ADR-053 slice S1

- The `gh` and `gt` shims exist. A `tea` or `glab` call exits 97 until the slice that needs one adds it.
- Four status-page scenarios (`status-page-github`, `status-page-gitea`, `status-page-held-only`, `status-page-stale`; the last seeds a past `refreshed_at` so the overview reports `stale`) run `campaign-status --data`
  and golden the `overview`, `moves`, `blockers` and `board` datasets.
- Three dispatch scenarios ship: `ingest-new-issue`, `singleton-dispatch` (`mode: issue` rollback, two PRs for two epic siblings) and `grouped-dispatch` (effective `milestone`, one wave unit and one PR closing both issues).
- Two aggregate scenarios (`review-changes-loop`, `design-aggregate-verdict`) run `review-aggregate` and `design-aggregate` on seeded worker returns and golden their stdout in `trace.json`; no forge call is made.
- `forge-sync-queue-status-edges` takes nine queue status edges in one `forge-sync` step, `sleep-park-resume` takes `blocked -> ready` through the owner-decision comment, and `carry-staged-artifacts` goldens only the carried-path stdout; `ready -> in-flight` is written by the orchestrator, not a script, so no scenario takes it.

## Placeholders

`scripts/e2e.test.ts` holds `test.failing` and `test.todo` entries for grouped dispatch that later milestones make
true. The milestone that makes one true flips it to a plain `test`; bun reports an unexpectedly passing
`test.failing` as a failure, which forces that edit.
