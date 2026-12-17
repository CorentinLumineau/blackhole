---
description: blackhole protocol — Multitask Mode, five phases, clarify all sizes, never-drop findings
globs:
alwaysApply: true
---

# Blackhole Protocol

When this repo has `.blackhole/config.json` or the user asks to
finish/run the backlog campaign, follow this protocol.

## Entry
{{#cursor}}
- **Entry (detect-don't-assume):** `@coordinator run the campaign` **or** `/goal run blackhole until empty` when `/goal` is visible; on Cloud, `CreateGoal` when attached to the session schema — else Pattern B (`coordinator` → background `orchestrator`)
- Skill: `{{AGENT_DIR}}/skills/blackhole/SKILL.md`
- Flow: `{{AGENT_DIR}}/skills/blackhole/references/multitask-mode.md` · native mapping: `claude-code-native.md` Cursor appendix
{{/cursor}}
{{#claude}}
- **Use `/goal`** or Multitask Mode: `coordinator` → spawns
  `orchestrator` in background
- Skill: `{{AGENT_DIR}}/skills/blackhole/SKILL.md`
- Flow: `{{AGENT_DIR}}/skills/blackhole/references/multitask-mode.md`
{{/claude}}
{{#skills}}
- Use Multitask Mode (coordinator + background orchestrator) or a direct orchestrator session
- Skill: root `SKILL.md`
- Flow: `references/multitask-mode.md`
{{/skills}}
{{#gemini}}
- **No `/goal`** — use Multitask Mode: `coordinator` → spawns
  `orchestrator` in background
- Skill: `{{AGENT_DIR}}/skills/blackhole/SKILL.md`
- Flow: `{{AGENT_DIR}}/skills/blackhole/references/multitask-mode.md`
{{/gemini}}
{{#codex}}
- **Use `/goal`** or Multitask Mode: `coordinator` → spawns
  `orchestrator` in background
- Skill: `codex-skills/blackhole/SKILL.md`
- Flow: `codex-skills/blackhole/references/multitask-mode.md`
{{/codex}}

Coordinator routes only; orchestrator runs five phases; workers implement.

## Five phases (binding)

Handle → Plan → Implement → Review → Loop.

Playbooks: `{{AGENT_DIR}}/skills/blackhole/references/phase-*.md`

## Clarify — all issue sizes

- `AskQuestion` on product, UX, data, destructive ops, **any ambiguity**
- Size label does **not** skip clarification — see `clarify-gates.md`
- `status: blocked` while waiting on user; no implement workers until unblocked
- Auto-proceed only when AC complete and scope is one reviewable PR

## Split — not only epics

- Split when not one comfortable reviewable PR — see `issue-splitting.md`
- Applies to `size:xs` through `size:xl`
- User sign-off on split plan when non-obvious

## Never drop findings

- Every V-code → `findings-ledger.json`
- Deferral: `gh issue create` first, then `deferred_to_issue`

## Native forge sync

- Automatic at bootstrap and every orchestrator turn — never ask to sync
- New GitHub issues ingested into `queue.json` silently

## Orchestrator discipline

- One PR per issue; coordinator never implements or merges
- Review: `reviewer` → `scripts/review-aggregate.ts` → ledger (see `review-core.md`)
- File new issues for discoveries (bugs, refactors, quick wins)
- A step whose output is a pure function of files or JSON is a `bun run scripts/<name>.ts` invocation; prose holds only judgment (ADR-003).

## Branch & Worktree Hygiene (V-BRANCH, V-WORKTREE)

- **No direct commits to main**: Workers must checkout into dedicated, isolated git worktrees (`wt-<issue>`, or an Agent isolation worktree when `route.worker_isolation` is set: `phase-implement.md` § Blocked worktrees) and push to branches named `${lane}/issue-N` when `catchup.lane` / `--lane` is set, otherwise `blackhole/issue-N` (`V-BRANCH-02`, `V-BRANCH-03`). Direct commits or force-pushes to `main`, `master`, or `release/*` are strictly blocked (`V-BRANCH-01`).
- **Automated pruning**: The orchestrator must run `git worktree prune` and `git fetch --prune` at the start and end of every turn to clean up stale worktrees and local branches whose upstream PRs have merged (`V-WORKTREE-01`).
- **Removal safety refusal**: Before any `git worktree remove` — mergeable-PR release, post-merge cleanup, or manual pruning alike — check `git -C <worktree> log @{u}..HEAD`. `git worktree remove` only refuses on a dirty working tree; it does not refuse on committed-but-unpushed history, so a merged PR does not by itself prove the worktree is safe to delete (local HEAD may have advanced past what the PR merged, e.g. a post-push rebase or a commit made after the last push). Non-empty output refuses the removal until that history is pushed or cherry-picked elsewhere. The automated form of this rule is `assessWorktreeRemoval` (`scripts/lib/worktree-removal.ts`), shared by every sweep that removes a worktree. Full procedure and the stale-cleanup example: `recovery-protocol.md` §4 "Stale cleanup" row, §6(c). No hook enforces this: Claude Code auto mode prompts before a destructive removal, and the push-first rule is prose (`documentation/decisions/ADR-061-lean-pretooluse-hooks-on-auto-mode.md`).
- **Installed plugin cache refresh**: a host's installed plugin copy is version-keyed, so a merged fix to a shipped hook or script stays inert until the version is bumped and the plugin is reinstalled; follow the host's plugin-update procedure.
{{#claude}}- **Installed plugin cache refresh (#800, ADR-030)**: the Claude Code plugin cache
  (`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/...`) is **version-keyed, not
  content-addressed** — a merged fix to `templates/hooks/**` ships inert to every existing
  installation until the version is bumped and the plugin is reinstalled (confirmed empirically:
  issue #800's three merged hook fixes, #761/#774/#777, were absent from the installed copy while
  both it and the repo build reported the identical version string). Refresh path: when the
  repo's `release.version_bump` is `at-cut` (the default, `config-template.md`), the next
  cadence cut (every `CADENCE_THRESHOLD` merged PRs, or a maintainer force) bumps the version, then `/plugin marketplace update <name>` and the
  reinstall below pick it up; under `per-pr`, bump
  `package.json`'s `version` → `bun run build` (regenerates every version-carrying manifest
  `VERSIONED_MANIFESTS` in `scripts/lib/build/manifests.ts` lists, `.claude-plugin/plugin.json`
  included) → `/plugin marketplace update <name>` → reinstall the
  plugin. Same-version reinstall's cache-refresh semantics are undocumented by the platform
  (`.blackhole/plans/issue-800-research.md` § Assumption Audit) — when in doubt, use the
  documented unconditional fallback instead: `rm -rf ~/.claude/plugins/cache`, restart Claude
  Code, then reinstall. `pluginVersionWarning` (`scripts/lib/plugin-drift.ts`) surfaces a
  running plugin older than an installed one; `pluginUpdateWarning` (`scripts/lib/plugin-update.ts`)
  surfaces a running plugin older than the newest `v*` release tag (`scripts/plugin-update-signal.ts`,
  refreshed each orchestrator turn per `blackhole-state.md` § Plugin-Update Signal). **Local-only**: on a machine the run
  context marks ephemeral (`state_store: branch`), the plugin is installed fresh for each session,
  so there is no stale cache to refresh.{{/claude}}

## Merge & Linkage Gate (V-GIT)

- **Mandatory Issue Linkage**: Every PR body generated by a worker must contain a keyword link (e.g., `Closes #N` or `Fixes #N`) pointing directly to its GitHub issue (`V-GIT-01`); a slice that must leave its parent open may use `Part of #N` or `Follows #N` instead (`phase-review.md` § Audit Checklist Extensions). Merging a PR without this linkage is a BLOCK violation.

## Kaizen Hunt (V-HUNT)

Opt-in proactive discovery loop (ADR-006): when the `kaizen` block is absent or
`kaizen.enabled: false`, hunting is a no-op and current behavior is preserved — this
section only applies when a campaign has explicitly opted in.

- **Verification before filing**: Every hunt-origin finding must pass a `CONFIRMED`
  verification re-check before it may be filed as an issue. Filing from an unverified
  finding is a BLOCK violation (`V-HUNT-01`).
- **Pareto + bug-severity-floor gate**: Filing follows the same `V-PARETO-03` gate
  (`Priority = Gain * (11 - Effort) >= 30`) as every other discovery, plus a
  floor override — a `kind: bug` finding with `severity: BLOCK` or `HIGH` always files
  regardless of computed Priority. A filed issue carries the `Pareto:` body line and the
  `pareto:P*` label from `scripts/pareto-file.ts` (`forge-sync.md` § Pareto line and label).
- **Caps, dedup, never-drop**: Each wave files at most `10`
  issues; findings already matching an open `[Kaizen]` issue or ledger row are
  deduplicated, never re-filed. Exceeding the per-wave cap, or filing below
  the `30` floor without the bug-severity-floor override, is `V-HUNT-02` (WARN) —
  excess above-floor findings stay `open` in the ledger for a future wave, never dropped.
- **Where hunting is activated and run**: Kaizen activation, kinds, trigger, and caps are
  confirmed once per campaign in `coordinator.md` § Bootstrap preflight, step 5
  ("Kaizen"). A wave can also be dispatched manually at any time via the `hunt [kind]`
  SKILL mode, independent of the configured trigger.

## Campaign state vs. agent handoff dirs

Campaign protocol state lives **only** under `.blackhole/*` (SSOT):

- `queue.json`, `findings-ledger.json`, `config.json`, `plans/issue-N.md`

The following are **not** blackhole protocol state:

- `.agents/orchestrator/`, `.agents/worker_*/`, `.agents/explorer_*/` — ephemeral
  session handoff dirs from individual agent runs; safe to ignore for queue/ledger
  mutations.
- `.agents/build/agents/`, `.agents/build/rules/`, `.agents/build/skills/` — **build
  outputs** from `bun run build` (Antigravity workspace target, built by default —
  ADR-007 T2; `--gemini`/`--all`/`--no-codex` are deprecated no-op aliases scheduled for
  removal next release); edit `src/` and rebuild, do not hand-edit.

Handoff dirs share the `.agents/` parent with build output but are separate namespaces.
Never treat handoff dirs as a substitute for `.blackhole/` state.

## Plan Touch-Paths & API Drift (V-SCOPE, V-API)

- **Touch-Paths compliance**: Implementation workers must restrict code modifications to the touch-paths defined during the Phase 2 Plan (`V-SCOPE-02`). General refactoring of untouched files or unrelated code changes is blocked.
- **API Contract compliance**: Any modification that alters public interfaces, database schemas, or configurations in a way that diverges from the planned specification is blocked as drift (`V-API-01`).

## On-Demand References

Load these references only when their trigger applies (never paste whole tables into prompts):

- **V-codes** (`{{AGENT_DIR}}/skills/blackhole/references/blackhole-vcodes.md`): when citing or looking up a V-code severity or rule — query via `grep -nF 'V-<FAMILY>-' {{VCODES_PATH}}` rather than reading the full table.
- **Campaign state protocol** (`{{AGENT_DIR}}/skills/blackhole/references/blackhole-state.md`): when reading or mutating `.blackhole/` state (`queue.json`, `findings-ledger.json`, `config.json`, `staged/`, or `archive/`).
- **Documentation governance** (`{{AGENT_DIR}}/skills/blackhole/references/doc-governance.md`): only when `docs_governance.enabled` is `true` and creating or updating files under `documentation/` (inert when disabled).
