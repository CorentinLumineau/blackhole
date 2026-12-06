# Campaign Config Template

Committed template: `.blackhole/config.json`

```json
{
  "repo": "owner/repo-name",
  "target_branch": "main",
  "forge": "github",
  "parallel_max": 4,
  "size_label_prefix": "size:",
  "default_touch_paths": ["src/**", "lib/**", "app/**"],
  "issue_labels": {
    "campaign": "blackhole/backlog",
    "apps": {}
  },
  "scope_milestone": "v0.4.0",
  "scope_labels": ["blackhole/backlog", "size:m"],
  "kaizen": { "enabled": false, "kinds": ["quickwins", "best-practices", "coverage", "refactor", "bug", "retrospective", "parity", "ux-coherence", "docs", "backlog", "ci", "deps", "perf"], "trigger": "on-empty", "loop_interval": 5, "min_priority": 30, "max_issues_per_wave": 10, "max_waves": 6 },
  "incident_mode": { "enabled": false, "parallel_max_override": 1 },
  "experiment": { "fresh_session_every_turns": null },
  "autonomy": { "confidence_threshold": 80, "design_dominance_delta": 30, "design_autonomy": true, "never_bypass": ["destructive", "credentials", "epic-go-no-go"] },
  "wave_scheduling": {
    "pr_sizing": {
      "mode": "milestone", "consumer_gate_ready": false, "batch_verify": false, "batch_gate_allows": false,
      "max_loc": 600, "max_files": 12, "max_issues": 5, "max_criteria": 12, "max_domains": 3,
      "join_threshold": 40, "mean_threshold": 25,
      "weights": { "milestone_plan": 60, "root_cause": 50, "epic": 40, "touch_paths": 30, "forge_milestone": 25, "depends_on": 20, "area_label": 10, "task_type": 5 },
      "size_loc": { "xs": 30, "s": 80, "m": 200, "l": 400, "xl": 800 },
      "ac_tag_pattern": null, "gate_tiers": null
    }
  }
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `repo` | yes | `owner/name` for the configured forge backend |
| `target_branch` | yes | Merge target (usually `main`) |
| `forge` | yes | `github` \| `gitea` \| `gitlab` (v2 — see ADR-027). Default `github`. When unset at bootstrap, infer from `git remote get-url origin`; explicit value always wins. Mismatch between configured `forge` and detected origin host **must** fail bootstrap loudly (never silently fall back to `github` on a non-GitHub origin). Backend CLIs: `gh` (GitHub), `gt` (Gitea's CLI, used as a REST transport; ADR-066), `glab` (GitLab). The CLI follows from `forge`: there is no `forge_cli` key, and an unknown key such as `forge_cli` is ignored. Detection/validation implementation: #682 |
| `parallel_max` | no | The single worker cap (default 4). `usage_budget` uses this as its ceiling. While `incident_mode.enabled` is true, `incident_mode.parallel_max_override` (default 1) replaces it. There is no `usage_budget.max_workers`. |
| `scratchpad_dir` | no | Parent dir for git worktrees (`<scratchpad_dir>/wt-<issue>`). Default when unset: `<os tmpdir>/blackhole/<owner>-<name>` from `repo`, one root per repository. Give each repo its own value: `scripts/worktree-path.ts` resolves the path and refuses a `wt-<issue>` another clone owns |
| `size_label_prefix` | no | Label prefix for size tags (default `size:`) |
| `default_touch_paths` | no | Glob patterns for default scope boundary |
| `touch_paths_by_label` | no | Optional `Record<string, string[]>` mapping an issue label to the globs its issues touch, e.g. `{"app:invest": ["apps/invest/**"], "kind/ci": [".github/**", "scripts/**"]}`. At ingest an issue's `touch_paths` is the union of the paths its labels map to; with no matching label it falls back to `default_touch_paths`, so issues in disjoint trees are not held `overlap` by `planWave` while two in one tree still serialise. A label mapped to `[]` contributes nothing, so an issue whose labels all map to `[]` also falls back to `default_touch_paths`. Every sync re-stamps an existing entry's `touch_paths` from its current labels only when the stored value equals `default_touch_paths` or the stamp its previous labels produced (so enabling or editing the map re-scopes entries already queued); any other value, such as paths a planner wrote, is kept unless it happens to equal one of those two Absent = every issue gets `default_touch_paths`; a non-object or a non-string-array value throws with the key path |
| `issue_labels.campaign` | no | Label applied on runtime `gh issue create` (see `forge-sync.md`); also the dispatch claim label when `claim_labels` is unset (`scripts/claim-labels.ts`). A wrong type throws with the key path |
| `issue_labels.apps` | no | Optional `Record<string, string[]>` mapping `app:*` label names to patterns for bootstrap category labelling (`scripts/backlog-hygiene.ts`). A pattern with `/` or a glob character matches path-like tokens (backticked or whitespace-delimited containing `/`) in title and body via `Bun.Glob`; any other pattern is a case-insensitive whole-word match on the title. First matching label wins; existing `app:*` labels are never replaced; absent skips the app pass; wrong type throws with the key path |
| `scope_milestone` | no | Milestone **title** (not number). When set, only issues in this milestone are in campaign scope |
| `scope_labels` | no | When set, issue must have **all** listed labels (AND). Empty array treated as unset |
| `audit_scope_labels` | no | Labels whose issues bypass `scope_milestone` and `scope_labels` at ingest (default `["audit"]`; `[]` turns the bypass off). An ingested audit issue carries `kind: "audit"` in `queue.json`; claim labels (`in-progress:*`, `agent:*`) still apply. A non-array or non-string entry throws `audit_scope_labels must be a string array` |
| `docs_governance` | no | Nested object for the companion-file, docs-impact-routing, and write-governance features: the one key `enabled`, which turns all three on together; absent block = current behavior preserved (see the row below) |
| `docs_governance.enabled` | no | Emergency kill switch for the whole `docs_governance` block. **SSOT for the absent-block default (issue #477)** — this flag must resolve to the literal `true` for any dependent feature to run: an absent `docs_governance` block, a present block with `enabled` unset, and an explicit `enabled: false` all resolve to the same inert state (current/pre-feature behavior preserved). The block has no per-field toggles: companion files, docs-impact routing and write governance are always on whenever `enabled` resolves to `true` (§ Retired config keys) — an entirely absent block is never read as `enabled: true`. Every other surface that reads this flag resolves it the same way and references this row rather than restating its own copy of the default (V-DRY-01) — see the contract note below for the full no-op scope and consumer list |
| `roadmap.path` | no | Repo-relative `.md` path of the generated roadmap (e.g. `documentation/plans/roadmap.md`). **No default, and the framework never picks one**: absent = `scripts/roadmap.ts` is a no-op and writes nothing. A path that is absolute, leaves the repo, or is not `.md` throws with the key path. The file carries lifecycle frontmatter (`doc-governance.md`), so the script upserts its row into an existing blackhole-shaped `documentation/INDEX.md` (never creating the index, never touching a consumer-owned shape); it rewrites the roadmap only when the ranking body changed |
| `roadmap.enabled` | no | Switch for the roadmap. **Resolution**: an explicit boolean wins; unset ⇒ follows `docs_governance.enabled` resolving to the literal `true` (SSOT row above), so an absent block is off. A wrong type throws with the key path. Only read when `roadmap.path` is set |
| `kaizen` | no | Nested object gating the kaizen improvement-hunt loop (ADR-006): `enabled`, `kinds`, `trigger`, `loop_interval`, `min_priority`, `max_issues_per_wave`, `max_waves`; absent block = current behavior preserved (hunting is opt-in, see contract note below) |
| `kaizen.enabled` | no | Kill switch for the whole `kaizen` block (default `false` — hunting is opt-in, unlike `docs_governance` which defaults `true`); when `false`, hunt dispatch never fires regardless of sub-field values |
| `kaizen.kinds` | no | Array of hunt territory kinds to scan (default `["quickwins", "best-practices", "coverage", "refactor", "bug", "retrospective", "parity", "ux-coherence", "docs", "backlog", "ci", "deps", "perf"]`); `retrospective`, `parity`, `ux-coherence`, `docs`, `backlog`, `ci`, `deps`, and `perf` are all included by default whenever `kaizen.enabled: true` |
| `kaizen.trigger` | no | `on-empty` \| `every-n-loops` \| `manual` (default `on-empty`) — when the Phase-5 loop dispatches a hunt wave |
| `kaizen.loop_interval` | no | Number of Phase-5 loop iterations between hunt waves when `trigger: every-n-loops` (default `5`) |
| `kaizen.min_priority` | no | Minimum `Priority = Gain * (11 - Effort)` a finding must clear to be filed as an issue (default `30`, matching the `V-PARETO-02` Priority formula SSOT); may only be **raised** above `30`, never lowered below the `V-PARETO-02` threshold |
| `kaizen.max_issues_per_wave` | no | Cap on issues filed per hunt wave (default `10`) — exceeding it is `V-HUNT-02` (WARN) |
| `kaizen.max_waves` | no | Cap on total hunt waves per kind before it is marked exhausted (default `6`) |
| `incident_mode` | no | Nested object gating the campaign-wide incident posture (`orchestrator-runtime.md` § Incident Mode): `enabled`, `parallel_max_override`; absent block = current behavior preserved (incident mode is a rare, deliberately-armed emergency posture, opt-in like `kaizen`, see contract note below). While incident mode is armed, Continuous Discovery of Improvements (`phase-loop.md`) is paused — that pause is hardcoded, not a config key. |
| `incident_mode.enabled` | no | Kill switch for the whole `incident_mode` block (default `false` — armed manually by a human/coordinator, unlike `docs_governance` which defaults `true`); when `false`, incident-mode dispatch behavior never fires regardless of sub-field values |
| `incident_mode.parallel_max_override` | no | `parallel_max` value enforced while incident mode is active (default `1`), regardless of `config.json.parallel_max` |
| `experiment` | no | Nested object for **opt-in** campaign experiments that do not change default behavior when absent (`documentation/runbooks/orchestrator-fresh-session-experiment.md`); absent block = inert |
| `experiment.fresh_session_every_turns` | no | Integer in `[100, 150]` — when set, the orchestrator checkpoints to `.blackhole/` and ends after that many **orchestrator turns in the current session**, then the coordinator starts a **fresh orchestrator session** that resumes from checkpoint state. **Resolution**: absent, `null`, or invalid ⇒ inert (current long-session behavior preserved). Adoption after A/B measurement is owner-gated (issue #1916) |
| `autonomy` | no | Nested object configuring the always-active autonomous thinking-route features (ADR-010, ADR-014): `confidence_threshold`, `design_dominance_delta`, `design_autonomy`, `never_bypass`; absent block = sub-field defaults apply, see contract note below |
| `autonomy.confidence_threshold` | no | Composite confidence score (0–100) a route/design decision must clear to proceed autonomously (default `80`); see [confidence-gates.md](confidence-gates.md) for the 5-dimension kernel and two-band mapping |
| `autonomy.design_dominance_delta` | no | Minimum point spread between the top-scored design alternative and the runner-up required for autonomous design promotion (default `30`); see [confidence-gates.md](confidence-gates.md) |
| `autonomy.design_autonomy` | no | Gates the autonomous design tier — blind-critic scoring, `design-aggregate.ts` verdict, and in-PR ADR promotion (default `true`); when `false`, design decisions always route to human ADR review |
| `autonomy.never_bypass` | no | Array of categorical triggers that always force human escalation regardless of confidence score (default `["destructive", "credentials", "epic-go-no-go"]`); see [confidence-gates.md](confidence-gates.md) |
| `autonomy.mode` | no | Campaign-wide autonomy posture override (e.g. `full` — agent decides design approvals, split sign-offs, plan waivers, and BLOCK remedies without a human gate); absent = per-sub-field `autonomy.*` defaults apply |
| `autonomy.scope` | no | Human-readable description of what the autonomy grant covers for this campaign |
| `decisions.mode` | no | Decision parking (`decision-parking.md`, ADR-059): `park` ⇒ every owner question the campaign raises is parked in `pending-decisions.json` and asked in one round when the owner runs `/blackhole decide`; `ask` ⇒ every gate asks as it comes. The interactive launch gate and the decide round ask directly either way. **Resolution**: absent, or any value other than `"ask"` (default) ⇒ `park`; a retired `sleep_mode` block is never read |
| `decisions.resolve` | no | `recommended` \| `ask-user` (default). `recommended` (the mode of autonomous runs): every owner question that is not owner-gated takes its recommended option at once (`askOrPark()` returns `recommended`; the orchestrator records it with `campaign-record.ts decision` and parks nothing). **Owner gates stay blocking in every mode**: a question about a merge, migration, secret, prod change, release, deletion or a PR held by `decisions.owner_gate` is asked with `campaign-record.ts ask --owner-gated` and follows `decisions.mode` only. **Resolution**: absent or any value other than `"recommended"` ⇒ `ask-user` |
| `display_targets` | no | Array of viewport widths in px (e.g. `[412, 700, 2560]`) to capture visual evidence at for UI-affecting PRs (ADR-018); leave unset or empty (default) ⇒ both the implementer's capture step and the reviewer's Visual Evidence Audit are no-ops. Escape hatch: set a non-empty array to arm visual evidence. |
| `decisions.owner_gate` | no | The consumer repo's owner gate on PRs, `{pending_label, approved_label, gate_workflow?}` (the labels non-empty strings; optional `gate_workflow` names the workflow whose run gates a merge, e.g. `pr-fast-gate`, and `scripts/pr-readiness.ts` requires it): a PR carrying `pending_label` and not `approved_label` waits on the owner, and the decide round asks it as an Approve / Hold card (`decision-parking.md` § Decide round). On **Approve** the orchestrator adds `approved_label` on the current head; whether an approval is still current is the consumer's merge gate to judge, and `scripts/pr-readiness.ts` reports it as `owner_approved_fresh`. **Resolution**: absent ⇒ inert: no forge read, and `decide` says nothing about gated PRs; present but missing either label ⇒ `decide` names it unusable on its Decisions line (`owner-gated PRs unchecked — forge unavailable (…)`), as it does a failed forge read (sub-keys: pending_label, approved_label, gate_workflow) |
| `merge_mode` | **yes at bootstrap** | `"immediate"` \| `"gated-batch"` (ADR-005) \| `"leave-open"` (ADR-006) — **no default** (ruling R-002, `documentation/reference/product-principles.md`): an absent or invalid value is a bootstrap-blocking condition, not a silent fallback; see the contract note below. `immediate`: each **low-risk** green campaign PR squash-merges as soon as it reaches LGTM; any other PR stays open with `needs-chef` (`merge-risk.md`). `gated-batch` waits for all in-scope PRs (per `scope_milestone`/`scope_labels`) to reach LGTM, then merges one low-risk PR at a time in `merge_after` dependency order; high-risk siblings still get `needs-chef`. `leave-open`: blackhole never merges — every PR is driven to LGTM and left open for human review/merge; an LGTM'd open PR counts as *delivered* for campaign-complete purposes; `merged_by: blackhole` is never set for these issues; `fixed-in-pr` ledger rows stay `fixed-in-pr` until the human merge is later observed by a sync; high-risk green PRs still receive `needs-chef`; see `phase-loop.md` § Merge protocol and `merge-gate.md` |
| `merge_ready.required_checks` | no | Array of exact check names (a check-run `name` or commit-status `context`, e.g. `ci-main / ci-report (pull_request)`) that must have run and succeeded before CI counts green (`scripts/ci-verdict.ts` reads it via `--config`; `--required` overrides it). **Resolution**: absent or empty ⇒ fail closed: any SKIPPED gating check makes the verdict `pending`, naming this key; a wrong type is a usage error (exit 2) |
| `merge_ready.ignored_checks` | no | Array of case-insensitive regular expressions; a check whose name matches never gates the merge or CI diagnosis and is listed as `ignored` (default `[]`, nothing ignored). Use it for checks the repo expects to fail, e.g. `["^Vercel"]` for preview deploys. A non-array or an invalid pattern fails the verdict closed |
| `status_page` | no | Nested object for the campaign status page (`status-page.md`). **Resolution**: absent block or key ⇒ `enabled: true` |
| `status_page.streams` | no | How issues map to the page's workstreams. **Resolution**: absent ⇒ one stream, `All work`. `from`: `label` (a label `<label_prefix><name>`, prefix default `stream:`), `milestone` (the queue entry's milestone) or `epic` (the title of the entry's `epic_parent`); `overrides`: issue or PR number → stream name, wins over `from`; `default`: the stream of an item `from` cannot place (sub-keys: from, overrides, default, label_prefix) |
| `status_page.links` | no | Extra quick links on the page, `[{label, url}]`; only http(s) URLs are shown. The forge's PR, issue and CI pages are added without configuration |
| `campaign_scope.entries` | no | The campaign scope in words, shown at the top of the status page. Written only by `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope` (the launch configuration gate and every owner scope change, `status-page.md` § What the orchestrator records). Each entry: `kind` (`in` \| `parked` \| `deferred` \| `blocked_upstream` \| `out`), `text`, `set_at` (`YYYY-MM-DD`), optional `reason`, optional `refs` (issue or PR numbers: a non-`in` entry naming one moves its card to parked, or blocked for `blocked_upstream`), optional `filter` (the gate's description of the issue filter). Independent of `scope_milestone`/`scope_labels`, which still decide what is ingested. **Resolution**: absent ⇒ the page and `--db-batch` show the issue filter (`all open issues` when none is set), nothing else changes |
| `status_page.enabled` | no | When `true` (default), the page is regenerated (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch` on Claude Code, `--html` elsewhere) at campaign start, every checkpoint write and on `status`, then published to the harness's one view (Claude Code artifact, Cursor canvas `Blackhole status`, or the local file); when `false`, none of that runs and the text dashboard is unchanged |
| `wave_scheduling` | no | Nested object recording campaign-specific wave-scheduling policy and owner-granted exceptions. **Resolution**: absent block ⇒ default orchestrator scheduling (no hot-file cap, no batched-checks exception) |
| `wave_scheduling.shard_by_touch_path` | no | When `true`, shard parallel workers by declared touch-path overlap to reduce merge/rebase collisions on shared files |
| `wave_scheduling.hot_files_max_one_per_wave` | no | Array of repo-relative paths that may have at most one in-flight worker per wave (hot-file lock) |
| `wave_scheduling.rationale` | no | Human-readable rationale for the `wave_scheduling` settings (audit trail for owner decisions) |
| `wave_scheduling.batched_checks_pr` | no | Owner-granted exception allowing one PR to implement several `scripts/checks/*.check.ts` modules together |
| `wave_scheduling.batched_checks_pr.allowed` | no | When `true`, the batched-checks PR exception is active for this campaign |
| `wave_scheduling.batched_checks_pr.rule` | no | Normative rule text describing what the batched-checks exception permits |
| `wave_scheduling.batched_checks_pr.rationale` | no | Human-readable rationale for granting the batched-checks exception |
| `wave_scheduling.pr_sizing` | no | Nested object configuring how issues group into pull requests (`readPrSizing`, `scripts/lib/pr-sizing.ts`). **Resolution**: absent block ⇒ declared mode `issue` (one issue, one PR). A wrong type or an unknown key under `pr_sizing`, `weights` or `size_loc` is refused with the full key path (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`, `D-PRSIZING-01`) |
| `wave_scheduling.pr_sizing.mode` | no | `issue` \| `milestone`. **Resolution**: block absent ⇒ declared `issue`; block present with `mode` omitted ⇒ declared `milestone`. The **effective** mode is `milestone` only when all hold: the declared mode is `milestone`, `consumer_gate_ready` is `true`, and `ac_tag_pattern` is a string that compiles as a `RegExp`; otherwise the effective mode is `issue` and `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts` names each unmet condition. Setting `issue` is the rollback |
| `wave_scheduling.pr_sizing.consumer_gate_ready` | no | The consumer attests its CI runs an affected-test lane for a multi-issue PR (default `false`); a plugin cannot inspect the consumer's CI, so this is declared, not detected. Full contract: `documentation/runbooks/pr-sizing-consumer-gate.md` (monorepo [CorentinLumineau/monorepo#6110](https://github.com/CorentinLumineau/monorepo/issues/6110)) |
| `wave_scheduling.pr_sizing.batch_verify` | no | Owner opt-in to batched verification at the merge gate (default `false`): with `batch_gate_allows` also `true` and two or more PRs merge-ready together, the consumer verification runs once on a throwaway integration of the batch (`merge-gate.md` § 9). Independent of `mode` |
| `wave_scheduling.pr_sizing.batch_gate_allows` | no | The consumer attests its gate tolerates a combined run of several PRs (default `false`); declared, not detected, like `consumer_gate_ready`. Batching needs both keys `true`; either absent or `false` leaves per-PR verification unchanged |
| `wave_scheduling.pr_sizing.max_loc` | no | Positive integer; most changed lines one grouped PR may plan for (default `600`); `wave-plan.ts check` R6 refuses a multi-member unit whose size labels sum past it at the implement step, never a single-issue unit, whose labels are an estimate |
| `wave_scheduling.pr_sizing.max_files` | no | Positive integer; most files one grouped PR may touch (default `12`); read by R6 and `plan-quality-gate.ts --budget` against the plan's Touch-Paths |
| `wave_scheduling.pr_sizing.max_issues` | no | Positive integer; most issues one grouped PR may close (default `5`); read by R6 |
| `wave_scheduling.pr_sizing.max_criteria` | no | Positive integer; most acceptance criteria one grouped PR may carry (default `12`); read by R6 as the summed `ac_count` of a multi-member unit and, with `--budget`, as the plan's task count |
| `wave_scheduling.pr_sizing.max_domains` | no | Positive integer; most distinct code domains one grouped PR may span (default `3`); read by R6 and `--budget` as the distinct first path segments of the plan's Touch-Paths, `documentation` excluded |
| `wave_scheduling.pr_sizing.join_threshold` | no | Positive integer; pairwise affinity score at or above which two issues may share a PR (default `40`) |
| `wave_scheduling.pr_sizing.mean_threshold` | no | Positive integer; mean pairwise affinity a whole group must reach (default `25`) |
| `wave_scheduling.pr_sizing.weights` | no | Affinity weight per signal, each a non-negative integer; a key left out keeps its default (sub-keys: milestone_plan, root_cause, epic, touch_paths, forge_milestone, depends_on, area_label, task_type) |
| `wave_scheduling.pr_sizing.size_loc` | no | Changed-line estimate per size label, each a positive integer; a key left out keeps its default (sub-keys: xs, s, m, l, xl); R6 sums them per unit |
| `wave_scheduling.pr_sizing.ac_tag_pattern` | no | The consumer's acceptance-criterion test tag convention as a `RegExp` source string, or `null` (default). It must compile; unset keeps the effective mode at `issue` |
| `wave_scheduling.pr_sizing.gate_tiers` | no | Array of test-tier names the consumer's gate runs for a grouped PR, or `null` (default) |
| `resource_policy` | no | Nested object recording campaign-specific resource/fan-out overrides and mitigations. **Resolution**: absent block ⇒ default resource posture |
| `resource_policy.fan_out_override` | no | Freeform note when `parallel_max` exceeds a documented workstation cap and the owner has accepted the risk |
| `resource_policy.mitigations` | no | Array of mitigations applied alongside a fan-out override (e.g. test-lock serialization, memory watchdog, scoped searches) |
| `resource_policy.testlock_carveout` | no | Owner-granted exception allowing this repo's `build`/`verify`/`test` to run without the global `with-test-lock` wrapper |
| `resource_policy.testlock_carveout.allowed` | no | When `true`, the test-lock carveout is active for this repo/campaign |
| `resource_policy.testlock_carveout.scope` | no | Human-readable scope of the carveout (which repos/commands it covers) |
| `resource_policy.testlock_carveout.rationale` | no | Human-readable rationale for granting the test-lock carveout |
| `resource_policy.testlock_carveout.conditions` | no | Array of conditions workers must honor while the carveout is active (e.g. memory self-gate, serial heavy commands) |
| `resource_policy.gate` | no | Thresholds for `scripts/resource-gate.ts`, the host check run before each test/build-bearing batch. **Resolution**: absent block or key ⇒ the defaults below |
| `resource_policy.gate.defer_below_mem_mb` | no | MemAvailable (MB) below which the batch is deferred to a later turn (default `2500`) |
| `resource_policy.gate.full_above_mem_mb` | no | MemAvailable (MB) at or above which the full batch may spawn; between the two the batch is cut to one (default `3500`) |
| `resource_policy.gate.defer_above_load_ratio` | no | 1-minute load ÷ core count above which the batch is deferred (default `2.0`) |
| `resource_policy.gate.full_below_load_ratio` | no | Load ratio at or below which the full batch may spawn; above it the batch is cut to one (default `1.0`) |
| `resource_policy.gate.defer_above_dstate` | no | Count of uninterruptible-sleep (D-state) processes above which the batch is deferred, whatever the load (default `10`) |
| `resource_policy.pace` | no | Thresholds for `scripts/pace-gate.ts`, the usage-pace check run beside `resource_policy.gate` before each spawn round. **Resolution**: absent block or key ⇒ the defaults below; absent or stale cache ⇒ `unavailable` (gate not applied, reason logged) |
| `resource_policy.pace.cache_path` | no | File holding Claude Code's statusline stdin payload, whose `rate_limits` the gate reads (default `$CLAUDE_CONFIG_DIR/cache/rate-limits.json`, else `~/.claude/cache/rate-limits.json`). A statusline command fills it and still prints its own status text, e.g. `input=$(cat); mkdir -p ~/.claude/cache; printf '%s' "$input" > ~/.claude/cache/rate-limits.json.tmp && mv ~/.claude/cache/rate-limits.json.tmp ~/.claude/cache/rate-limits.json; echo "<your status line>"`; `rate_limits` is present only for Pro/Max subscribers, after the session's first response |
| `resource_policy.pace.baseline_path` | no | File where the gate records `seven_day` usage at the start of the current day and five-hour session (default `pace-baseline.json` beside `cache_path` on Claude or an unknown host, beside `config.json` on every other host). `pace-gate.ts --catchup` (passed by catchup) skips this check, whatever `usage_budget.weekly.target_at_reset` says, and then reads and writes no baseline. A day or session that has spent its share of the weekly allowance left when it began (remaining ÷ remaining days, remaining ÷ remaining sessions) forces `STOP-NEW` even when the weekly total looks fine. A missing or corrupt file is replaced and that run's reasons say `compartments unavailable` |
| `resource_policy.pace.max_age_seconds` | no | Cache older than this many seconds is treated as `unavailable` (default `600`) |
| `resource_policy.pace.stop_pct` | no | `used_percentage` at or above which either window forces `STOP-NEW` (default `95`) |
| `resource_policy.pace.throttle_pct` | no | Five-hour `used_percentage` at or above which the round is capped at one worker (default `80`) |
| `resource_policy.pace.throttle_ratio` | no | Seven-day pace (used share ÷ elapsed share) above which the round is capped at one worker (default `1.2`) |
| `resource_policy.pace.scale_up_ratio` | no | Seven-day pace below which one more worker is allowed, up to `parallel_max` (default `0.7`) |
| `resource_policy.gh_budget` | no | Thresholds for `scripts/gh-budget.ts`, the GitHub REST rate-limit verdict (`ok`, `back-off`, `stop`) read from the free `gh api rate_limit` call. **Resolution**: absent block or key ⇒ the defaults below; a wrong type or range throws with the key path; a `gh` error or unreadable output ⇒ `unavailable`, never `ok`; a consumer `scripts/gh-budget.sh` takes precedence over the `gh` call, is called with `--json` (a bare call when that prints no JSON verdict line), and its stdout verdict is honoured whatever its exit code (0, 3 or 1); only a run with no verdict line is `unavailable`; a consumer call still running after 30 seconds is killed and counts as a failed attempt, so its `unavailable` reason names the timeout |
| `resource_policy.gh_budget.back_off_pct` | no | Remaining share of the REST core limit below which the verdict is `back-off` (default `30`; number in (0, 100]) |
| `resource_policy.gh_budget.stop_pct` | no | Remaining share below which the verdict is `stop` (default `10`; must be less than `back_off_pct`) |
| `usage_budget.enabled` | no | Master switch for `scripts/usage-budget.ts`, the usage-aware pacing gate (default `false`; `false` ⇒ verdict `unavailable`, `workers` = `parallel_max`, campaigns unchanged). **Resolution**: absent block or key ⇒ the defaults in this block; a wrong type throws with the key path |
| `usage_budget.windows` | no | Which rate-limit windows the gate reads (default `null` = auto-detect: the windows present in the usage reading, so a plan whose reading carries no `five_hour` window gates on the weekly window alone with no config; a non-empty list of `five_hour`, `seven_day` keeps only those). Read through `scripts/lib/usage-source.ts` and by `usage-budget.ts --usage`. **Resolution**: absent or `null` ⇒ auto-detect; any other value that is not a non-empty list of those names throws with the key path |
| `usage_budget.five_hour.no_spawn_at` | no | 5-hour `used_percentage` at or above which no new worker spawns, in-flight workers finish (default `85`; must be `>` 0 and `<` `stop_workers_at`) |
| `usage_budget.five_hour.stop_workers_at` | no | 5-hour `used_percentage` at or above which workers stop and the campaign waits for the window reset (default `90`; `<= 100`). Also the ceiling `workers` is sized against |
| `usage_budget.weekly.no_new_starts_at` | no | Weekly (`seven_day`) `used_percentage` at or above which no new chain starts, in-flight chains finish (default `78`, or `target_at_reset` when that is set; must be `>` 0 and `<` `stop_campaign_at`, or with a target `>=` `target_at_reset` and `<=` `stop_campaign_at`). With a target, crossing it is `PACE-WAIT` until the weekly reset instead of `NO-NEW-STARTS` |
| `usage_budget.weekly.stop_campaign_at` | no | Weekly `used_percentage` at or above which the campaign drains and stops (default `80`, or `target_at_reset` when that is set; `<= 100`; with a target an explicit value below it is rejected) |
| `usage_budget.weekly.target_at_reset` | no | Weekly `used_percentage` to land on exactly at the weekly reset (default `null` = no weekly pacing, an explicit `null` is the same as absent; number in (0, 100]). When set, workers = min(5-hour fit, weekly fit), weekly fit = `floor((headroom per hour to the target - orchestrator weekly rate) / worker weekly rate)` with the hours to the reset floored at 15 minutes; a weekly fit below 1 is `PACE-WAIT` with `wake_at` = when one worker fits again. Without a `five_hour` window the weekly fit alone sizes the round; with no target either, the weekly lines gate and `parallel_max` caps the round |
| `usage_budget.rates.orchestrator_pct_per_hour` | no | Calibrated 5-hour percentage points per hour the orchestrator session itself burns (default `6`; `> 0`) |
| `usage_budget.rates.worker_pct_per_hour` | no | Calibrated 5-hour percentage points per hour one worker burns (default `7`; `> 0`) |
| `usage_budget.rates.orchestrator_weekly_pct_per_hour` | no | Weekly percentage points per hour the orchestrator burns, used by `target_at_reset` pacing; a valid measured rate wins over it (default `0.1`; `> 0`). The default is a starting point, to be replaced by probe calibration (#1201) |
| `usage_budget.rates.worker_weekly_pct_per_hour` | no | Weekly percentage points per hour one worker burns, used by `target_at_reset` pacing; a valid measured rate wins over it (default `0.15`; `> 0`). The default is a starting point, to be replaced by probe calibration (#1201) |
| `usage_budget.coordination.role` | no | `solo`, `manager` or `peer`: how this session shares one budget with others (default `solo`) |
| `usage_budget.coordination.manager_session` | no | Session that grants worker slots; required non-empty when `role` is `peer` (default `null`) |
| `usage_budget.coordination.peer_floor` | no | Worker slots a peer may always use without a grant (default `1`; integer `>= 0`) |
| `release` | no | Optional nested object declaring this repo's release model (ADR-072). Sub-key: `version_bump`. **Resolution**: absent block or key ⇒ `at-cut`; a wrong type or unknown value throws with the key path (`readVersionBump`, `scripts/lib/version-bump-model.ts`; `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts` reports it as `D-RELEASE-01`) |
| `release.version_bump` | no | `per-pr` \| `at-cut` (default `at-cut`): who bumps the repo's `version`. `per-pr`: every PR carries its own bump, the hot-file conflict rule keeps `max(target, child)` bumped above the target's (`merge-conflict-protocol.md` § Hot files), and `merge-risk` treats a version change as routine. `at-cut`: only the release cut bumps, so the plugin never authors a version bump, the conflict rule keeps the target's `version`, and `merge-risk` holds a PR that changes a `version` as `release-tag` (`merge-risk.md`) |
| `ci_capacity` | no | Optional lowering of the worker count from the consumer's own CI runner capacity, read by `scripts/ci-capacity-read.ts` and judged by `usage-budget.ts --ci-capacity`; off by default. **Resolution**: absent block or key ⇒ the defaults below; a wrong type throws with the key path (sub-keys: enabled, lanes, queue_allowance) |
| `ci_capacity.enabled` | no | Master switch for the forge reader (default `false`; `false` ⇒ it prints nothing and the worker count is the token budget's) |
| `ci_capacity.lanes` | no | Runner labels the consumer's PR gate needs (default `[]`; an empty list reads nothing). A runner or queued job counts when it carries any of them; no label is assumed by the plugin |
| `ci_capacity.queue_allowance` | no | Backlog beyond idle runners tolerated before workers are lowered, and the workers allowed once every runner in the lanes is busy (default `1`; integer `>= 0`) |
| `claim_labels` | no | Contract claim labels the campaign adds to an issue at implementer dispatch (`scripts/claim-labels.ts`) and releases on `stop` and on a drained queue, for issues with no open PR in flight (for example `["in-progress:claude"]`; default `[]` = off, in which case dispatch claims `issue_labels.campaign` instead; `scripts/release-claims.ts` reads this key only, so the campaign label is never released). **Resolution**: absent key ⇒ the default; a wrong type throws with the key path |
| `catchup` | no | Pacing preset of `/blackhole catchup` mode (ADR-054): the keys below. Never read by `run`. **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.weekly_target_pct` | no | Share of the weekly allowance the catchup weekly line reaches at the reset; the line grows linearly over all 168 h of the week and the rest is the owner's reserve (default `90`; number in (0, 100]); independent of `usage_budget.weekly.target_at_reset`. **Resolution**: absent block or key ⇒ the default; a wrong type or range throws with the key path |
| `catchup.five_hour_target_pct` | no | Share of a 5-hour window the catchup 5-hour line reaches at the window's reset, linear from the window start (`resets_at` - 5 h); used only when the usage reading has a `five_hour` window (default `80`; number in (0, 100]). **Resolution**: absent block or key ⇒ the default; a wrong type or range throws with the key path |
| `catchup.five_hour.no_spawn_at` | no | 5-hour `used_percentage` at or above which a catchup spawns no new worker (default `75`; must be `<` `stop_workers_at`). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.five_hour.stop_workers_at` | no | 5-hour `used_percentage` at or above which a catchup stops its workers (default `80`; number in (0, 100]). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.lane` | no | Name of this account's lane, matching `[a-z0-9][a-z0-9._-]*` (default `null` = unset; read by `scripts/claim.ts`, `forge-sync` and the status surfaces). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.claim_lease_hours` | no | Hours a lane claim stays valid (default `24`; number > 0; read by `scripts/claim.ts` and `forge-sync`). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |

**`docs_governance` contract note**: **Resolution**: absent block, absent field, or explicit
`false` ⇒ inert. When the block is absent, or
`docs_governance.enabled` resolves to anything other than the literal `true` (see the SSOT row
above), every dependent feature (reviewer
V-ADA companion-file audit, router `docs_impact` flag, write-governance remedies —
`docs_impact`'s dispatch consumer is `src/references/orchestrator-delegation.md` §
Route-derived dispatch (#177); the reviewer companion-file audit's consumer is
`reviewer.md` § Companion-File Audit (above); write-governance's consumers are
`implementer.md`/`planner.md` (above)) MUST be a no-op and current behavior is
preserved exactly. Any future issue that wires a dependent feature must check this flag
before acting. When the flag is `true`, all three features are on: none has a switch of its own, and
the docs-governance V-code severities are the table defaults (§ Retired config keys).

**`kaizen` contract note**: **Resolution**: absent block, or `kaizen.enabled` explicitly `false`
⇒ inert. When the block is absent, or `kaizen.enabled` is
`false`, the kaizen improvement-hunt loop (ADR-006) MUST be a no-op and
current behavior is preserved exactly — no hunt wave dispatches, no hunter
agent spawns, `hunt_state` is never written. `kaizen.min_priority` may only be
**raised** above its default of `30`, never lowered below the `V-PARETO-02` threshold. This is the same obligation `docs_governance.enabled`
already imposes on its feature.

**`incident_mode` contract note**: **Resolution**: absent block, or `incident_mode.enabled`
explicitly `false` ⇒ inert. When the block is absent, or
`incident_mode.enabled` is `false`, the incident-mode posture (`orchestrator-runtime.md` §
Incident Mode) MUST be a no-op and current behavior is preserved exactly — no
`parallel_max` override, no strict `migration_slot` enforcement beyond the
existing baseline rule, no pausing of `phase-loop.md` § Continuous Discovery of
Improvements. This is the same obligation `docs_governance.enabled` and
`kaizen.enabled` already impose on their respective features.

**`experiment` contract note**: **Resolution**: absent block, or `experiment.fresh_session_every_turns`
absent/`null`/invalid ⇒ inert. When inert, `scripts/fresh-session-experiment.ts` MUST NOT request a
session handoff and no `experiment-fresh-session.json` state is required. When armed, the orchestrator
MUST run the turn-end hook in `orchestrator-runtime.md` § Fresh-session experiment and the coordinator
MUST spawn a new orchestrator session on exit code `10` from `--turn-end` — same checkpoint SSOT as
compaction recovery (`checkpoint-protocol.md`), not a campaign stop. **No default change**: production
campaigns leave this unset until the owner adopts after the comparison table in
`documentation/runbooks/orchestrator-fresh-session-experiment.md`.

**`autonomy` contract note**: **Resolution**: never inert as a whole (ADR-014) — absent block or
an unset sub-field falls back to that sub-field's own default; there is no master off switch.
Autonomy is unconditionally active — there is no master
switch and no "off" state for the block as a whole. The confidence-gate kernel
([confidence-gates.md](confidence-gates.md)) always runs its composite math. When the block is
absent, or an individual sub-field is unset, that sub-field's own default applies
(`confidence_threshold: 80`, `design_dominance_delta: 30`, `design_autonomy: true`,
`never_bypass: ["destructive", "credentials", "epic-go-no-go"]`) — `design_autonomy` gates only
the design tier's *dispatch*, never the kernel itself. Analyze routing is always on and brainstorm
routing is always off (§ Retired config keys).

**`merge_mode` contract note**: **Resolution**: no default (ruling R-002) — absent or invalid ⇒
bootstrap-blocking, never a silent fallback. This is the one field that deliberately breaks the
"absent block/field = current behavior preserved" pattern every contract note above follows —
`merge_mode` has **no default** (ruling R-002, `documentation/reference/product-principles.md`).
An absent or invalid value is a bootstrap-blocking condition: `coordinator.md` § Bootstrap
preflight's trigger-condition list treats it as a fourth condition forcing the full campaign
launch configuration gate, and `renderConfigSummary` (`scripts/lib/campaign-status/dashboard.ts`)
renders an explicit `unset (bootstrap-blocking)` sentinel rather than silently reporting
`"immediate"`. Once set, `immediate`/`gated-batch`/`leave-open` semantics are exactly as
described in the field table row above — this note governs only what happens when the field is
missing, not the three values' runtime behavior.

Stacking is the only behavior: no key controls it (`queue-dag.md` Step 3b). `merge_mode` picks
only when a parent PR merges and what its stacked children wait for (`merge-gate.md` § 7); under
`leave-open`, "delivered" is not "merged", so an LGTM'd open PR does not clear an overlap and the
overlapping issue stays stacked on it.

**`display_targets` contract note**: **Resolution**: absent or empty array ⇒ inert (visual
evidence gate is a no-op end to end). When the array is absent or empty, the visual evidence
gate (ADR-018) is a no-op end to end — the implementer's Visual Evidence Capture step never
runs and the reviewer's Visual Evidence Audit never fires, and current behavior is preserved
exactly. This is the same discipline `docs_governance`/`kaizen`/`incident_mode` already impose
on their own features above.

**Scope filter composition** (both fields optional — unset means no filter on that axis):

| `scope_milestone` | `scope_labels` | Effective filter |
|-------------------|----------------|------------------|
| unset | unset | All open issues (default) |
| set | unset | Milestone match only |
| unset | set | All labels present |
| set | set | Milestone match **AND** all labels present |

An issue carrying a label of `audit_scope_labels` (default `audit`) is in scope whatever the two fields say; `audit_scope_labels: []` removes that exception.

`issue_labels.campaign` is independent of `scope_labels` — scope labels are additive
filters for ingest/completion, not auto-merged into scope unless listed in `scope_labels`.

Runtime state files (gitignored in consumer repos):

| File | Purpose |
|------|---------|
| `queue.json` | Issue DAG and scheduling |
| `findings-ledger.json` | V-code findings SSOT |
| `plans/<issue>.md` | Implementation plans |
| `campaign-checkpoint.md` | Resume summary (see `checkpoint-protocol.md`) |
| `experiment-fresh-session.json` | Opt-in fresh-session experiment segment log (`scripts/fresh-session-experiment.ts`; written only when `experiment.fresh_session_every_turns` is set) |
| `owner-decisions.json` | The owner's decisions, one dated line each (`status-page.md` § What the orchestrator records) |
| `pending-decisions.json` | Owner questions parked for the decide round, `/blackhole decide` (`decision-parking.md`) |

On first bootstrap, copy template to runtime if missing fields — do not
overwrite existing runtime config without user confirmation.

### Environment Variable Overrides

Every field above is a `.blackhole/config.json` key. The one tunable that deliberately is not:

| Variable | Default | Description |
|----------|---------|--------------|
| `BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION` | `2` | Number of pre-mutation `queue.json` / `findings-ledger.json` snapshots kept per file in `.blackhole/archive/`; older ones are deleted when a new snapshot is taken. Any non-positive-integer value (unset, non-numeric, `0`, negative, fractional) falls back to the default, so at least one snapshot always survives. |

## usage_budget

The `usage_budget` keys above are frozen: later work may add behavior that reads them but does not
rename, remove or retype one. The executive-summary launch gate's Budget row may read
`usage_budget.enabled`, `usage_budget.five_hour.*` and `usage_budget.weekly.*`;
`parallel_max` is the worker ceiling; the `rates` and `coordination` keys are pacing internals.
`usage_budget.weekly.target_at_reset`, `usage_budget.rates.orchestrator_weekly_pct_per_hour` and
`usage_budget.rates.worker_weekly_pct_per_hour` (issue #1200) join the frozen set on the same terms;
the verdict `PACE-WAIT` (drain, wake at `wake_at`, resume) is part of the gate's output contract. The gate is
`scripts/usage-budget.ts`; it sits beside the pace gate (`resource_policy.pace`), which is unchanged.

`usage-budget.ts` also takes an optional CI-capacity reading, `--ci-capacity
'{"idle_runners":n,"queued_jobs":n[,"busy_runners":n][,"queue_allowance":n]}'` or `--ci-capacity-file <path>`.
`busy_runners` and `queue_allowance` are optional fields of the reading; `queue_allowance` (default 1, or the
config's) is the backlog tolerated beyond idle runners. Each queued job beyond idle runners plus the allowance
lowers `workers` by one; with `idle_runners` 0 and `busy_runners` above 0 (every runner busy) `workers` is also
capped at `idle_runners + queue_allowance` before anything queues. Both terms keep at least one worker and never
go above the token-budget count. It fails open: no reading, a flag without a value, both flags together, an
unreadable file or a malformed reading warns on stderr and leaves the count unchanged.

`scripts/ci-capacity-read.ts` produces that reading from the forge when `ci_capacity.enabled` is `true`:
`GET repos/{repo}/actions/runners` (online runners carrying a lane label, split by `busy`), `GET
repos/{repo}/actions/runs?status=queued` and `?status=in_progress` (a running run can still hold queued jobs), and
the jobs of the first ten runs, queued runs first (a queued run past ten counts as one queued job, an in-progress
run past ten counts none). GitHub only; any other forge, a missing `repo`, a forge error or an unexpected payload
prints nothing and a warning, exit 0. The caller supplies the lanes; the plugin assumes no runner layout.

The runner read is repo-level and needs a token with admin rights on the repository: runners registered at
organization level are not counted, and a `403` is no reading (a warning, the worker count unchanged). The reader makes
up to 13 sequential `gh api` calls, so the script bounds the whole read to 60 s itself (`--timeout-ms` overrides it; no
GNU `timeout` needed); a timeout is a warning and no reading, the worker count unchanged.

## catchup

The `catchup` block is read only by `catchup` mode, `scripts/usage-budget.ts --floor`,
`scripts/pace-floor.ts` and the catchup form's Pacing row; it never changes `run`. The invocation
overrides (`--weekly-target`, `--five-hour-target`, `--floor`, `--no-spawn-at`, `--stop-workers-at`, `--lane`) never write it and are gone at the next invocation: the default is always the configured `weekly_target_pct` and `five_hour_target_pct` lines, recomputed fresh. `lane` is also read by
`scripts/claim.ts`, `forge-sync` and the status surfaces. `catchup.pct_per_weekday` and
`catchup.day_end_hour` were removed; a block that still carries either is rejected with an error naming the
replacement.

## Retired config keys

Each key below was an optional toggle whose default was the only value anyone used. It now has one
fixed value for every consumer, defined once in `scripts/lib/config-defaults.ts`. A `config.json`
that still carries one loads and runs: the key is never read and never rejected, whatever its
value or type, and the launch summary lists it by name under Other config
(`src/references/retired-config-keys.json`).

| Retired key | Fixed behavior |
|-------------|----------------|
| `auto_sync` | Forge reconcile always runs at bootstrap and every orchestrator turn |
| `adaptive_routing` | Router-agent routing (ADR-004) is always on for an issue that carries a route |
| `router_confidence_thresholds` (and each sub-key `split`, `design`, `plan_mode`, `security`, `docs`, `brainstorm`, `analysis`, `ui`) | Every route flag needs confidence `70`; below it the flag resolves to its cautious default |
| `backlog_hygiene` (`enabled`, `close_mode`) | Bootstrap hygiene always runs and closes gated candidates itself (`close_mode: auto`) |
| `pareto_max_age_days` | A stored Pareto score is re-scored after `7` days; `--max-age-days` overrides it per run |
| `worker_model_policy`, `worker_effort_policy` | Both `cost-optimized` (`model-routing.md`); there is no `inherit` mode |
| `autonomy.analyze_routing` | A route that needs analysis always dispatches the investigator `analyze` sub-mode |
| `autonomy.brainstorm_routing` | A route that needs brainstorming never dispatches autonomously (terminal-closure pin, ADR-010 D3) |
| `docs_governance.companion_files`, `docs_governance.docs_impact_routing`, `docs_governance.write_governance` | All on whenever `docs_governance.enabled` is `true` |
| `docs_governance.severity_overrides` | None: docs-governance V-code severities are the `blackhole-vcodes.md` table defaults |

Two switches stay config because no single value fits every consumer: `docs_governance.enabled`
(an absent block is off, so writing into a consumer's `documentation/` tree is opt-in) and
`usage_budget.enabled` (pacing campaigns turn it on).

## Status page coverage

Every top-level block registered in the field table above names the status page dataset that
shows it (`STATUS_DATASET_IDS`, `scripts/lib/campaign-status/data.ts`), and for the `config`,
`run` and `budget` datasets the rows (comma-separated); or `none` with the reason the page leaves
it out. A sub-block another panel shows (`usage_budget.coordination`) adds a row of its own. A PR that adds a block
adds its row here, and a new panel bumps the template's `bh-template-version`
(`status-page.md` § Refresh procedure). `bun run verify` fails (`V-CONFIG-03`,
`scripts/checks/status-coverage.check.ts`) on a block with no row, a dataset the plugin does not
write or no template panel draws, a row the dataset does not emit, or `none` without a reason.

The `Launch summary` column holds the same promise for the launch gate (`launch-gate.md` § The
summary): each top-level block names every launch summary row whose `LAUNCH_ROW_CLAIMS`
(`scripts/lib/campaign-status/launch-config-rows.ts`) cover it, or `Other config` when no row does;
a sub-block may use `—`. `V-CONFIG-03` also fails on an empty cell, a label that is no launch
summary row, a row that does not claim the block, `Other config` on a claimed block, or a claim the
cell leaves out.

| Block | Status page | Row | Reason | Launch summary |
|-------|-------------|-----|--------|----------------|
| `repo` | `links` | — | The quick links (open PRs, issues, CI runs) are built from it | Scope |
| `target_branch` | none | — | The merge target; every PR card already links its PR on the forge | Other config |
| `forge` | `links` | — | Picks the forge the quick links point at | Other config |
| `parallel_max` | `config` | Concurrency | | Budget |
| `claim_labels` | none | — | Contract labels claimed at implementer dispatch (`scripts/claim-labels.ts`) and released on stop; the stop report lists them, not the page | Other config |
| `scratchpad_dir` | none | — | Where worktrees live on this machine; nothing the owner acts on | Other config |
| `size_label_prefix` | none | — | Label spelling the sync reads; sizes appear on no panel | Other config |
| `default_touch_paths` | none | — | Per-issue plan scope; each plan carries its own | Other config |
| `touch_paths_by_label` | none | — | Per-label scope the sync stamps at ingest; each plan still carries its own | Other config |
| `issue_labels` | none | — | Label put on issues the run files; the filed issues show on the board | Other config |
| `scope_milestone` | `config` | Issue filter | | Scope |
| `scope_labels` | `config` | Issue filter | | Scope |
| `audit_scope_labels` | none | — | Ingest bypass; nothing the owner acts on | Other config |
| `docs_governance` | `config` | Docs governance | | Kaizen and staging |
| `docs_governance.enabled` | `run` | Doc carry, Docs lifecycle | Doc carry: artifacts promised vs staged vs carried; Docs lifecycle: archivable deprecated docs and open archive task; both `off` when governance is off | Kaizen and staging |
| `kaizen` | `config` | Kaizen | | Kaizen and staging |
| `incident_mode` | `config` | Concurrency | | Other config |
| `experiment` | `config` | Fresh session experiment | | Other config |
| `autonomy` | `config` | Autonomy | | Autonomy |
| `display_targets` | `config` | Verification | | Other config |
| `decisions` | `run` | Decisions | | Decisions |
| `merge_mode` | `config` | Merge mode | | Merge |
| `merge_ready` | none | — | Read by the merge step's CI verdict only; the merge decision it feeds is already shown on the PR cards | Other config |
| `status_page` | `streams` | — | Configures the page itself: its streams and links; `enabled: false` publishes no page | Status page |
| `campaign_scope` | `scope` | — | | Other config |
| `wave_scheduling` | none | — | How a wave is sharded; the board shows what is in flight | Wave scheduling |
| `resource_policy` | `config` | Verification | The test-lock carve-out; the host pace line is on the `--html` Host section | Resource policy |
| `catchup` | none | — | Catchup pacing preset; catchup mode shows the floor on the catchup Pacing row, not on a status panel | Other config |
| `ci_capacity` | none | — | Optional forge runner cap; lowering shows in the usage verdict reasons, not a dedicated panel row | Other config |
| `usage_budget` | `budget` | Workers allowed, Weekly, Weekly target, Pace | Verdict, weekly %, target, pace against the target and reset | Pacing, Peers |
| `usage_budget.coordination` | `run` | Coordination | | Peers |
| `release` | none | — | Declares who bumps the version (`release.version_bump`); read by the conflict rule, the merge-risk hold and the cache-refresh text, and shown on no panel | Other config |
| `roadmap` | `config` | Roadmap | `roadmap.path` writes the generated markdown doc; the same top ranks and held lines appear on the status page and in the launch summary Roadmap row | Roadmap |
<!-- GENERATED by scripts/build.ts from src/references/config-template.md — do not hand-edit -->
