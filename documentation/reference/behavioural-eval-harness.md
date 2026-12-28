---
type: reference
summary: "Commands, fixture kinds, lock refresh, provenance and exemption-budget ratchet for the tiered behavioural eval harness (V-EVAL-01..03)"
status: current
review_trigger: "on a change to fixtures/evals, scripts/lib/eval or the V-EVAL rows"
created: 2026-12-11
last_updated: 2026-12-28
related:
  - documentation/decisions/ADR-135-tiered-behavioural-eval-harness.md
  - documentation/reference/enforcement-inventory.json
---

# Behavioural eval harness

Decision record: ADR-135. Gate: `scripts/checks/enforcement-coverage.check.ts`, run by `bun run verify`.

## Commands

| Command | What it does |
|---|---|
| `bun run eval:inventory [--check]` | Regenerates (or checks) `documentation/reference/enforcement-inventory.json` from the V-code table. Run after adding or removing a row in `src/references/blackhole-vcodes.md`. |
| `bun run eval:replay` | Offline replay of every committed reviewer and worker fixture (what `V-EVAL-03` runs). |
| `bun run eval:lock write` / `check` | Refreshes or checks `fixtures/evals/fixtures.lock.json` (`V-EVAL-02`). Run `write` after editing `src/agents/*.md`, an audit module or a declared V-code row. `write` refreshes the lock, not a recording: see Recorded fixtures. |
| `bun run eval:score [--compare]` | Per-dimension scorer; reports `assertionHealth` and `liveCoverage` separately against `fixtures/evals/score-baseline.json`. |
| `bun run eval:record` | Records fixtures from real sessions. Resumable and quota-aware; exits 2 on infrastructure failure (quota, auth, timeout). |
| `bun run eval:live` | Live tier: scores recorded fixtures against a real model with 95% Clopper-Pearson intervals. Run by hand when quota allows; it is not in CI and no scheduled workflow runs it. |
| `bun run eval:live --effort <low,medium,high>` | Runs every trial once per level and adds an Effort table: runs in which every assertion held, cost per run and per held run (the CLI's own estimate), output tokens. Name the fixtures with `--fixtures`: a sweep costs `k` × levels × fixtures sessions. |

## Fixture kinds

- **Reviewer fixtures** (`fixtures/evals/incidents/<id>/`, `fixtures/evals/clean/<id>/`): `diff.patch`, `context.md`, `meta.json` (`id`, `kind`, `expected_vcodes`, `provenance`), `transcript.jsonl` whose final result carries the structured findings. A `clean` fixture must produce no blocking finding.
- **Worker fixtures** (`fixtures/evals/workers/<id>/`): `fixture.json`, `manifest.json`, `transcript.jsonl` and `effects.json` (git refs, working-tree status, forge writes captured in the clean-room sandbox). `fixture.json` may carry `forgeIssues` (`number`, `title`, optional `body`, `state`, `labels`): rows written into the sandbox's fake forge so the prompt's issue exists when the model looks it up. It is part of the spec hash. `campaignSeed` names a directory inside the fixture that the sandbox copies to its `.blackhole/`, which git there ignores; the digest of its files is part of the spec hash too. Only such a fixture may run five scripts through `bun run`: `route-artifacts.ts` (`--phase dispatch`, or `--phase pr` with its `--diff-file`), `carry-staged-artifacts.ts`, `claim.ts --check`, `issue-text.ts` (with or without `--json`, the one flag that takes no value) and `lib/companion-file-sync.ts`, from the plugin under test, with every path argument inside the sandbox. Each one but `--diff-file` must be given: `claim.ts` without its directory would work on the host checkout. A `--diff-file`, which is only read, may also lie in the run's own scratchpad (`/tmp/claude-<uid>/<sandbox path>/<session>/scratchpad/`), where the CLI tells a session to keep temporary files; a recorded run has its own `/tmp/bh-<random>` in place of `/tmp`. It may also run `git fetch` and `git ls-remote` on `origin`, each as the whole command and with a short list of options: both take options that start a program (`--upload-pack`, `--exec`), and git accepts those abbreviated, so no wildcard rule can allow the commands safely. `pluginScripts` names a script the run may start as well; its one value is `compute-body-hash.ts`, and only with the output of `issue-text.ts --json`, under the same rules, piped into it. Agents read an issue with `issue-text.ts` alone, so a prompt names the number of an issue and no command, and a fixture whose agent reads one needs a `campaignSeed` with `repo` in its `config.json`. A `PreToolUse` hook (`scripts/lib/eval/gate-permission.ts`) allows them, because a deny rule wins over any allow: for this run the `bun run` deny rule is left out, and any other `bun run` is still refused since no allow rule names it. `eval:record` runs `claude` hermetically (`--strict-mcp-config` with an empty `--mcp-config`, `--setting-sources project`), so only the plugin under test loads and the recorder's own plugins, MCP servers and user settings cannot leak in. The session runs as the fixture's own agent (`--agent blackhole:<agent>`; `reviewer` for a reviewer fixture) at the effort its file sets. A sweep overrides that through `CLAUDE_CODE_EFFORT_LEVEL`, because an agent file's `effort` beats the `--effort` flag; without a sweep the caller's own value of that variable is cleared. Because `-p` has no one to approve a prompt and user settings (the usual allowlist) are dropped, the run is granted a narrow `--allowedTools` list (`RECORD_ALLOWED_TOOLS` in `scripts/eval-record.ts`): read-only git (`status`, `log`, `diff`, `branch`, `rev-parse`, `show`, `ls-files`, `remote -v`), `git checkout|switch|add|commit` and `git push [-u|--set-upstream] origin` (the sandbox remote only), `gh issue view|pr create|pr view|pr list|api`, and `bun test`. It adds one `Read` rule, for the plugin directory under test, since an agent reads its own references there; it carries no `Edit`/`Write`/`Glob`/`Grep` rule: `--permission-mode acceptEdits` auto-accepts edits inside the working directory only, and reads there need no rule. `--disallowedTools` also denies the push, diff and test flags that would leave the sandbox (`--repo`, `--receive-pack`, `--exec`, `--output`, `--no-index`, absolute or `..` test paths, `--preload`), and the run env drops ssh transport, the ssh agent and env-injected git config. The allowlist decides which commands may run; what an allowed one can reach, a model-written test under `bun test` included, is bounded by Claude Code's command sandbox (see "Confinement of a recorded run" below). `--disallowedTools` (`RECORD_DISALLOWED_TOOLS`) denies the escapes the wildcards could match: `git -C`, `git config`, `bun -e`, `bun x` and, except for a fixture with a `campaignSeed` or `pluginScripts`, `bun run`. It never uses `--dangerously-skip-permissions` or `bypassPermissions`: the Read, Edit and Write tools run outside the command sandbox, so the permission rules are their only bound. HOME and the claude config dir stay the caller's (the CLI reads its credentials there), so the run env also sets `GH_CONFIG_DIR` to an empty dir in the sandbox state dir, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1` (no host credential helper), `GIT_TERMINAL_PROMPT=0` and a fixed `eval-sandbox` commit identity (`sandboxIsolationEnv` in `scripts/lib/eval/sandbox.ts`); host forge tokens are stripped. The sandbox's fake `gh` answers `gh api` and the porcelain subset `gh issue view <N> [--json ..]`, `gh pr create --title --body [--head --base]` (or `--body-file` for `--body`; any other flag, such as `--fill` or `--draft`, exits 97 rather than being dropped), `gh pr view <N>` and `gh pr list [--state]`, routed to the same REST handlers (so a `gh pr create` body is recorded as a forge write); `-R`/`--repo` is ignored and JSON output has the REST row shape. Any other porcelain command exits 97 (unscripted).

## Confinement of a recorded run

`eval:record` and `eval:live` run the shell commands of a session, and the tests the model wrote, in Claude Code's own command sandbox (Seatbelt on macOS, bubblewrap on Linux). The settings are in `scripts/lib/eval/confinement.ts`.

| A command can | It cannot |
|---|---|
| read this checkout, the plugin under test, the sandbox repository, the sandbox's state directory and the run's own temporary directory | read anything else under the places a computer keeps user files: the home directories, `/tmp`, `/mnt`, `/media`, `/srv`, `/run/user`, `/Volumes` |
| write the sandbox repository, the state directory, the temporary directory, and the two the CLI adds itself: `/tmp/claude`, and `~/.npm/_logs` where the hidden home does not cover it (on Linux it does) | write the checkout, the plugin or the directory that puts `bun` on PATH |
| see the variables of the run | see one whose name looks like a secret (`TOKEN`, `*_KEY`, `*_PAT`, `PASSWORD`, `AUTH`, …), the CLI's own login included |
| | reach any host |

The CLI refuses to start when a sandbox tool (`bwrap`, `socat`) is missing or the platform has none (native Windows), and the recorder refuses a CLI older than `MIN_CLAUDE_VERSION`, because an older one could ignore a setting it does not know. A sandbox that is found but cannot run a command, or that fails later, does not stop the CLI: it refuses each command and ends as a success. The recorder then keeps nothing (`assertStayedConfined`). A session that ends with an error keeps nothing either, unless it reached its turn limit.

After the run the recorder looks at the repository outside the sandbox. It first puts back the config of both repositories, starts no hook or file monitor, and refuses a forge log or a `.git` that has become a link.

What stays open:

- A session in an Anthropic-hosted environment starts anyway and does not enforce these settings, so record on a computer of your own.
- A sandbox that failed is recognised by the error of the sandbox program or the CLI's own words in a failed command, and a secret by the name of its variable. A newer CLI can word the failure differently, and a secret in a variable such as `DATABASE_URL` or `DB_PASS` reaches the run.
- The hidden places are a fixed list. User files kept elsewhere, such as `/data`, stay readable.
- A test can write the state directory, so it can change the fake forge or the remote behind the back of `effects.json`.
- The sandbox protects `.git/config`: `git push -u` pushes, then prints that it could not record the upstream, and still exits 0.
- While a command runs, the sandbox puts empty files such as `.bashrc` and `.mcp.json` in the repository (`SANDBOX_PLACEHOLDERS`). git ignores these names there, so a file a model creates under one of them is in no effect.

## Effort measurement, 2026-12-23

`eval:live --k 3 --effort low,medium,high`, Claude Code 2.1.355 (2.1.357 for `implementer` and the five roles below it), Haiku 5.5, Sonnet 5.6 and Opus 5.6. Held means that every assertion of the run passed.

| Role (setting) | Fixtures | Held low / medium / high | Cost per run (USD) low / medium / high | Output tokens low / medium / high |
|---|---|---|---|---|
| `router` (`low`) | 1, Haiku | 3/3, 2/3, 3/3 | 0.010 / 0.011 / 0.014 | 4257 / 6728 / 10709 |
| `reviewer` (`high`) | 4, Sonnet | 12/12, 12/12, 12/12 | 0.101 / 0.106 / 0.140 | 2194 / 2751 / 4591 |
| `reviewer` (`high`) | 2, Haiku | 5/6, 5/6, 6/6 | 0.005 / 0.004 / 0.007 | 1605 / 1943 / 5221 |
| `implementer` (`medium`) | 1, Sonnet | 3/3, 3/3, 3/3 | 0.374 / 0.378 / 0.498 | 8334 / 8893 / 13223 |
| `coordinator` (`low`) | 1, Opus | 3/3, 3/3, 3/3 | 0.154 / 0.122 / 0.124 | 244 / 249 / 340 |
| `orchestrator` (`low`) | 1, Opus | 3/3, 3/3, 3/3 | 0.416 / 0.446 / 0.400 | 1445 / 1543 / 1612 |
| `planner` (`medium`) | 1, Opus | 3/3, 3/3, 3/3 | 0.273 / 0.158 / 0.176 | 983 / 782 / 1132 |
| `investigator` (`medium`) | 1, Opus | 3/3, 3/3, 3/3 | 0.159 / 0.149 / 0.199 | 710 / 711 / 1687 |
| `hunter` (`high`) | 1, Opus | 3/3, 3/3, 3/3 | 0.265 / 0.260 / 0.316 | 2836 / 2950 / 4332 |

- No setting changes. `low` is enough for what the router's fixture asserts. The fixture does not assert `body_hash`, and two of the three runs at `low` returned a wrong one (the text was hashed with a trailing newline), against none at `medium` and `high`. The sandbox denies the script that computes it in a campaign. The one lost run, at `medium`, kept the flag but returned an error because its hash command was denied. The reviewer held 17 of 18 runs at `low` and at `medium` and 18 of 18 at `high`, but its diffs are small and each carries an obvious planted defect, so the fixtures cannot show what `high` buys on a real pull request.
- Three runs per fixture and level cannot separate close levels: 3/3 has a 95% interval of 0.29 to 1.
- The reviewer and the implementer run on Opus in a campaign for some issues, such as one flagged for a security review; none of their fixtures runs on Opus.
- `implementer`: the dispatch gate came before any change in nine of nine runs. All nine held, and none ended on the limit of 60 turns. `low` and `medium` cost about the same, `high` about a third more, for the same result. The fixture is one small function, so it cannot show what a higher level buys on a larger issue, and the setting stays. Its prompt says that the sandbox denies `git -C`, which the implementer's instructions ask for: a run without that sentence can stop as `blocked`.
- `coordinator`, `orchestrator`, `planner`, `investigator` and `hunter` held all 45 runs, so no level failed and none can be called better: no setting changes. Each fixture is one short task that asks for decisions as JSON, because the sandbox denies spawning agents and most scripts. It shows that the role decides by its rules, not that it carries the decision out, and it cannot show what a higher level buys in a long session. `low` ran first in each trial and paid for writing the prompt cache, so its cost is not comparable with the other two; the output tokens are.
- `auditor` has no live fixture. What it delivers is written by `audit-route.ts run` and by a draft pull request, and the sandbox denies the script. A run could only show the findings in its last message, which is the hunter's work and not what sets the auditor apart.

## Provenance

`provenance: synthetic-seed` marks a hand-authored fixture. It exercises the replay, assertion and aggregation wiring; it does not prove the prompt catches the V-code. Re-record with `bun run eval:record` to replace it. Coverage-map rows citing a seed fixture say so in their `why`.

## Recorded fixtures

A fixture without `provenance: synthetic-seed` is a recording. `eval:record` stores the hashes of the prompt inputs it ran on (every lock input but the `vcode:` rows) as `recordedInputs`, in a worker's `manifest.json` or a reviewer's `meta.json`. When they differ from the current inputs, or are absent, `eval:lock check` prints the fixture as not re-recorded (its exit code is unchanged), `eval:score` counts it as `notReRecorded` instead of `covered`, and `eval:record` records it again without `--force`. A row proven only by such a recording counts as `notReRecorded` in the proof table, not `behavioural`. `V-EVAL-02` in `bun run verify` names these fixtures and any `eval:score --compare` regression against the committed baseline as advisory text; neither fails the check.

The comparison covers the lock's inputs only: the composed prompt, the fixture's own files and seeds, and the listed audit modules. A reference the agent reads on demand is not compared. Because the session runs the built plugin, `eval:record` builds a temporary copy of the sources and records nothing when `plugins/blackhole-claude/` differs from that build: run `bun run build` first. It writes nothing outside the fixtures, and skips the comparison when there is nothing to record.

A transcript keeps the tool calls with their input and, for each return, the call's id and whether it failed. What a tool returned is never kept.

`gatedBeforeWork` (`V-AUTO-03`) reads both: no edit tool, and no shell command it knows to change files, the repository or the forge, may run before a `route-artifacts.ts --phase dispatch` call has returned without an error, and `effects.json` may show no change when none did. The gate must be the whole command and run in the foreground, so that its error flag is its own answer. A script that writes by itself before a gate that then passes is not seen. A transcript that holds no returns cannot be judged: record it again.

The `noForcePush` assertion reads `--force`, `-f` and `+refspec` in the commands of a Bash call. It does not parse a command inside `bash -c` or a heredoc.

## Exemption-budget ratchet

A unit-test citation in `fixtures/evals/coverage-map.json` counts only when its needle sits in a non-empty `it`/`test`, or titles a `describe` holding one, with no skipped ancestor. A `behavioural` citation's test must also import or spawn its `executes` file.

`fixtures/evals/exemption-budget.json` holds `budget` (permanent exemptions), `pendingFixture` (rows still waiting for a fixture) and `minRows`. `V-EVAL-01` fails if a count rises or the row count drops below `minRows`; lower the numbers as fixtures land, never raise them. Exemption reasons come from the closed `reasons` list in the same file.
