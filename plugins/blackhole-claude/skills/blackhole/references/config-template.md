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
  "docs_governance": { "enabled": true },
  "kaizen": { "enabled": false, "kinds": ["quickwins", "best-practices", "coverage", "refactor", "bug", "retrospective", "parity", "ux-coherence", "docs", "backlog", "ci", "deps", "perf"], "trigger": "on-empty", "max_waves": 6 },
  "incident_mode": { "enabled": false, "parallel_max_override": 1 },
  "autonomy": { "design_autonomy": true }
}
```

Optional blocks, added only when the owner wants them (an issue scope, grouped pull requests); not
part of the file a first bootstrap copies:

```json
{
  "scope_milestone": "v0.4.0",
  "scope_labels": ["blackhole/backlog", "size:m"],
  "wave_scheduling": {
    "pr_sizing": {
      "mode": "milestone", "consumer_gate_ready": false, "batch_verify": false, "batch_gate_allows": false,
      "ac_tag_pattern": null, "gate_tiers": null
    }
  },
  "pipeline": { "ci_mode": "async" }
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `repo` | yes | `owner/name` for the configured forge backend |
| `target_branch` | yes | Merge target (usually `main`) |
| `forge` | no | `github` \| `gitea` \| `gitlab` (v2 — see ADR-027). When unset at bootstrap, infer from `git remote get-url origin`; explicit value always wins. Mismatch between configured `forge` and detected origin host **must** fail bootstrap loudly (never silently fall back to `github` on a non-GitHub origin). Backend CLIs: `gh` (GitHub), `gt` (Gitea's CLI, used as a REST transport; ADR-066), `glab` (GitLab). The CLI follows from `forge`: there is no `forge_cli` key, and an unknown key such as `forge_cli` is ignored. Detection/validation implementation: #682 |
| `decide_publish` | no | `"direct"` opts a tracked-state repo into `campaign-record.ts decision\|park\|resolve` committing the two decision files and pushing them to `target_branch`; refused while HEAD has unpushed commits. Absent (default): the files stay uncommitted in the working tree for the consumer's checkpoint flow. Ignored on `state_store: branch` (`decision-parking.md` § Decide round) |
| `state_store` | no | `"local"` \| `"branch"`: the campaign state store `scripts/run-context.ts` routes to when no `--state-store` flag is passed (the flag wins). Absent (default): derived from the run context, `local` on a persistent disk in a main clone, else `branch` (`run-context.md` § Routing table). Pin `"local"` when a repo keeps campaign state on `target_branch` through checkpoint PRs and runs from linked worktrees, so a stale `blackhole/state` branch is never consulted. Any other value exits 2 naming the key, even when the flag is passed; an unparseable `config.json` prints `warn: config.json unreadable, state_store not applied` and falls back to derivation |
| `parallel_max` | no | The single worker cap (default 4), or the start size when a `scaling` block is set. `run` mode (`usage_budget`) uses this as its ceiling; `catchup` mode autoscales from the pace lines by default (pass `--parallel-max <n>` for a per-invocation cap); `run --unattended` refuses a launch flag that differs from this file (`launch-gate.md` § Headless run). While `incident_mode.enabled` is true, `incident_mode.parallel_max_override` (default 1) replaces it. There is no `usage_budget.max_workers`. |
| `scaling` | no | Auto-scaling of the worker count, off by default. **Resolution**: absent block ⇒ `parallel_max` is the cap; with it, `wave-plan.ts` computes the count every wave (`decideScale`, `scripts/lib/scale.ts`) from `parallel_max` as the start size, up by at most 2 per wave and down at once, and may give free slots to separate parts of one milestone (`queue-dag.md` § Steps 4-5); a wrong type or an unknown key throws with the key path. Contract for other tools: `schemas/scaling.json`, `scripts/scale.ts` |
| `scaling.cap` | no | The most workers ever (default `parallel_max`). A repo starts no new issue past `wave_scheduling.max_open_agent_prs` (6), so a higher cap needs that raised too, or several repos. Usage, a busy host, a CI queue and incident mode still lower the count |
| `scaling.floor` | no | Workers kept through a busy host or CI queue (default `1`). Usage limits, a stop and `scaling.cap` still win |
| `scaling.mb_per_worker` | no | Memory one more worker is assumed to need, counted above 2500 MB available (default `1000`) |
| `scratchpad_dir` | no | Parent dir for git worktrees (`<scratchpad_dir>/wt-<issue>`). Default when unset: `<os tmpdir>/blackhole/<owner>-<name>` from `repo`, one root per repository. Give each repo its own value: `scripts/worktree-path.ts` resolves the path and refuses a `wt-<issue>` another clone owns |
| `size_label_prefix` | no | Label prefix for size tags (default `size:`) |
| `default_touch_paths` | no | Glob patterns for default scope boundary |
| `touch_paths_by_label` | no | Optional `Record<string, string[]>` mapping an issue label to the globs its issues touch, e.g. `{"app:invest": ["apps/invest/**"], "kind/ci": [".github/**", "scripts/**"]}`. At ingest an issue's `touch_paths` is resolved in order: the union of the paths its labels map to; else the repo path tokens found in its title and body; else `default_touch_paths`, so issues in disjoint trees are not held `overlap` by `planWave` while two in one tree still serialise. A label mapped to `[]` contributes nothing, so an issue whose labels all map to `[]` falls through to the path tokens, then `default_touch_paths`. Every sync re-stamps an existing entry's `touch_paths` by that same order only when the stored value equals what its current-text-and-labels stamp, its labels-only stamp, or `default_touch_paths` would produce (so enabling or editing the map re-scopes entries already queued); any other value, such as paths a planner wrote, is kept. Absent = path tokens, else `default_touch_paths`; a non-object or a non-string-array value throws with the key path |
| `issue_labels.campaign` | no | Label applied on runtime `gh issue create` (see `forge-sync.md`); also the dispatch claim label when `claim_labels` is unset (`scripts/claim-labels.ts`). A wrong type throws with the key path |
| `issue_labels.apps` | no | Optional `Record<string, string[]>` mapping `app:*` label names to patterns for bootstrap category labelling (`scripts/backlog-hygiene.ts`). A pattern with `/` or a glob character matches path-like tokens (backticked or whitespace-delimited containing `/`) in title and body via `Bun.Glob`; any other pattern is a case-insensitive whole-word match on the title. First matching label wins; existing `app:*` labels are never replaced; absent skips the app pass; wrong type throws with the key path |
| `scope_milestone` | no | Milestone **title** (not number). When set, only issues in this milestone are in campaign scope |
| `scope_labels` | no | When set, issue must have **all** listed labels (AND). Empty array treated as unset |
| `audit_scope_labels` | no | Labels whose issues bypass `scope_milestone` and `scope_labels` at ingest (default `["audit"]`; `[]` turns the bypass off). An ingested audit issue carries `kind: "audit"` in `queue.json`; claim labels (`in-progress:*`, `agent:*`) still apply. A non-array or non-string entry throws `audit_scope_labels must be a string array` |
| `trusted_authors` | no | Forge logins whose issues become work although the forge calls them neither owner, member nor collaborator: the bots a repo uses, spelled as the forge does, e.g. `["renovate[bot]"]` (default `[]`; case does not matter). An issue of any other author waits for the owner (`trusted-authors.md`). A listed author may file issues but decides nothing. Anything but an array of logins stops the sync |
| `docs_governance` | no | Nested object for the companion-file, docs-impact-routing, and write-governance features: the one key `enabled`, which switches all three together; absent block = on (see the row below) |
| `docs_governance.enabled` | no | Switch for the whole `docs_governance` block (default `true`). **SSOT for the absent-block default**: an absent `docs_governance` block and a present block with `enabled` unset resolve to `true`; an explicit `false`, or a value that is not a boolean, resolves to `false` and every dependent feature is a no-op. The block has no per-field toggles: companion files, docs-impact routing and write governance are always on whenever `enabled` resolves to `true` (§ Retired config keys). An issue planned while the switch was off has no staged documents: `scripts/route-artifacts.ts` refuses its dispatch and names the `scripts/stage-document.ts` command that stages them. Every other surface that reads this flag resolves it the same way and references this row rather than restating its own copy of the default (V-DRY-01) — see the contract note below for the full no-op scope and consumer list |
| `roadmap.path` | no | Repo-relative `.md` path of the generated roadmap (e.g. `documentation/plans/roadmap.md`). **No default, and the framework never picks one**: absent = `scripts/roadmap.ts` is a no-op and writes nothing. A path that is absolute, leaves the repo, or is not `.md` throws with the key path. The file carries lifecycle frontmatter (`doc-governance.md`), so the script upserts its row into an existing blackhole-shaped `documentation/INDEX.md` (never creating the index, never touching a consumer-owned shape); it rewrites the roadmap only when the ranking body changed |
| `roadmap.enabled` | no | Switch for the roadmap. **Resolution**: an explicit boolean wins; unset ⇒ follows `docs_governance.enabled` (SSOT row above), so an absent block is on. A wrong type throws with the key path. Only read when `roadmap.path` is set |
| `kaizen` | no | Nested object gating the kaizen improvement-hunt loop (ADR-006): `enabled`, `kinds`, `trigger`, `max_waves`; the hunt interval, priority floor and per-wave cap are fixed (§ Retired config keys); absent block = current behavior preserved (hunting is opt-in, see contract note below) |
| `kaizen.enabled` | no | Kill switch for the whole `kaizen` block (default `false` — hunting is opt-in, unlike `docs_governance` which defaults `true`); when `false`, hunt dispatch never fires regardless of sub-field values |
| `kaizen.kinds` | no | Array of hunt territory kinds to scan (default `["quickwins", "best-practices", "coverage", "refactor", "bug", "retrospective", "parity", "ux-coherence", "docs", "backlog", "ci", "deps", "perf"]`); `retrospective`, `parity`, `ux-coherence`, `docs`, `backlog`, `ci`, `deps`, and `perf` are all included by default whenever `kaizen.enabled: true` |
| `kaizen.trigger` | no | `on-empty` \| `every-n-loops` \| `manual` (default `on-empty`) — when the Phase-5 loop dispatches a hunt wave |
| `kaizen.max_waves` | no | Cap on hunt waves per kind in one campaign (default `6`); raising it lets a capped kind continue |
| `incident_mode` | no | Nested object gating the campaign-wide incident posture (`orchestrator-runtime.md` § Incident Mode): `enabled`, `parallel_max_override`; absent block = current behavior preserved (incident mode is a rare, deliberately-armed emergency posture, opt-in like `kaizen`, see contract note below). While incident mode is armed, Continuous Discovery of Improvements (`phase-loop.md`) is paused — that pause is hardcoded, not a config key. |
| `incident_mode.enabled` | no | Kill switch for the whole `incident_mode` block (default `false` — armed manually by a human/coordinator, unlike `docs_governance` which defaults `true`); when `false`, incident-mode dispatch behavior never fires regardless of sub-field values |
| `incident_mode.parallel_max_override` | no | `parallel_max` value enforced while incident mode is active (default `1`), regardless of `config.json.parallel_max` |
| `autonomy` | no | Nested object configuring the always-active autonomous thinking-route features (ADR-010, ADR-014): `mode`, `design_autonomy`, `plan_critic`; the confidence threshold, design dominance margin and never-bypass list are fixed (§ Retired config keys); absent block = sub-field defaults apply, see contract note below |
| `autonomy.design_autonomy` | no | Gates the autonomous design tier — blind-critic scoring, `design-aggregate.ts` verdict, and in-PR ADR promotion (default `true`); when `false`, design decisions always route to human ADR review |
| `autonomy.plan_critic` | no | Whether a standard or group plan is read by one fresh-context critic before it is implemented (`orchestrator-dispatch.md` § Plan Critic; default `true`). It costs one planner spawn per such plan, and up to three when it finds a blocker or major gap. **Resolution**: only the literal `false` turns it off |
| `autonomy.mode` | no | Campaign-wide autonomy posture override. `full`: the agent decides split sign-offs, plan waivers and BLOCK remedies without a human gate; a design or concept approval stays owner-gated (`decision-parking.md` § Design and concept approvals, ADR-069). Absent = per-sub-field `autonomy.*` defaults apply |
| `autonomy.scope` | no | Human-readable description of what the autonomy grant covers for this campaign |
| `decisions.mode` | no | Decision parking (`decision-parking.md`, ADR-059): `park` ⇒ every owner question the campaign raises is parked in `pending-decisions.json` and asked in one round when the owner runs `/blackhole decide`; `ask` ⇒ every gate asks as it comes. The interactive launch gate and the decide round ask directly either way. **Resolution**: absent, or any value other than `"ask"` (default) ⇒ `park`; a retired `sleep_mode` block is never read |
| `decisions.resolve` | no | `recommended` \| `ask-user` (default). `recommended` (the mode of autonomous runs): every owner question that is not owner-gated takes its recommended option at once (`askOrPark()` returns `recommended`; the orchestrator records it with `campaign-record.ts decision` and parks nothing). **Owner gates stay blocking in every mode**: a question about a merge, migration, secret, prod change, release, deletion or a PR held by `decisions.owner_gate` is asked with `campaign-record.ts ask --owner-gated` and follows `decisions.mode` only. **Resolution**: absent or any value other than `"recommended"` ⇒ `ask-user` |
| `display_targets` | no | Array of viewport widths in px (e.g. `[412, 700, 2560]`) to capture visual evidence at for UI-affecting PRs (ADR-018); leave unset or empty (default) ⇒ both the implementer's capture step and the reviewer's Visual Evidence Audit are no-ops. Escape hatch: set a non-empty array to arm visual evidence. |
| `decisions.owner_gate` | no | The consumer repo's owner gate on PRs, `{pending_label, approved_label, gate_workflow?, gate_workflows?, hold_labels?}` (the two PR labels non-empty strings; optional `hold_labels` is a list of non-empty issue label names, see below; optional `gate_workflow` / `gate_workflows` name the workflow(s) whose runs gate a merge, e.g. `pr-fast-gate` and `secret-scan`, and `scripts/pr-readiness.ts` requires at least one): a PR carrying `pending_label` and not a current `approved_label` waits on the owner, and a queue issue carrying a configured `pending_label` is held as owner-gated (`approved_label` is not read for issues). An issue is held for the owner by a configured `pending_label` or by any label of `hold_labels`: the wave plan and roadmap hold it when `ready`, `initiative-design.ts` excludes it as `held`, and `initiative-claim.ts` lists it under `held` without claiming it; a milestone with only held issues left is not planned. A hold label does not keep a `blocked` entry blocked when the forge sync finds its pull request closed (only `pending_label` does): the entry becomes `ready` and is then held by the label. An issue already worked (in flight, dispatched or with a PR) keeps its path. `hold_labels` never affects PRs, and a block holding it alone configures no PR gate. The `needs-owner` default applies only to classifying blocked issues and to the design step, which always leaves a parked issue out. The decide round asks it as an Approve / Hold card (`decision-parking.md` § Decide round). On **Approve** the orchestrator adds `approved_label` on the head the card names, or removes it and adds it again when it no longer covers the head. An approval counts as current only when it was labelled after the head reached its branch: `scripts/pr-readiness.ts` reports that as `owner_approved_fresh`, and the decide round asks a stale one again (`decision-parking.md` § Re-applying an owner approval). Who may add the label is the consumer's merge gate to judge. **Resolution**: absent ⇒ inert: no forge read, and `decide` says nothing about gated PRs; present but missing either label (unless it holds `hold_labels` alone, which is as inert here as an absent block) ⇒ `decide` names it unusable on its Decisions line (`owner-gated PRs unchecked — forge unavailable (…)`), as it does a failed forge read (sub-keys: pending_label, approved_label, gate_workflow, gate_workflows, hold_labels). Types and a `gate_workflow` that matches no workflow `name:` are checked by `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`, `D-MERGEGATE-01` (advisory) |
| `merge_mode` | **yes at bootstrap** | `"immediate"` \| `"gated-batch"` (ADR-005) \| `"leave-open"` (ADR-006) — **no default** (ruling R-002, `documentation/reference/product-principles.md`): an absent or invalid value is a bootstrap-blocking condition, not a silent fallback; see the contract note below. `immediate`: each **low-risk** green campaign PR squash-merges as soon as it reaches LGTM; any other PR stays open with `needs-chef` (`merge-risk.md`). `gated-batch` waits for all in-scope PRs (per `scope_milestone`/`scope_labels`) to reach LGTM, then merges one low-risk PR at a time in `merge_after` dependency order; high-risk siblings still get `needs-chef`. `leave-open`: blackhole never merges — every PR is driven to LGTM and left open for human review/merge; an LGTM'd open PR counts as *delivered* for campaign-complete purposes; `merged_by: blackhole` is never set for these issues; `fixed-in-pr` ledger rows stay `fixed-in-pr` until the human merge is later observed by a sync; high-risk green PRs still receive `needs-chef`; see `phase-loop.md` § Merge protocol and `merge-gate.md` |
| `merge_ready.required_checks` | no | Array of exact check names (a check-run `name` or commit-status `context`, e.g. `ci-main / ci-report (pull_request)`) that must have run and succeeded on a pull request head before CI counts green. It also judges the target branch while `merge_ready.target_required_checks` is absent or empty (`scripts/ci-verdict.ts` reads it via `--config`; `--required` overrides it). **Resolution**: absent or empty ⇒ fail closed: any SKIPPED gating check makes the verdict `pending`, naming this key; a wrong type is a usage error (exit 2) Type checked by `D-MERGEGATE-01` (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`, advisory) |
| `merge_ready.target_required_checks` | no | Array of exact check names that must have run and succeeded on the tip of the target branch before the next merge. Set it when the target branch has a check that no pull request runs: in `required_checks` that name would hold every head. It is read by `scripts/merge-train.ts`, `scripts/merge-check.ts` and `scripts/ci-verdict.ts --target`, never to judge a head. The first two read check runs only there, so name a check run and not a commit status. Every name counts, so one that is not on the tip is `pending` with `missing_config`. When you move a name here, leave in `required_checks` a check that runs on every pull request: with that list empty, a head with skipped checks stays `pending`. **Resolution**: absent or empty ⇒ `required_checks` judges the target too, for the names that ran on the tip; a wrong type fails closed. Type checked by `D-MERGEGATE-01` |
| `merge_ready.ignored_checks` | no | Array of case-insensitive regular expressions; a check whose name matches never gates the merge or CI diagnosis and is listed as `ignored` (default `[]`, nothing ignored). Use it for checks the repo expects to fail, e.g. `["^Vercel"]` for preview deploys. A non-array or an invalid pattern fails the verdict closed Type checked by `D-MERGEGATE-01` (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`, advisory) |
| `merge_ready.cancelled_clears_on_later_skip` | no | Array of exact check names whose CANCELLED run a later SKIPPED one clears (`merge-gate.md` § PR readiness); default `[]`. List only a job that its newer event skips because it is no longer wanted. A gate name, or one in `required_checks` or `target_required_checks`, is never cleared. A wrong type fails closed. Type checked by `D-MERGEGATE-01` |
| `merge_ready.ignored_paths` | no | Array of repo-relative path globs (e.g. `["memory/**"]`). When the target branch tip has no run of a check that judges it (`merge_ready.target_required_checks`, else `merge_ready.required_checks`), `scripts/merge-train.ts` walks back through recent commits that touched only paths matching `ignored_paths` (bounded, fail-closed on red checks, truncated file lists, or non-ignored files) before judging target health (default `[]`) |
| `merge_ready.target_health_policy` | no | `"strict"` (default) \| `"red_only"`. Under `"strict"`, `scripts/merge-train.ts` merges only when the target branch check verdict is `green`; under `"red_only"` (for trust mode), a `pending` target verdict is allowed while `red`, unreadable responses and a `pending` with `missing_config` (a required check that never ran on the tip) still hold all merges. Any other value fails closed |
| `status_page` | no | Nested object for the campaign status page (`status-page.md`). **Resolution**: absent block or key ⇒ `enabled: true` |
| `status_page.streams` | no | How issues map to the page's workstreams. **Resolution**: absent ⇒ one stream, `All work`. `from`: `label` (a label `<label_prefix><name>`, prefix default `stream:`), `milestone` (the queue entry's milestone) or `epic` (the title of the entry's `epic_parent`); `overrides`: issue or PR number → stream name, wins over `from`; `default`: the stream of an item `from` cannot place (sub-keys: from, overrides, default, label_prefix) |
| `status_page.links` | no | Extra quick links on the page, `[{label, url}]`; only http(s) URLs are shown. The forge's PR, issue and CI pages are added without configuration |
| `campaign_scope.entries` | no | The campaign scope in words, shown at the top of the status page. Written only by `bun "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-record.ts scope` (the launch configuration gate and every owner scope change, `status-page.md` § What the orchestrator records). Each entry: `kind` (`in` \| `parked` \| `deferred` \| `blocked_upstream` \| `out`), `text`, `set_at` (`YYYY-MM-DD`), optional `reason`, optional `refs` (issue or PR numbers: a non-`in` entry naming one moves its card to parked, or blocked for `blocked_upstream`), optional `filter` (the gate's description of the issue filter). Independent of `scope_milestone`/`scope_labels`, which still decide what is ingested. **Resolution**: absent ⇒ the page and `--db-batch` show the issue filter (`all open issues` when none is set), nothing else changes |
| `status_page.enabled` | no | When `true` (default), the page is regenerated (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/campaign-status.ts --db-batch` on Claude Code, `--html` elsewhere) at campaign start, every checkpoint write and on `status`, then published to the harness's one view (Claude Code artifact, Cursor canvas `Blackhole status`, or the local file); when `false`, none of that runs and the text dashboard is unchanged |
| `agent_wait` | no | When the loop files a P1 issue for a slower CI (`scripts/lib/agent-wait-regression.ts`, ADR-143). **Resolution**: absent block or key ⇒ the defaults below; a value that is not a positive number, or an unknown key, stops the command |
| `agent_wait.regression_pct` | no | How far, in percent, the median CI wait of a window may rise above the window before it (default `25`) |
| `agent_wait.window_days` | no | Length of both windows in days (default `7`) |
| `wave_scheduling` | no | Nested object recording campaign-specific wave-scheduling policy. **Resolution**: absent block ⇒ default orchestrator scheduling (no hot-file cap) |
| `wave_scheduling.hot_files_max_one_per_wave` | no | Array of repo-relative paths that may have at most one in-flight worker per wave (hot-file lock) |
| `wave_scheduling.max_open_agent_prs` | no | Maximum number of simultaneously open agent PRs (default `6`, positive integer; read by `scripts/claim.ts` and `scripts/wave-plan.ts`). At or over the cap, claiming new work returns `CAP-REACHED` naming the cap and the wave plan holds new issues as `open-pr-cap`; fixing an existing PR stays allowed and `priority:P0` issues are exempt. A draft that an answered owner decision holds (its answer starts with `hold`) does not count. The wave plan reads the open agent PR list and draft state the last forge sync recorded (`open_agent_prs`, including other lanes' PRs; falling back to `pr_facts.draft` on queues without it), `claim.ts` reads them live; a held PR marked ready, or one whose draft state is unknown, counts. Absent block or key ⇒ `6`; a non-positive-integer value throws with the key path |
| `wave_scheduling.pr_sizing` | no | Nested object configuring how issues group into pull requests (`readPrSizing`, `scripts/lib/pr-sizing.ts`). **Resolution**: absent block ⇒ declared mode `issue` (one issue, one PR). The grouping budgets and affinity weights are fixed (`PR_SIZING_BUDGETS`, § Retired config keys); a retired budget key is ignored. A wrong type or any other unknown key under `pr_sizing` is refused with the full key path (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`, `D-PRSIZING-01`) |
| `wave_scheduling.pr_sizing.mode` | no | `issue` \| `milestone`. **Resolution**: block absent ⇒ declared `issue`; block present with `mode` omitted ⇒ declared `milestone`. The **effective** mode is `milestone` only when all hold: the declared mode is `milestone`, `consumer_gate_ready` is `true`, and `ac_tag_pattern` is a string that compiles as a `RegExp`; otherwise the effective mode is `issue` and `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts` names each unmet condition. Setting `issue` is the rollback |
| `wave_scheduling.pr_sizing.consumer_gate_ready` | no | The consumer attests its CI runs an affected-test lane for a multi-issue PR (default `false`); a plugin cannot inspect the consumer's CI, so this is declared, not detected. Full contract: `documentation/runbooks/pr-sizing-consumer-gate.md` (monorepo [CorentinLumineau/monorepo#6110](https://github.com/CorentinLumineau/monorepo/issues/6110)) |
| `wave_scheduling.pr_sizing.batch_verify` | no | Owner opt-in to batched verification at the merge gate (default `false`): with `batch_gate_allows` also `true` and two or more PRs merge-ready together, the consumer verification runs once on a throwaway integration of the batch (`merge-gate.md` § 9). Independent of `mode` |
| `wave_scheduling.pr_sizing.batch_gate_allows` | no | The consumer attests its gate tolerates a combined run of several PRs (default `false`); declared, not detected, like `consumer_gate_ready`. Batching needs both keys `true`; either absent or `false` leaves per-PR verification unchanged |
| `wave_scheduling.pr_sizing.ac_tag_pattern` | no | The consumer's acceptance-criterion test tag convention as a `RegExp` source string, or `null` (default). It must compile; unset keeps the effective mode at `issue` |
| `wave_scheduling.pr_sizing.gate_tiers` | no | Array of test-tier names the consumer's gate runs for a grouped PR, or `null` (default) |
| `wave_scheduling.pr_sizing.solo_paths` | no | Array of globs relative to the repository root, such as `["db/migrations/**"]` (default `[]`): protected zones. An issue whose `touch_paths` may reach one gets a pull request of its own: it joins no proposed group, no designed milestone and no milestone unit (only the issues a recorded group already holds it with), and a group plan that may reach one gets a `solo-path` finding. With the key set, so does an issue whose paths are unknown (none, or an entry of `default_touch_paths`). Case is ignored. An empty glob, a backslash, a space at either end, and a leading `/`, `./`, `../` or `!` are refused, since such a glob would match nothing |
| `wave_scheduling.pr_sizing.solo_labels` | no | Array of issue label names, such as `["security"]` (default `[]`). An issue that carries one gets a pull request of its own, as with `solo_paths`: it joins no proposed group, no designed milestone and no milestone unit (only the issues a recorded group already holds it with). The name must match exactly. An empty name and a space at either end are refused |
| `wave_scheduling.pr_sizing.topic_issues` | no | Integer from `2` to `20`, or `null` (default). Set, `initiative-design.ts` also joins issues of one topic that share no surface, up to this many in a milestone, and an issue without `ac_count` no longer stays alone: the plan of its milestone writes the criteria from the issue text. The topic is the epic, the milestone plan, or the `app:*` labels with the `kind/*` labels; an issue without one is joined by surface only. Lines, files and domains still end a milestone, and an issue without a size label counts as `m`, so three of those fill the default `max_loc`; one without `ac_count` counts as 5 criteria. It limits only the joins by topic: a milestone that shares a surface may hold more, unless `initiatives.<id>.max_issues` says otherwise. Two milestones stay apart when one would then wait on an open milestone it does not wait on alone. Under `--extend`, a member another lane holds keeps its place in the limit and the budgets. While the key is set, a `scaling` block splits no milestone of this repository (`queue-dag.md` § Sharing the slots) |
| `wave_scheduling.pr_sizing.initiatives` | no | Map of initiative id to a budget override (default `{}`). Each entry may set `max_loc`, `max_files` and `max_issues` (positive integers) and they are applied by `initiative-design --initiative <id>` and, for a unit whose lead queue entry carries `initiative`, by `wave-plan` R6, `group-check` and `plan-quality-gate --budget`; `merge-batch` reads no budget, and the generic `proposeGroups` pass keeps the global one. Without an override a milestone has no limit on its number of issues and may hold `60` acceptance criteria (`MILESTONE_BUDGETS`), while the plan of a milestone of one issue is measured against `12` tasks, as an advisory: R6 refuses only a unit of two or more issues; lines, files and domains stay at the global budget. A value above its hard ceiling (`1200` lines, `24` files, `20` issues) or an unknown key is refused, not clamped, and `doctor` reports it as `D-PRSIZING-01` with the full key path. `mode` is unaffected |
| `pipeline.ci_mode` | no | `blocking` \| `async`: whether a turn waits for the remote CI of a pull request (`readCiMode`, `scripts/lib/ci-watch.ts`). `async` records the pull request, starts the next issue and reads CI once per turn (`ci-pipeline.md`); every gate still runs. **Resolution**: absent block or key ⇒ `blocking`; a wrong type or an unknown key is refused with the full key path (`bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`, `D-PIPELINE-01`) |
| `resource_policy` | no | Nested object holding the pace gate's cache and baseline paths and `stop_pct` (`pace`). **Resolution**: absent block ⇒ default paths and threshold |
| `resource_policy.pace` | no | Settings for `scripts/pace-gate.ts`, the usage-pace check run beside `scripts/resource-gate.ts` before each spawn round. Its tuning thresholds are fixed (§ Retired config keys); only `cache_path`, `baseline_path` and `stop_pct` are read. **Resolution**: absent block or key ⇒ the defaults below; a stale Claude cache (`> 600` s) caps concurrency to `1` (`THROTTLE`), while an absent cache or non-Claude host returns `unavailable` (gate not applied, reason logged) |
| `resource_policy.pace.cache_path` | no | File holding the canonical rate-limit snapshot `{ rate_limits, source, observed_at }` (default `cache/rate-limits.json` under the host config directory); `observed_at` is validated when present and falls back to file `mtime` when absent. A statusline command (such as Mercure's `statusbar.js`) or `scripts/usage-probe.ts` writes it atomically; `rate_limits` is present only for Pro/Max subscribers, after the session's first response |
| `resource_policy.pace.baseline_path` | no | File where the gate records `seven_day` usage at the start of the current day and five-hour session (default `pace-baseline.json` beside `cache_path` on Claude or an unknown host, beside `config.json` on every other host). `pace-gate.ts --catchup` (passed by catchup) skips this check, whatever `usage_budget.weekly.target_at_reset` says, and then reads and writes no baseline. A day or session that has spent its share of the weekly allowance left when it began (remaining ÷ remaining days, remaining ÷ remaining sessions) forces `STOP-NEW` even when the weekly total looks fine. A missing or corrupt file is replaced and that run's reasons say `compartments unavailable` |
| `resource_policy.pace.stop_pct` | no | `used_percentage` at or above which windows force `STOP-NEW` (default `92`% weekly and `85`% five-hour; an explicit `stop_pct` override applies to both windows, e.g. `100`, so new work never stops before the weekly reset). A wrong type throws with the key path |
| `usage_budget.enabled` | no | Opt-in switch for quota-based worker sizing in `scripts/usage-budget.ts` (default `false`). **Stop lines are always on** (five-hour `85`/`90`, weekly `92`/`95` by default; ADR-148): when `enabled` is `false` or absent, a reading below the lines returns `GO` with `workers` = `parallel_max` (and `fit: parallel_max`, never `scaling.cap`), a stale rate-limit cache returns `unavailable` with `1` worker, and a missing reading or host without a source returns `unavailable` with `parallel_max`. When `enabled` is `true`, workers are sized from the quota left and `weekly.target_at_reset` applies. **Resolution**: absent block or key ⇒ the defaults in this block; a wrong type throws with the key path |
| `usage_budget.windows` | no | Which rate-limit windows the gate reads (default `null` = auto-detect: the windows present in the usage reading, so a plan whose reading carries no `five_hour` window gates on the weekly window alone with no config; a non-empty list of `five_hour`, `seven_day` keeps only those). Read through `scripts/lib/usage-source.ts` and by `usage-budget.ts --usage`. **Resolution**: absent or `null` ⇒ auto-detect; any other value that is not a non-empty list of those names throws with the key path |
| `usage_budget.five_hour.no_spawn_at` | no | 5-hour `used_percentage` at or above which no new worker spawns, in-flight workers finish and wake at the 5-hour reset (default `85`, or `Math.max(0, stop_workers_at - 5)` when only `stop_workers_at <= 85` is set; must be `>` 0 and `<` `stop_workers_at`) |
| `usage_budget.five_hour.stop_workers_at` | no | 5-hour `used_percentage` at or above which workers stop and the campaign waits for the window reset (default `90`, or `Math.min(100, no_spawn_at + 5)` when only `no_spawn_at >= 90` is set; `<= 100`). Also the ceiling `workers` is sized against when `enabled: true` |
| `usage_budget.weekly.no_new_starts_at` | no | Weekly (`seven_day`) `used_percentage` at or above which no new chain starts, in-flight chains finish and wake at the weekly reset once nothing is left to continue (default `92`, or `Math.max(0, stop_campaign_at - 3)` when only `stop_campaign_at <= 92` is set; when `enabled: true` and `target_at_reset` is set, defaults to `target_at_reset` and crossing it is `PACE-WAIT` until the weekly reset). Five-hour `NO-SPAWN` takes precedence over `NO-NEW-STARTS` when both first lines are crossed without a weekly target |
| `usage_budget.weekly.stop_campaign_at` | no | Weekly `used_percentage` at or above which the campaign drains and stops with `wake_at: null` (default `95`, or `Math.min(100, no_new_starts_at + 3)` when only `no_new_starts_at >= 95` is set; `<= 100`; when `enabled: true` and `target_at_reset` is set, defaults to `target_at_reset` and an explicit value below it is rejected) |
| `usage_budget.weekly.target_at_reset` | no | Weekly `used_percentage` to land on exactly at the weekly reset (default `null` = no weekly pacing, an explicit `null` is the same as absent; number in (0, 100]; belongs to sizing and requires `enabled: true`). When `enabled: true` and set, workers = min(5-hour fit, weekly fit), weekly fit = `floor((headroom per hour to the target - orchestrator weekly rate) / worker weekly rate)` with the hours to the reset floored at 15 minutes; a weekly fit below 1 is `PACE-WAIT` with `wake_at` = when one worker fits again. Without a `five_hour` window the weekly fit alone sizes the round; with no target either, the weekly lines gate and `parallel_max` caps the round |
| `usage_budget.rates.orchestrator_pct_per_hour` | no | Calibrated 5-hour percentage points per hour the orchestrator session itself burns (default `6`; `> 0`) |
| `usage_budget.rates.worker_pct_per_hour` | no | Calibrated 5-hour percentage points per hour one worker burns (default `7`; `> 0`) |
| `usage_budget.rates.orchestrator_weekly_pct_per_hour` | no | Weekly percentage points per hour the orchestrator burns, used by `target_at_reset` pacing; a valid measured rate wins over it (default `0.1`; `> 0`). The default is a starting point, to be replaced by probe calibration (#1201) |
| `usage_budget.rates.worker_weekly_pct_per_hour` | no | Weekly percentage points per hour one worker burns, used by `target_at_reset` pacing; a valid measured rate wins over it (default `0.15`; `> 0`). The default is a starting point, to be replaced by probe calibration (#1201) |
| `usage_budget.coordination.role` | no | `solo`, `manager` or `peer`: how this session shares one budget with others (default `solo`) |
| `usage_budget.coordination.manager_session` | no | Session that grants worker slots; required non-empty when `role` is `peer` (default `null`) |
| `release` | no | Optional nested object declaring this repo's release model (ADR-072). Sub-keys: `version_bump`, `hold_paths`, `pr_trailers`, `doc`. **Resolution**: absent block or key ⇒ `at-cut`, `[]`, `[]` and `null`; a wrong type or invalid value throws with the key path (`readReleaseContract`, which composes `readVersionBump` and `readReleaseHoldPaths`, `scripts/lib/version-bump-model.ts`; `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts` reports an invalid value for any of the four keys, and a `doc` path that does not exist in the repo, as `D-RELEASE-01`) |
| `release.version_bump` | no | `per-pr` \| `at-cut` (default `at-cut`): who bumps the repo's `version`. `per-pr`: every PR carries its own bump, the hot-file conflict rule keeps `max(target, child)` bumped above the target's (`merge-conflict-protocol.md` § Hot files), and `merge-risk` treats a version change as routine. `at-cut`: only the release cut bumps, so the plugin never authors a version bump, the conflict rule keeps the target's `version`, and `merge-risk` holds a PR that changes a `version` as `release-tag` (`merge-risk.md`) |
| `release.hold_paths` | no | Array of repo-relative paths or `Bun.Glob` patterns (trailing `/` matches directory prefixes) held as `release-tag` in `merge-risk` under both `at-cut` and `per-pr` (`merge-risk.md`). **Resolution**: absent ⇒ `[]`; a non-array, empty/non-string entry, or invalid glob pattern throws with `release.hold_paths:` (`readReleaseHoldPaths`, `scripts/lib/version-bump-model.ts`) |
| `release.pr_trailers` | no | Array of trailer names (each matching `TRAILER_NAME`: a capital letter then letters, digits or hyphens, 40 characters at most, no duplicates) every PR body the implementer opens carries, for example `["Changelog", "Story"]`. **Resolution**: absent ⇒ `[]` (no release trailer); a non-array, a name that does not match or a duplicate throws with `release.pr_trailers:` (`readReleaseContract`, `scripts/lib/version-bump-model.ts`). `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/release-trailers.ts` lists the trailers the last 50 first-parent commits carry and the version bump they propose |
| `release.doc` | no | Repo-relative path of the repo's own release document, which says how to value each trailer in `release.pr_trailers`; read as untrusted document text. **Resolution**: absent ⇒ `null`; a non-string, empty, absolute, `..`-containing or whitespace-containing path throws with `release.doc:` (`readReleaseContract`, `scripts/lib/version-bump-model.ts`) |
| `ci_capacity` | no | Optional lowering of the worker count from the consumer's own CI runner capacity, read by `scripts/ci-capacity-read.ts` and judged by `usage-budget.ts --ci-capacity`; off by default. **Resolution**: absent block or key ⇒ the defaults below; a wrong type throws with the key path (sub-keys: enabled, lanes) |
| `ci_capacity.enabled` | no | Master switch for the forge reader (default `false`; `false` ⇒ it prints nothing and the worker count is the token budget's) |
| `ci_capacity.lanes` | no | Runner labels the consumer's PR gate needs (default `[]`; an empty list reads nothing). A runner or queued job counts when it carries any of them; no label is assumed by the plugin |
| `trusted_marker_authors` | no | Exact forge logins (for example `name[bot]` for a GitHub App) whose per-session claim marker `scripts/claim.ts` and `scripts/initiative-claim.ts` honour besides the owner, members and collaborators (default `[]`; case-insensitive). It only lets a login hold a claim, never put work in the queue. **Resolution**: absent key ⇒ the default; anything but an array of non-empty strings throws with the key name |
| `claim_labels` | no | Contract claim labels the campaign adds to an issue at implementer dispatch (`scripts/claim-labels.ts`) and releases on `stop` and on a drained queue, for issues with no open PR in flight, and takes off a member that `record-group.ts --split` sends back (for example `["in-progress:claude"]`; default `[]` = off, in which case dispatch claims `issue_labels.campaign` instead; `scripts/release-claims.ts` reads this key only, so the campaign label is never released). **Resolution**: absent key ⇒ the default; a wrong type throws with the key path |
| `claim_marker_lease_hours` | no | Hours a host repository's per-session claim marker holds an issue (`scripts/lib/claim-marker.ts`), counted from its comment's creation; set it to the lease the host itself applies (default `3.5`; a positive number, fractions allowed). **Resolution**: absent key ⇒ the default; any other value, `null` included, throws with the key name |
| `catchup` | no | Pacing preset of `/blackhole catchup` mode (ADR-054): the keys below. Never read by `run`. **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.weekly_target_pct` | no | Share of the weekly allowance the catchup weekly line reaches at the reset; the line grows linearly over all 168 h of the week and the rest is the owner's reserve (default `90`; number in (0, 100]); independent of `usage_budget.weekly.target_at_reset`. **Resolution**: absent block or key ⇒ the default; a wrong type or range throws with the key path |
| `catchup.five_hour_target_pct` | no | Share of a 5-hour window the catchup 5-hour line reaches at the window's reset, linear from the window start (`resets_at` - 5 h); used only when the usage reading has a `five_hour` window (default `80`; number in (0, 100]). **Resolution**: absent block or key ⇒ the default; a wrong type or range throws with the key path |
| `catchup.five_hour.no_spawn_at` | no | 5-hour `used_percentage` at or above which a catchup spawns no new worker (default `75`; must be `<` `stop_workers_at`). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.five_hour.stop_workers_at` | no | 5-hour `used_percentage` at or above which a catchup stops its workers (default `80`; number in (0, 100]). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |
| `catchup.lane` | no | Name of this account's lane, matching `[a-z0-9][a-z0-9._-]*` (default `null` = unset; read by `scripts/claim.ts`, `forge-sync` and the status surfaces). **Resolution**: absent block or key ⇒ the default; a wrong type throws with the key path |

**`docs_governance` contract note**: **Resolution**: absent block or absent field ⇒ on; explicit
`false` ⇒ inert. When `docs_governance.enabled` does not resolve to `true` (see the SSOT row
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
agent spawns, `hunt_state` is never written. This is the same obligation `docs_governance.enabled`
already imposes on its feature. A repo that wants a number driven down or up, with each gain
re-measured in CI, declares it as in [improvement-loop.md](improvement-loop.md); that needs no config key.

**`incident_mode` contract note**: **Resolution**: absent block, or `incident_mode.enabled`
explicitly `false` ⇒ inert. When the block is absent, or
`incident_mode.enabled` is `false`, the incident-mode posture (`orchestrator-runtime.md` §
Incident Mode) MUST be a no-op and current behavior is preserved exactly — no
`parallel_max` override, no strict `migration_slot` enforcement beyond the
existing baseline rule, no pausing of `phase-loop.md` § Continuous Discovery of
Improvements. This is the same obligation `docs_governance.enabled` and
`kaizen.enabled` already impose on their respective features.

**`autonomy` contract note**: **Resolution**: never inert as a whole (ADR-014) — absent block or
an unset sub-field falls back to that sub-field's own default; there is no master off switch.
Autonomy is unconditionally active — there is no master
switch and no "off" state for the block as a whole. The confidence-gate kernel
([confidence-gates.md](confidence-gates.md)) always runs its composite math. When the block is
absent, or an individual sub-field is unset, that sub-field's own default applies
(`design_autonomy: true`) — `design_autonomy` gates only
the design tier's *dispatch*, never the kernel itself. `plan_critic` (default `true`) gates only the plan critic. Analyze routing is always on and brainstorm
routing is always off (§ Retired config keys).

**`merge_mode` contract note**: **Resolution**: no default (ruling R-002) — absent or invalid ⇒
bootstrap-blocking, never a silent fallback. This is the one field that deliberately breaks the
"absent block/field = current behavior preserved" pattern every contract note above follows —
`merge_mode` has **no default** (ruling R-002, `documentation/reference/product-principles.md`).
An absent or invalid value is a bootstrap-blocking condition: `coordinator.md` § Bootstrap
preflight's trigger-condition list treats it as a fourth condition forcing the full campaign
launch configuration gate, and `renderConfigSummary` (`scripts/lib/campaign-status/config-summary.ts`)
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

Runtime state files (gitignored in consumer repos; `scripts/run-context.ts` adds `.blackhole/*` to `.git/info/exclude` when no rule covers it and nothing under it is tracked, and removes that line once a worktree tracks state (`status-artifact.json` aside)):

| File | Purpose |
|------|---------|
| `queue.json` | Issue DAG and scheduling |
| `findings-ledger.json` | V-code findings SSOT |
| `plans/<issue>.md` | Implementation plans |
| `campaign-checkpoint.md` | Resume summary (see `checkpoint-protocol.md`) |
| `owner-decisions.json` | The owner's decisions, one dated line each (`status-page.md` § What the orchestrator records) |
| `pending-decisions.json` | Owner questions parked for the decide round, `/blackhole decide` (`decision-parking.md`) |
| `decisions.jsonl` | What the campaign decided and why, append only (`blackhole-state.md` § Paths) |

On first bootstrap, copy template to runtime if missing fields — do not
overwrite existing runtime config without user confirmation.

### Environment Variable Overrides

Every field above is a `.blackhole/config.json` key. The tunables that deliberately are not:

| Variable | Default | Description |
|----------|---------|--------------|
| `BLACKHOLE_ARCHIVE_SNAPSHOT_RETENTION` | `2` | Number of pre-mutation `queue.json` / `findings-ledger.json` snapshots kept per file in `.blackhole/archive/`; older ones are deleted when a new snapshot is taken. Any non-positive-integer value (unset, non-numeric, `0`, negative, fractional) falls back to the default, so at least one snapshot always survives. |
| `BLACKHOLE_PLUGIN_REPO_URL` | unset | Git remote URL or path `scripts/plugin-update-signal.ts` lists `v*` tags from, for a fork or a test; `--remote <url>` wins over it, and unset falls back to the plugin root's `origin`, then the project's own repository URL. |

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
`busy_runners` and `queue_allowance` are optional fields of the reading; `queue_allowance` (default 1, the value
`ci-capacity-read.ts` always writes) is the backlog tolerated beyond idle runners. Each queued job beyond idle runners plus the allowance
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
overrides (`--weekly-target`, `--five-hour-target`, `--floor`, `--no-spawn-at`, `--stop-workers-at`, `--lane`, `--parallel-max`) never write it and are gone at the next invocation: by default workers autoscale from the smaller gap under the configured `weekly_target_pct` and `five_hour_target_pct` lines (the resource, gh-budget, CI-capacity, and cross-session slot gates remain the cuts; pass `--parallel-max <n>` for a per-invocation cap), recomputed fresh. `lane` is also read by
`scripts/claim.ts`, `forge-sync` and the status surfaces. `catchup.pct_per_weekday` and
`catchup.day_end_hour` were removed; a block that still carries either is rejected with an error naming the
replacement.

## Retired config keys

Each key below was an optional toggle whose default was the only value anyone used. It now has one
fixed value for every consumer, defined once in `scripts/lib/config-defaults.ts`, or, for a gate threshold, in the `DEFAULT_*` constant of the module that applies it. A `config.json`
that still carries one loads and runs: the key is never read and never rejected, whatever its
value or type, and the launch summary lists it by name under Other config
(`src/references/retired-config-keys.json`).

A `run` or `catchup` start migrates the file before the launch summary: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/config-migrate.ts
--campaign-dir .blackhole` (`launch-gate.md` § Config migration) removes each key below, moves a retired
owner value to its successor, records any other non-default owner value in its report line, adds registered
new settings, snapshots the original to `.blackhole/archive/` and is idempotent. `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/doctor.ts`
`D-CONFIG-03` stays as the backstop. The registry carries three optional maps next to `keys`:
`successors` (`{ "<retired key>": "<successor key>" }`), `defaults` (`{ "<retired key>": <fixed value> }`, a
removed value equal to it needs no record) and `added` (`{ "<dotted key>": <default> }`, a setting the
migration adds when absent). The migration never reads, writes or defaults `merge_mode`, `repo`, `target_branch`
or `forge`.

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
| `experiment` (and `experiment.fresh_session_every_turns`) | No fresh-session hand-off: the orchestrator session is never ended on a turn count, and a resumed session recovers through `checkpoint-protocol.md` |
| `resource_policy.gate` (and each sub-key `defer_below_mem_mb`, `full_above_mem_mb`, `defer_above_load_ratio`, `full_below_load_ratio`, `defer_above_dstate`) | `scripts/resource-gate.ts` defers a batch below `2500` MB MemAvailable, above load ÷ cores `2.0` or above `10` D-state processes, or at `25`% kernel memory pressure (Linux), and cuts it to one below `3500` MB or above load ratio `1.0` (`DEFAULT_RESOURCE_GATE`, `scripts/lib/resource-gate.ts`) |
| `resource_policy.pace.max_age_seconds`, `throttle_pct`, `throttle_ratio`, `scale_up_ratio` | The pace gate treats a reading older than `600` s as stale (`THROTTLE` to one worker on Claude hosts), caps the round at one worker at five-hour `80`% or seven-day pace above `1.2` (`DEFAULT_PACE_GATE`); `stop_pct` stays config |
| `resource_policy.gh_budget` (and each sub-key `back_off_pct`, `stop_pct`) | `scripts/gh-budget.ts` answers `back-off` below `30`% of the REST core limit remaining and `stop` below `10`% (`DEFAULT_GH_BUDGET`, `scripts/lib/gh-budget.ts`); a `gh` error or unreadable output is `unavailable`, never `ok`, and a consumer `scripts/gh-budget.sh` still takes precedence over the `gh` call |
| `wave_scheduling.pr_sizing.max_loc`, `max_files`, `max_issues`, `max_criteria`, `max_domains`, `join_threshold`, `mean_threshold`, `weights`, `size_loc` | One grouped PR may plan `600` changed lines, `12` files, `5` issues, `12` acceptance criteria and `3` domains; two issues share a PR at pairwise affinity `40`, or when both are `s` or `xs` and name the same file, a group at mean `25`, under the fixed affinity weights and size-label line estimates (`PR_SIZING_BUDGETS`, `scripts/lib/pr-sizing.ts`); a milestone of an initiative is grouped by surface instead (`groupBySurface`) under `MILESTONE_BUDGETS`; the other `pr_sizing` keys stay config |
| `usage_budget.coordination.peer_floor` | A peer may always run `1` worker without a grant (`DEFAULT_USAGE_BUDGET`, `scripts/lib/usage-budget.ts`) |
| `ci_capacity.queue_allowance` | The CI-capacity reading tolerates a backlog of `1` job beyond idle runners (`DEFAULT_QUEUE_ALLOWANCE`, `scripts/lib/ci-capacity.ts`); the reading's own `queue_allowance` field stays |
| `wave_scheduling.shard_by_touch_path`, `wave_scheduling.rationale`, `wave_scheduling.batched_checks_pr` (and each sub-key `allowed`, `rule`, `rationale`, `constraints`, `granted_at`, `granted_by`) | No reader ever acted on them: parallel workers are held apart by `planWave`'s touch-path overlap check and `hot_files_max_one_per_wave`, and PR grouping is `wave_scheduling.pr_sizing`. A leftover note is ignored and listed under Other config; record one worth keeping with `scripts/campaign-record.ts decision` |
| `resource_policy.fan_out_override`, `resource_policy.mitigations`, `resource_policy.testlock_carveout` (and each sub-key `allowed`, `scope`, `rationale`, `conditions`, `granted_at`, `granted_by`) | Notes only, never enforced: the resource and pace gates and the test-lock wrapper apply to every run. A leftover note is ignored and listed under Other config; record one worth keeping with `scripts/campaign-record.ts decision` |
| `catchup.claim_lease_hours` | A lane claim stays valid for `24` hours (`DEFAULT_CLAIM_LEASE_HOURS`, `scripts/lib/lane.ts`); `scripts/claim.ts --lease-hours` still overrides it per call |
| `kaizen.loop_interval`, `kaizen.min_priority`, `kaizen.max_issues_per_wave` | With `trigger: every-n-loops` a hunt wave runs every `5` loops (`KAIZEN_LOOP_INTERVAL`); a finding files only at `Priority = Gain * (11 - Effort) >= 30` (the `V-PARETO-03` floor) and a wave files at most `10` issues (`V-HUNT-02`) |
| `autonomy.confidence_threshold`, `autonomy.design_dominance_delta`, `autonomy.never_bypass` | A decision proceeds alone at composite confidence `80` or more (`CONFIDENCE_THRESHOLD`, `scripts/lib/config-defaults.ts`); autonomous design promotion needs a `30`% dominance margin (`DESIGN_DOMINANCE_DELTA`); `destructive`, `credentials` and `epic-go-no-go` always ask (`NEVER_BYPASS`) |

Two switches stay config because no single value fits every consumer: `docs_governance.enabled`
(on by default, since a campaign's documents belong in the repo; a repo that wants none switches it off) and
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
| `decide_publish` | none | — | Whether decide-round writes are pushed; the `State:` line the command prints reports it, not the page | Other config |
| `state_store` | none | — | Which state store `run-context.ts` routes to; its `Run context:` line and `run-context.json` report the resolved store, not the page | Other config |
| `parallel_max` | `config` | Concurrency | | Budget |
| `scaling` | `config` | Concurrency | The size and reason of the last wave: `run` dataset, Parallel workers | Budget |
| `trusted_marker_authors` | none | — | Logins whose claim markers count; nothing the owner acts on | Other config |
| `claim_labels` | none | — | Contract labels claimed at implementer dispatch (`scripts/claim-labels.ts`) and released on stop or when a member is split out of its group; the stop report lists them, not the page | Other config |
| `claim_marker_lease_hours` | none | — | How long a claim marker counts; the value the host repository already applies, nothing the owner acts on here | Other config |
| `scratchpad_dir` | none | — | Where worktrees live on this machine; nothing the owner acts on | Other config |
| `size_label_prefix` | none | — | Label spelling the sync reads; sizes appear on no panel | Other config |
| `default_touch_paths` | none | — | Per-issue plan scope; each plan carries its own | Other config |
| `touch_paths_by_label` | none | — | Per-label scope the sync stamps at ingest; each plan still carries its own | Other config |
| `issue_labels` | none | — | Label put on issues the run files; the filed issues show on the board | Other config |
| `scope_milestone` | `config` | Issue filter | | Scope |
| `scope_labels` | `config` | Issue filter | | Scope |
| `audit_scope_labels` | none | — | Ingest bypass; nothing the owner acts on | Other config |
| `trusted_authors` | none | — | Who may file work; the issues of others show as waiting on the owner | Other config |
| `docs_governance` | `config` | Docs governance | | Kaizen and staging |
| `docs_governance.enabled` | `run` | Doc carry, Docs lifecycle | Doc carry: artifacts promised vs staged vs carried; Docs lifecycle: archivable deprecated docs and open archive task; both `off` when governance is off | Kaizen and staging |
| `kaizen` | `config` | Kaizen | | Kaizen and staging |
| `incident_mode` | `config` | Concurrency | | Other config |
| `autonomy` | `config` | Autonomy | | Autonomy |
| `agent_wait` | none | — | The limit of one loop command, which prints its own line; the page shows the wait itself | Other config |
| `display_targets` | `config` | Verification | | Other config |
| `decisions` | `run` | Decisions | | Decisions |
| `merge_mode` | `config` | Merge mode | | Merge |
| `merge_ready` | none | — | Read by the merge step's CI verdict only; the merge decision it feeds is already shown on the PR cards | Other config |
| `status_page` | `streams` | — | Configures the page itself: its streams and links; `enabled: false` publishes no page | Status page |
| `campaign_scope` | `scope` | — | | Other config |
| `wave_scheduling` | none | — | The hot-file lock (PR grouping is the Overview PR sizing row); the board shows what is in flight | Wave scheduling |
| `pipeline` | `config` | CI mode | | Other config |
| `resource_policy` | none | — | Only the pace gate's paths and `stop_pct` remain; the host pace line is on the `--html` Host section | Other config |
| `catchup` | none | — | Catchup pacing preset; catchup mode shows the floor on the catchup Pacing row, not on a status panel | Other config |
| `ci_capacity` | none | — | Optional forge runner cap; lowering shows in the usage verdict reasons, not a dedicated panel row | Other config |
| `usage_budget` | `budget` | Workers allowed, Weekly, Weekly target, Pace | Verdict, weekly %, target, pace against the target and reset | Pacing, Peers |
| `usage_budget.coordination` | `run` | Coordination | | Peers |
| `release` | none | — | Declares who bumps the version (`release.version_bump`), optional repo release hold paths (`release.hold_paths`), the PR trailers (`release.pr_trailers`) and the release document (`release.doc`); read by the conflict rule, the merge-risk hold, the implementer's PR body and the cache-refresh text, and shown on no panel except the launch gate's `Release contract:` line and, while undeclared, its question | Release contract |
| `roadmap` | `config` | Roadmap | `roadmap.path` writes the generated markdown doc; the same top ranks and held lines appear on the status page and in the launch summary Roadmap row | Roadmap |
<!-- GENERATED by scripts/build.ts from src/references/config-template.md — do not hand-edit -->
