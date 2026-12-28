# Run Context

Blackhole runs on hosts and surfaces that offer different tools: a local Claude Code CLI, a
Claude Code cloud session, a Claude Project thread, a headless `claude -p` job, the Cursor
desktop agent, Cursor Cloud, Google Antigravity (`agy` CLI or ACP / T3 Code), Unharnessed
(a single Python REPL tool) and Pi. The host adapters (`scripts/lib/host-adapter.ts`) are `claude`, `cursor`,
`antigravity`, `grokbot`, `unharnessed`, `pi` and `generic` (any other harness, e.g. Codex, via `--host generic`); Grokbot, Pi and
generic have no readable usage source, so they record usage `none` unless `--usage-file <path>` supplies a
reading. Pi is selected only by `--host pi`: Pi sets no environment marker for its child processes (its
`PI_CODING_AGENT_DIR` is a user-set directory override, so it is not read as a host signal), and
`generic` is likewise explicit-only. Run-context resolution
(`documentation/decisions/ADR-046-run-context-resolution.md`) records what this run can do and
routes the campaign from that record, once, at bootstrap. No agent prompt should assume a host
capability; it reads `.blackhole/run-context.json` instead.

## Resolve it

Before the configuration gate on every bootstrap and every resume, run:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/run-context.ts --tools <comma list>
```

`--tools` lists what is in **your own tool list**, which no script can see:

| Tool | Report it when your tool list has |
|------|-----------------------------------|
| `workflow` | The `Workflow` tool (Claude Code) or `run_workflow` (Antigravity) |
| `agent` | `Agent` / `Task` / `invoke_subagent` (Antigravity) subagent spawning |
| `background-agents` | Notifications when a background subagent finishes (including Antigravity `invoke_subagent`) |
| `ask-user-question` | `AskUserQuestion` (Claude Code) |
| `ask-question` | `AskQuestion` / `cursor/ask_question` (Cursor) / `ask_question` (Antigravity) |
| `ask-decision` | A Project decision card (`ask_decision`) |
| `github-mcp` | GitHub MCP tools (`mcp__github__*`) |
| `pr-subscriptions` | PR activity events delivered into the session |
| `routines` | Scheduled triggers the session can create (including Antigravity `schedule`) |
| `usage-probe` | A harness usage tool (e.g. `get_usage`) that reports the 5-hour and weekly rate-limit usage |

On Unharnessed your tool list is the Python REPL alone, so the call is `--tools ''`: the host
adapter supplies `agent` and `background-agents` itself (headless `unharnessed -p` workers started
from `bash()`, whose completion notifications wake the session; `claude-code-native.md`
§ Unharnessed) and records them with source `derived`.

The script reads the rest from the environment (host, surface, whether the disk survives the
run) and from `gh auth status`. Pass `--host`, `--surface` or `--persistent-disk yes|no` only
when detection is wrong or impossible (Cursor Cloud, for example, exposes no reliable marker).
Each field in the written record carries its source: `env`, `probe`, `agent` or `derived`.

`linked_worktree` (source `probe`): true when the current directory is a linked git worktree
(`git rev-parse --git-dir` differs from `--git-common-dir`). The route sends a linked worktree to
`state_store: branch` even when the disk persists, so concurrent slots share state through
`blackhole/state` (`state-branch.md` § Merge and retry). `--state-store local|branch` overrides
that routing, and `.blackhole/config.json` → `state_store` sets the same override as the repo's
default (the flag wins; `config-template.md`); the resolved store and its reason are in the route's
warnings.

`worktree_add` (source `probe`): whether `git worktree add` can register a worktree from this
checkout, tested by creating and removing a directory under `<git-common-dir>/worktrees`. Claude
Code's native sandbox write-protects the checkout's `.git`, so the probe fails there. The route then
carries a `warn: worktrees: …` line and one of two answers. Where the Agent tool can isolate workers
(`agent_isolation`, below), the route carries `worker_isolation: "agent-worktree"` and no cap: each
implementer gets an Agent isolation worktree (`phase-implement.md` § Blocked worktrees). Otherwise it
carries `worker_cap: 1`: workers take turns on their `${lane}/issue-N` branches (`blackhole/issue-N` with no lane) in this one checkout instead
of each getting its own `wt-<issue>`, a V-BRANCH-02 deviation the line records. `usage-budget.ts` (every verdict) and `wave-plan.ts`
read the cap from `run-context.json` and never size a round above it; when the file cannot be read they give
no count and exit non-zero (run `run-context.ts` again to rewrite it). The status page shows it in the
**Run route** row and lowers the **Concurrency** row to it, and the launch summary's **Budget** row
shows the capped count.

`agent_isolation` (source `derived`): the reported tools include `agent` and the host adapter declares
`agentWorktreeIsolation` (Claude Code's `isolation: "worktree"`, which creates the worktree outside any
Bash sandbox). A host that reports only `workflow` does not count: the Agent tool is the path measured
under the sandbox.

`stack_api` (`available`, `unavailable` or `unknown`, source `probe`): whether GitHub's REST stacked-PR API
answers on this repo, from one read-only `GET repos/{repo}/stacks?per_page=1` (ADR-078). Only 200 is
`available`; 404 and 410 are `unavailable`; 403, 422, 5xx and a network failure are `unknown` after two
retries of a 5xx or timeout, never recorded as `unavailable`. A non-GitHub forge is `unavailable` without
a call. `unknown` prints a `warn:` line and behaves as `unavailable` for the turn. It adds no config key.

## Refuse when a capability is missing

Exit `1` means a capability the campaign cannot start without is absent; every `missing:` line
names it. Stop and tell the user exactly those lines. Do not start a campaign around a gap. Exit
`2` is a malformed call. Each `warn:` line names a degradation the run accepts; restate it once
in the launch summary.

## Routing table

| Run context | Pattern | Questions | CI wait | State |
|-------------|---------|-----------|---------|-------|
| Claude Project thread with fan-out and a question channel | P (`project-thread-mode.md`) | ask-decision | PR events when offered, else poll | `branch` |
| Fan-out + completion events + a question channel, Claude Code | C (`claude-code-native.md`) | First of ask-decision, AskUserQuestion, chat | PR events when offered, else poll | `local` when the disk persists, else `branch` |
| Same, Cursor | C-lite (`multitask-mode.md` § Cursor Pattern C-lite) | First of AskQuestion, chat | As above | As above |
| Unharnessed (fan-out and completion events built in) | C (`claude-code-native.md` § Unharnessed) | Chat; `none` when headless | Poll | As above |
| Anything less | B (`multitask-mode.md`) | As above; `none` when headless | As above | As above |

State column: `local` needs a persistent disk and a main clone; a linked git worktree always gets `branch` unless `--state-store local` or config `state_store: "local"` says otherwise.

Usage probe: when `usage_budget.enabled` is `true` in `.blackhole/config.json` and `usage-probe` is not reported, the route carries one warning (usage-aware pacing falls back to `parallel_max`); it is never a `missing` entry and never blocks a start.

Usage source per host (`scripts/lib/usage-source.ts`, `usageSourceFor`): **Claude** reads the rate-limit cache below; an **unknown** host (no `--host`, no recognised markers) never reads the Claude cache and gives no reading with a reason starting `host unknown:` (pass `--host <host>` or `--usage-file <path>`); **Grokbot**, **Unharnessed** and **generic** (explicit `--host generic`, e.g. Codex) have no readable usage source, like Cursor, and likewise give no reading with a stated reason; **Antigravity** runs `agy -p /usage --output-format json` (`scripts/lib/agy-usage.ts`; override the binary with `AGY_BIN`) and never falls through to the Claude statusline cache — in ACP / T3 Code sessions where `agy` is not on `PATH`, pass `--usage <file>` / `--usage-file <file>` from an external probe (or fail closed in `catchup`); **Cursor** has no readable usage or quota source today, so it gives no reading and a stated reason, which `usage-budget.ts` turns into verdict `unavailable` (`workers` = `parallel_max`), never a silent `GO`. The windows are detected from the reading itself: the ones present in it (the probe writes only the `unifiedWindows` entries the event carries), so a plan with no 5-hour window gates on the weekly window alone, with no config; `usage_budget.windows` can still narrow them (`config-template.md`). `run-context.ts` records the result as `usage: {source, windows, reason}` in `run-context.json` (`source` is `rate-limit-cache`, `antigravity-cli`, `usage-file` or `none`; `windows` lists `five_hour`/`seven_day`, empty when nothing was read) and prints it as a `usage …` line, so the launch summary can restate it; `status` reads the host recorded there (else the environment's) and shows the windows as its **Usage windows** row.

Claude usage sources, in probe order. All end in the one rate-limit cache (`resource_policy.pace.cache_path`, default `cache/rate-limits.json` under the host config directory) that `pace-gate.ts` and `usage-budget.ts` read when no `--usage` is passed:

1. **Statusline cache** (local Claude Code): the statusline command writes its stdin payload's `rate_limits` there (`config-template.md` § `resource_policy.pace.cache_path`). Use it when it is present and fresh.
2. **Remote session events** (Claude cloud and Remote sessions, where no statusline runs): at every orchestrator turn and every heartbeat, and before each spawn round, pick the most recently updated active session with the `claude-code-remote` MCP `list_sessions` tool (a project coordinator session emits one `rate_limit_event` per turn; a session that has gone quiet gives an old reading), read its newest `rate_limit_event` with `list_events` (`kinds: ["rate_limit_event"]`) and pipe the JSON to `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage-probe.ts --from-events -`. The script takes one event or the tool's `{"ccr":{"data":[...]}}` wrapper (newest event wins), turns `unifiedWindows.<window>.utilization` (0-1) into `used_percentage` and `resetsAt` into `resets_at`, drops a window past its reset, and writes the cache dated to the event's `created_at` (clamped to now when it is in the future), so the readers' max-age check measures the reading's age. It prints the written windows and `age_seconds`. Exit `0` means the cache was written; `1` means the event had no current window (nothing written); `2` is malformed input, including a missing or unparseable `created_at` (nothing written); `3` means the cache or the usage history could not be written (one-line reason on stderr). Each weekly reading is also appended to `usage-history.jsonl` beside the config (a valid `--usage-file` read by `pace-gate.ts` or `usage-budget.ts` appends one too) (`.blackhole/` by default; one line per `observed_at`, newest 200 kept, local only), which the status page's **Pace** row reads. A plan with no 5-hour window reports only `seven_day`. `get_session` gives no percentage, so it is not a source.
3. **Desktop app plan limits** (the Claude desktop app, where no statusline runs and no `rate_limit_event` exists): before each spawn round call the `mcp__ccd_session_mgmt__get_usage` tool (the `usage-probe` tool row above) and pipe its JSON to `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage-probe.ts --from-ccd-usage -`. The script maps the `plan.windows[]` row labelled `5-hour limit` to `five_hour` and `Weekly · all models` to `seven_day`; per-model rows (`Weekly · Opus`) are ignored. `percentUsed` (0-100, anything else exits `2`) becomes `used_percentage`, `resetsAt` (ISO-8601 or epoch seconds) becomes `resets_at`, and a window past its reset is dropped. The payload carries no event time, so the cache is dated now and the call must be repeated each round. The cache `source` is `ccd_get_usage`. Exit codes are as for `--from-events`; exactly one source flag is required. A plan with no 5-hour row reports only `seven_day`.
4. **OAuth usage endpoint** (a Claude host with a credentials file or, on macOS, a login Keychain item, and no statusline, remote or desktop source): run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage-probe.ts --from-oauth` (no value). It reads only `claudeAiOauth.accessToken` and `expiresAt` from `$CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude/.credentials.json`); only when that file cannot be read or parsed, and only on macOS, it falls back to one read-only `/usr/bin/security find-generic-password -s <service> -w` lookup (5 s timeout, no retry). The service is `Claude Code-credentials` for the default dir (`~/.claude`), else `Claude Code-credentials-<first 8 hex of the SHA-256 of the resolved config dir path>` (`path.resolve`, so no trailing slash); the probe derives that one name and never lists or globs other items, so it cannot read another account's token. Limit: no realpath, `~` expansion, case or Unicode normalisation, so a symlinked or oddly spelled `CLAUDE_CONFIG_DIR` can derive a wrong name, which refuses rather than reading another item. A file that parses always wins, with or without a token. The Keychain may show its own access prompt to the user. It makes one `GET https://api.anthropic.com/api/oauth/usage` with `Authorization: Bearer`, `anthropic-beta: oauth-2025-04-20` and a generic `User-Agent` (15 s timeout, redirects refused, endpoint fixed in code), and maps `five_hour` and `seven_day` (`utilization` is already 0-100, `resets_at` ISO-8601; null windows and every other key ignored) to the cache with `source: oauth_usage`, dated now, plus the weekly history row. Exit `0` written; `1` no current window; `2` bad usage or unparseable response; `3` cache or history not writable; `4` refused: no usable credentials (neither the file nor the Keychain item is usable), an expired token (`token expired: run any claude command to refresh it`; the file is never refreshed or written), network failure, timeout or a non-200 status. The token is never printed, cached or put in an error message. `usage.ts` reports this cache as `provider: probe`.
The cache is one file per config dir by default, and one per machine only when `resource_policy.pace.cache_path` is set, so a session signed in to another account can overwrite it. Every reader of it (`usage.ts`, `pace-floor.ts`, `usage-budget.ts`, `pace-gate.ts`, `run-context.ts`, the status page and the catchup launch summary) checks it against the campaign's `usage-history.jsonl` (`usageHistoryPathFor`, beside the config, where the probe writes it). Each history row carries the writer's `account` key (`accountKey`), and a session anchors on its own rows only: its newest own row, else, when it has none, its newest unkeyed row (one from before the key was stamped); another key's rows never anchor. While that anchor (by `observed_at`) has a weekly window that has not reset, the cache is refused when its weekly `resets_at` is more than `SAME_WINDOW_TOLERANCE_SECONDS` (900 s, `scripts/lib/usage-source.ts`) from that window's, and also when it carries no weekly window at all: the history records weekly readings only, so a 5-hour-only cache has nothing to compare and cannot be shown to be this account's. 900 s absorbs the rounding between the two writers' `resets_at` (epoch seconds from the event, an ISO time from the desktop app, Claude Code's own statusline value) while staying far below the hours that separate two accounts' weekly windows. A refused cache gives reason `rate-limit cache carries … but this campaign last probed weekly resets_at …: another account may have written it`, and the gates get no reading: `pace-floor.ts` status `unreadable`, `usage-budget.ts` verdict `unavailable`, or `SKIP` under `--floor`; the status page does not show it as a stale last reading either. Probe again, or pass the reading by file (`--usage` / `--usage-file`). With no history, or once the last probed week has reset, the cache is read unchecked.

Any host reads one normalized usage line with `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/usage.ts [--usage <file>]`. Providers in order: the `--usage` file (a **file path** here, unlike `usage-budget.ts --usage`, which takes inline JSON; it holds the host's usage tool output in the normalized `windows` shape, the desktop shape, or the raw desktop `get_usage` payload as is: `plan.windows[]` rows labelled `5-hour limit` and `Weekly · all models` map exactly as in the probe row above, per-model rows are ignored, a payload mixing that shape with top-level windows (`windows`, `rate_limits` or a `five_hour`/`seven_day*` key) exits `2` (usage payload mixes the desktop get_usage shape with top-level windows), and `pace-floor.ts --usage` and `usage-budget.ts --usage-file` read the same shapes through the same converter; `read_at` is the canonical observation timestamp key (epoch seconds > 0 or ISO-8601), `observed_at` is a supported alias when `read_at` is absent, conflicting `read_at` and `observed_at` values exit `2`, and file `mtime` is used only when both are absent), the statusline rate-limit cache, then the cache the probe wrote; the first usable reading wins. It prints one JSON line with `plan` (`pro`, `max`, `none` or `unknown`), `windows` (`five_hour`, `seven_day`, per-model weekly such as `seven_day_opus`, each with `used_pct` and `resets_at`), `extra_usage`, `source` (`usage-file`, `rate-limit-cache` or `none`), `provider` (`usage-file`, `statusline`, `probe` or `none`), `read_at` and `reason`. Exit `0` on every reading, including `source: none` (the reason also goes to stderr); `2` on bad usage, an unreadable or malformed `--usage` file, or an invalid config. A file older than the pace gate's fixed `600` s max age is stale: the chain stops there with `source: none` and reason `usage file stale (<age>s > <max>s)`, and never falls back to the cache, which may hold another account's reading (the caller named that file on purpose).

Keep-awake: the record also carries `keep_awake`, `{held: true, tool, pid, since}` or
`{held: false, reason}`, and the run prints `keep-awake: held by …` while a hold is live
(`keep-awake.md`). A `sleep_mode` block left in `config.json` from retired sleep mode prints
`warn: config.json sleep_mode is retired and ignored …` and changes nothing.

Plugin version: when the running plugin is older than the newest `installed_plugins.json` row or
marketplace cache version, the run prints a `warn:` line (advisory, exit code unchanged) and the
record carries `plugin: {running, newest, behind}`.

Companion drift: when the newest installed mercure (the `mercure@mercure` row, its plugin cache or
the Cursor local plugin) is a newer `major.minor` than `REVIEWED_MERCURE` (`scripts/lib/mercure-compat.ts`),
the run prints one `warn:` line naming both versions, the effect (`V-INT-01` ambiguous fallbacks) and
the fix (`prj-mercure-sync` in the blackhole repo), exit code unchanged. The record carries
`companions.mercure: {installed, reviewed, unreviewed}`; a missing mercure records `installed: null`
and prints nothing.

Schedule: `routine` when the session can create routines (kaizen waves and CI check-ins become
routines, `project-thread-mode.md` § Scheduling), else `turn`.

State store: `branch` means the disk is reclaimed after the session, so campaign state lives on
the `blackhole/state` branch: pull it right after this resolution and before reading any state,
push it at every turn end (`state-branch.md`). It also turns off the steps that only make sense
on a machine that keeps its plugin cache (`orchestrator-runtime.md` § Session resume & recovery,
step 5).

Forge channel: `gh` when authenticated, else `rest` when `gh api` works or `GH_TOKEN`/`GITHUB_TOKEN`
holds a token, else GitHub MCP tools (`mcp`). With none of them, or with `mcp` alone, the campaign
cannot sync or claim and bootstrap refuses. On `rest`, every `gh` porcelain command in the playbooks runs through its row
in `forge-channels.md` instead. On a Gitea or GitLab repository the GitHub MCP tools are no channel.

`fixtures/run-context/` holds one resolved example per run type; `scripts/lib/run-context.ts`
is the table's only implementation.
<!-- GENERATED by scripts/build.ts from src/references/run-context.md — do not hand-edit -->
