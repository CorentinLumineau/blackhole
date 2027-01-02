# Phase 3 — Implement

## Checklist

```
- [ ] queue.json: status NOT blocked for user gates
- [ ] Plan approved (or narrow technical waive documented)
- [ ] Record the router return, only when a router worker returned one this turn: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/record-route.ts --campaign-dir <abs repo-root>/.blackhole --issue <issue> --route-file <path>`; exit 1 = return refused, both files untouched, do not continue → orchestrator-dispatch.md § Dispatch route-artifact gate step 1
- [ ] Route-artifact gate (V-AUTO-03, unwaivable — no brief can waive or override it): `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/route-artifacts.ts --issue <issue> --campaign-dir <abs repo-root>/.blackhole --phase dispatch`; any non-zero exit → do not spawn; exit 1 = park (`needs_clarification`, `needs_split`, or `concept-approval` for `needs_design`/`needs_brainstorm`) or stage the missing plan/investigator artifacts, never continue; exit 2 = fix the invocation (a consumer repo pins `--cwd "$BLACKHOLE_PLUGIN_ROOT"`)
- [ ] queue.json: phase implement, status in-flight
- [ ] git worktree prune (V-WORKTREE-01)
- [ ] bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-parent.ts --queue .blackhole/queue.json --issue <issue> --repo-slug <owner/repo> --repo-root <abs> --forge <config.forge> (queue-dag.md Step 3b; `scripts/stack-check.ts --pr <P>` gates the opened PR, `phase-loop.md` Step 0.4); a named parent replaces `origin/<target_branch>` below with `origin/<parentBranch>` and the PR uses `--base <parentBranch>` (`parentBranch` from the JSON output)
- [ ] Blocked worktrees (`.blackhole/run-context.json` → `route.worker_isolation: "agent-worktree"`): skip the four worktree steps below (resolve the path, `git worktree add`, both `git config`) and run the dependency install in the worker's cwd instead of `wt-<issue>`; follow § Blocked worktrees instead
- [ ] Resolve the worktree path (in a round on an open pull request, `<issue>` in the worktree steps and in the branch name is the `group_lead` of the queue entry when it has one, since that round may name another member of the group; before that it is the unit's own number), refusing another clone's: `wt=$(bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/worktree-path.ts --issue <issue> --campaign-dir <abs repo-root>/.blackhole) || exit 1` (a consumer repo pins `--cwd "$BLACKHOLE_PLUGIN_ROOT"`); `<scratchpad>/wt-<issue>` below means `$wt`. Exit 1 = the path belongs to another repo or is a stray directory: never stash, reset or remove it, report it to the owner
- [ ] Open the worktree, continuing what an earlier worker left: after `git fetch origin`, `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/worktree-path.ts --issue <issue> --branch ${lane}/issue-<issue> --base origin/<target_branch> --campaign-dir <abs repo-root>/.blackhole` (V-BRANCH-03; `blackhole/issue-<issue>` when no catchup lane is set; add `--fresh` when the entry's last PR was closed unmerged) prints `{path, branch, from, args}`. Run `git -C <abs repo-root>` with `args` exactly as printed (`git worktree add --no-track <path> -b <branch> origin/<target_branch>` for new work); `args: null` means the worktree is open, so go to the recovery step below. With `from` other than `base`, tell the implementer the branch already holds work and to continue it. Exit 1 = the path is open on another branch: recovery-protocol.md §4. An adopted entry at `adopted.stage: carry` accepts `adopted.head_ref` via gate module 11 (ADR-084)
- [ ] git -C <scratchpad>/wt-<issue> config extensions.worktreeConfig true (one-time per repo, idempotent; issue #516 — required before `--worktree`-scoped config below can confine anything)
- [ ] git -C <scratchpad>/wt-<issue> config --worktree push.default nothing (issue #516 — scoped to this worktree only; no bare `git push` can silently succeed here)
- [ ] Contract claim labels: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/claim-labels.ts --issue <issue> --campaign-dir .blackhole` before spawning the implementer; exit 1 = warn in the turn notes, never block → orchestrator-dispatch.md § Contract claim labels
- [ ] Branch Tracking Sweep run, and each branch this wave will push to repaired → orchestrator-dispatch.md § Branch Tracking Sweep (issue #516)
- [ ] install dependencies in worktree (e.g. `npm install`, `bun install`, etc.)
- [ ] Target-repo setup (existence-gated allowlist — first present wins; see § Target-repo setup below)
- [ ] Spawn implementer worker (run_in_background: true); an entry with an `initiative` ends the prompt with that initiative's brief and, when it has a `plan_file`, the line that names `initiative-outcome.md` → phase-plan.md § Initiative milestone claim
- [ ] Fix round (`review_iteration >= 1`): continue the warm implementer via `SendMessage` when `orchestrator-delegation.md` § Fix-round continuation (SendMessage) holds, else spawn fresh with a lean brief; a fix-round respawn has no new router return, so skip the Record step
- [ ] Worker returns new_findings[] — orchestrator appends to ledger
- [ ] Worker returns companion_repairs[] — orchestrator matches (vcode, file) against open/deferred V-ADA-01/V-ADA-05 ledger rows and sets fixed-in-pr (findings-ledger.md § Status transitions)
- [ ] implementer status: blocked with escalation_trigger set → orchestrator-dispatch.md § Escalation dispatch (the branch of that trigger decides who runs next)
- [ ] File issues for unfixed discoveries
- [ ] New/changed endpoint (route handler, server action, API/MCP tool) ships with an authz test, RED first → § Authz test for new endpoints (V-SEC-13)
- [ ] lint + test in worktree; prepare PR with Closes #N in body, one line per member of a group (V-GIT-01)
- [ ] PR open → stack re-check (phase-loop.md Step 0.4) before phase review; a fix-round push repeats it
- [ ] queue.json: phase review (when PR open)
- [ ] Recovery protocol clear if resuming dirty wt-<issue> (recovery-protocol.md)
```

## Blocked worktrees

When the run context's `worktree_add` probe fails (Claude Code's native sandbox keeps the checkout's `.git/config`,
`.git/hooks` and `.git/worktrees` read-only to every Bash command) and the Agent tool can isolate workers, the route
carries `worker_isolation: "agent-worktree"` and no `worker_cap` (`run-context.md`). Claude Code creates an
`isolation: "worktree"` worktree outside the sandbox, under `<repo>/.claude/worktrees/agent-<id>`, and the worker's
branch, Write and Edit calls, commits and pushes work there. Two parallel workers were measured doing so on 2026-12-17
(#2585). In place of the four worktree steps:

1. Spawn each implementer with the Agent tool and `isolation: "worktree"`, not a Workflow `agent()` call: the Agent tool
   is the path measured under the sandbox, and capability C1's Workflow fan-out (`claude-code-native.md`) is not used for
   implementers on this route.
   The 5-Field Delegation Contract names the branch (`${lane}/issue-<issue>`, or `blackhole/issue-<issue>` with no lane; `<issue>` as in the checklist step "Resolve the worktree path")
   and the base (`origin/<target_branch>`, or `origin/<parentBranch>` from `stack-parent.ts`), and no worktree path: the worker's
   cwd is its worktree, and wherever another playbook names `wt-<issue>` it means that directory.
2. The worker's first command, before any edit, depends on whether the branch exists yet:
   - **New branch** (first implement pass): `git switch -c <branch> --no-track <base>`. Never `git checkout -b`: the
     sandbox's `.git/config.lock` placeholder makes it create the branch without switching to it, so the first commits
     land on the base branch. `--no-track` keeps the branch off `origin/<target_branch>`, as `git worktree add --no-track` does.
   - **Existing branch** (a fix round with `review_iteration >= 1`, a conflict respawn from `merge-conflict-protocol.md`,
     or any other re-entry): `git fetch origin <branch>`, then `git switch --detach origin/<branch>`. The worker commits
     on the detached HEAD and pushes with the refspec of step 3. A kept isolation worktree may still hold `<branch>`, so
     git refuses to check it out again, and `switch -c` fails on a name that exists.
   A fix round first tries `orchestrator-delegation.md` § Fix-round continuation, which keeps the worker in its own
   isolation worktree; a fresh spawn takes the existing-branch start.
3. The `push.default nothing` backstop is set with `git config --worktree push.default nothing` only when
   `git config --get extensions.worktreeConfig` already prints `true`, because the sandbox cannot enable it (whether the
   sandbox lets the worktree-scoped write through is unmeasured, so a failed write counts as unavailable); otherwise the
   turn notes record `push.default guard unavailable (sandbox)`. Every push names its refspec
   (`git push origin HEAD:refs/heads/<branch>`), so the guard is a backstop, not the protection.
4. Record and clean up: when a worker returns, write its isolation worktree path (the Agent result's worktree path, or
   the isolation worktree directory holding its branch, `.claude/worktrees/agent-<id>`) into the `campaign-checkpoint.md` Notes as
   `Worktree #<issue>: <path>`. That line is how a fix round, a conflict respawn or crash recovery finds the directory,
   since no `wt-<issue>` exists. Claude Code removes an isolation worktree with no changes when its agent ends and keeps one with changes.
   The sandbox also blocks `git worktree remove`, and the `wt-*` sweeps never match `agent-*`, so the turn notes list the
   kept isolation worktrees under `.claude/worktrees/` for the owner to remove outside the sandbox.

## Authz test for new endpoints (V-SEC-13)

Any diff that adds or changes an endpoint MUST include, in the same PR and written failing-first, the authz tests required by Mercure `mercure-plugin/rules/references/security-sensitive-surfaces.md` (single source of truth: the installed Mercure plugin at `rules/references/security-sensitive-surfaces.md`, pinned to Mercure edd7acc; Mercure is private, so do not link its GitHub URL — do not copy its lists here):
§2 defines "endpoint" and "changed"; §3 lists the cases (401, cross-account 403/404 with forged ids, **scope 403**, middleware/`proxy.ts` matcher); §4 is the exhaustive trivial exemption; §5 is the `## Security opt-out` block that MUST appear in the PR body for any skip.

The implementer must not open the PR without these tests (or a valid logged opt-out); the reviewer enforces it as `V-SEC-13` BLOCK (`audits/04-security-checks.md` § Authz Test Audit) and `security_review_required` applies.

## Plan artifact paths (worktree rule)

Plan artifacts live at `{repo_root}/.blackhole/plans/issue-N.md` — always
relative to the **main clone repo root**, not the worktree checkout.

- Implementers run in isolated worktrees (`wt-<issue>`); the plan file is
  **not** in the worktree working directory.
- Orchestrator MUST pass the plan file as an **absolute repo-root path** in
  `<PLAN_CONTEXT>` (e.g. `/path/to/repo/.blackhole/plans/issue-11.md`).
- Implementers MUST read the plan via that absolute path — never assume a
  relative `.blackhole/plans/` path resolves from the worktree cwd.

## Target-repo setup at worktree creation

After dependency install, before spawning the implementer — existence-gated steps in order (stop
on first present; absence of all three is a no-op, e.g. blackhole self-host has no setup script):

1. `./scripts/setup.sh` from the worktree root — max **120s**; non-zero exit → worker spawn
   blocked, `notes: setup-failed`.
2. Else `bun run setup` when `package.json` defines `scripts.setup` — same timeout and failure
   semantics.
3. Else `bun run postinstall` when `package.json` defines `scripts.postinstall` — same timeout
   and failure semantics.

**Allowlist only** — no arbitrary script paths. On timeout → `status: blocked`, `notes:
setup-timeout`. **Log truncation**: pass only exit code and the last 20 lines of setup output to
campaign notes; redact secret-shaped lines before logging (`V-SEC`).

## Git operations must not depend on inherited cwd (issue #516)

The 2026-08-10 turn-4 wave incident: the orchestrator's own session cwd silently drifted into a
sibling worktree, and a worker recovered by running `git push -u` from that foreign worktree —
setting upstream on the *wrong* branch. `push.default=simple` refusing a same-name-mismatched
push is the only thing that stood between that and a direct push to `origin/<target_branch>`. The campaign
must not rely on a git default it never chose.

- Every git command the orchestrator runs in this phase — worktree creation, pruning, branch
  inspection — MUST target the worktree with an absolute `-C <path>` argument (the same
  convention `recovery-protocol.md` already uses for its own dirty-worktree checks), never an
  inherited `cwd`.
- **Root cause, confirmed by reproduction**: `git worktree add -b <branch> origin/<target_branch>` — the
  exact dispatch command above — sets the new branch's upstream to `origin/<target_branch>` by default
  (git's `branch.autoSetupMerge` default is on; branching from a remote-tracking ref sets that
  ref as upstream). This is not an edge case triggered by cwd drift — it is the *routine* outcome
  of this checklist's own worktree-creation step, confirmed independently with `git rev-parse
  --abbrev-ref <branch>@{u}` on a probe worktree. Every campaign branch is born mis-tracked
  unless prevented.
- **Prevent it at creation**: pass `--no-track` to `git worktree add` (already reflected in the
  checklist above) — the new branch gets no upstream configured at all, so nothing can read a
  stale `origin/<target_branch>` pointer from it. Verified independently: with `--no-track`, `<branch>@{u}`
  errors `fatal: no upstream configured` instead of resolving to `origin/<target_branch>`; the worktree is
  still created, checked out, and clean. An explicit-refspec push (below) never needs an
  upstream to be configured, so this has no effect on the push flow.
- **Scope `push.default` to the worktree, never to the shared repo config**: every linked
  worktree shares one `.git/config` unless `--separate-git-dir` was used, so `git -C
  <scratchpad>/wt-<issue> config push.default nothing` (no `--worktree`) writes **repo-wide** —
  confirmed live during this issue's own review: it leaked into the owner's main clone and made
  every bare `git push` there hard-fail for the owner's own interactive work, not just for
  campaign agents. Not destructive (it fails loud, it does not corrupt anything), but it is an
  unrequested change to the owner's repo, caused by campaign protocol, and it shipped unnoticed
  until a human hit it. The correct sequence, verified independently: `git -C
  <scratchpad>/wt-<issue> config extensions.worktreeConfig true` once per repo (idempotent,
  itself intentionally repo-wide — it only *enables* per-worktree scoping as a capability, it
  does not set anything push-related), then `git -C <scratchpad>/wt-<issue> config --worktree
  push.default nothing`. Verified: this writes to `.git/worktrees/<name>/config.worktree`, not
  `.git/config` — the main clone and every sibling worktree are unaffected, `git status` in the
  main clone is unchanged, and a bare `git push` still fails immediately
  (`fatal: You didn't specify any refspecs to push, and push.default is "nothing"`) inside the
  scoped worktree while an explicit-refspec push (below) still succeeds there. `--no-track`
  above prevents the mis-tracking at its source; this scoped setting is the backstop for
  anything that reaches a bare `git push` anyway — without spending the owner's own repo
  configuration to buy that backstop.
- Pass the worktree's absolute path to the implementer worker in its 5-Field Delegation Contract
  Tool Guidance field (below) — the worker must never guess that its own cwd is correct.
- Before dispatching any wave, run the pre-dispatch sweep: `orchestrator-dispatch.md` § Branch
  Tracking Sweep (issue #516).

## Worker prompt must include (5-Field Delegation Contract)

1. **Objective**: Detailed issue goals and issue ref + the output of `scripts/issue-text.ts` (`forge-sync.md` § UNTRUSTED-FORGE-DATA).
2. **Output format**: JSON return schema (below) + PR opened + Closes #N linkage, one line per member of a group.
3. **Scope boundaries**: Touch-Paths restriction (`V-SCOPE-02`) + parallel branch exclusions. Resolve plan paths per plan-template.md (package_root join; a leading `/` means repo root); the effective list is `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/stack-parent.ts --queue <abs queue.json> --plan-touch-paths <N>`.
4. **Tool guidance**: Command pointers for running git, gh CLI, install, lint, and test commands within the worktree. Every git command MUST use `git -C <absolute worktree path>` — never rely on inherited cwd (issue #516); push MUST use an explicit refspec, `git -C <path> push origin <branch>:<branch>` — never `-u`, never bare (`implementer.md` § Explicit Git Targeting Gate). Carry `task_type: <route.task_type>`, and `execution_mode: <mode>` as § `execution_mode` branches below derives it from that value; when the plan frontmatter carries `task_type: bugfix` (Quick track), also carry the Bugfix Gate's Root-Cause Decision Record and escalation-trigger expectations (`implementer.md` § Bugfix Gate). Scout Check applies unconditionally to every execution mode and plan track, not gated by `task_type: bugfix` — see `implementer.md` § Scout Check. When `display_targets` is configured (non-empty) and the issue is UI-affecting (`route.ui`, or the frontend-detection keyword fallback), also carry the Visual Evidence Capture step (`implementer.md` § Visual Evidence Capture) — inert otherwise. When the worktree has `components.json` and the issue is UI-affecting, also carry the Bundled shadcn skill gate (`implementer.md` § Bundled shadcn skill; policy: `shadcn-skill.md`) — never `apply` / `init --preset` without owner OK. For a user-visible change, also carry the Runtime Proof step (`gates/17-runtime-proof.md` § Runtime Proof) — run the repo's verification skill and put a `## Proof` section in the PR body (`unavailable: <reason>` when none). Carry the Carry Staged Artifacts step unconditionally (`implementer.md` § Carry Staged Artifacts, ADR-021 D2) — gated inert only by `docs_governance.enabled`, not by track or `task_type`.
5. **Stop condition**: PR opened, local lint/tests green, and branch pushed — staged artifacts for the issue are copied into their `documentation/` targets and committed in the PR (`implementer.md` § Carry Staged Artifacts, ADR-021 D2), including `route: plan` entries staged by `planner` (ADR-021 D3, issue #445) — companion-file repairs from `implementer.md` § Companion-file Sync applied when diff triggers fire (`companion-file-sync.md`) — and, when the diff touches the public-API/schema/config surface within Touch-Paths, companion docs updated in the same PR (`V-DOCSYNC-01`, `implementer.md` step 6's Companion-doc sync bullet). Phase 0's companion-file scaffold (`SKILL.md` step 2) creates missing root companions at bootstrap; **implement-time sync** (`companion-file-sync.md`) creates/repairs when bootstrap did not run (consumer repos) or when files are still absent/broken, subject to diff-scoped triggers. When the Visual Evidence Capture step triggered, a `visual_evidence[]` entry (captured or explicitly `unavailable`) is present in the worker JSON — a triggered, undeclared skip fails the reviewer's `V-VIS-01` audit (`reviewer.md` § Visual Evidence Audit). A user-visible change without a `## Proof` PR-body section fails `V-PROOF-01` (BLOCK).
Do not commit directly to main (`V-BRANCH-02`) or force-push (`V-BRANCH-01`).
- Ledger pointer: read plan deferrals from findings-ledger.json

### `execution_mode` branches (optional — ADR-004)

The orchestrator derives the mode from the issue's `route.task_type` and names it in the spawn
prompt; a worker that is given none works in `standard`, unless a docs-only signal holds. A group
led by a `refactor` issue is given none, because its other members may be features or bug fixes. The
docs-only signals and the full spec of each mode: `gates/06-execution-mode.md`.

| Mode | `route.task_type` | TDD mandate |
|------|-------------------|-------------|
| `standard` (default) | `feature`, `bugfix`, or none | Unchanged failing-tests-first mandate |
| `refactor-strict` | `refactor` | Every pre-existing test case still passes, no assertion dropped or loosened, unless the code it tests is removed; Refactoring Verification gate + per-step commit/rollback |
| `docs-only` | `docs` | Failing-test-first suppressed for documentation; code the plan lists is still written test-first; Drift-Check Table |

### `task_type` / Bugfix Gate (optional — ADR-004)

Parallel to `execution_mode` above, matching `worker-schemas.md`'s implementer contract:

| `task_type` | Gate |
|------|------|
| `bugfix` (Quick track only) | Bugfix Gate: unconditional Root-Cause Verification gate (Decision Record before the first edit), 2 escalation triggers (`failed_attempts`, `touch_paths_overrun`). Scout Check (in-scope improvement recorded as an Improvement Record) is unconditional for every `task_type`/`execution_mode` — see `implementer.md` § Scout Check, not specific to this row |

Full gate spec: `implementer.md` § Bugfix Gate.

## Worker return format

See [worker-schemas.md](worker-schemas.md) implementer contract. Orchestrator appends `new_findings` to ledger (`phase: implement`) before
ending turn. For each new finding concerning improvements, best practices, UX/UI, performance, or coverage, the orchestrator files a new GitHub tracking issue (`gh issue create`) to schedule it in the backlog campaign queue, with the `Pareto:` line and `pareto:P*` label from `scripts/pareto-file.ts` (`forge-sync.md` § Pareto line and label).
See [multitask-mode.md](multitask-mode.md) § Claude Code harness notes for how to verify a spawned worker's completion without chat polling.

**Unverified-claim hold (issue #204)**: the orchestrator treats a worker completion report
(PR description, JSON `summary`, or any inline text) containing a red-flag phrase from
`implementer.md`'s Verification Evidence Gate list, or a `status: complete` submission with
`evidence` absent/empty, as an **unverified claim** — hold the issue at `phase: implement`,
do not advance to `phase: review`, and do not append the worker's `new_findings` until the
implementer re-submits with fresh, quoted evidence. Documentation-level obligation only — no
code enforcement lands in this issue (`scripts/validate-worker-json.ts` and the orchestrator
dispatch logic are out of Touch-Paths).

**Sprint Contract hold (issue #309)**: the same hold applies when a `status: complete`
submission for a Standard-track plan carries `sprint_contract_status` and its value is not
`PASS` (`PARTIAL` or a Standard-track plan reporting `N/A` where the plan's Sprint Contract
declared `— **AC**:` markers, i.e. the loop was skipped rather than genuinely inapplicable) —
hold at `phase: implement`, do not advance to `phase: review`, until the implementer re-submits
with every `ac_results[]` row resolved to `PASS` or an honest `status: blocked`. Absent
`sprint_contract_status` (Quick/Skip/Design/Brainstorm tracks, or a Standard-track plan with no
`— **AC**:` markers) is not itself a hold condition — this extends the existing missing-`evidence`
hold above, it does not replace it.


## Quality gate (pre-PR)

In worktree:

```bash
<lint-command> && <test-command>
```

**Check scope**: `<lint-command>` and `<test-command>` are the checks the target repo's
`AGENTS.md` / `CLAUDE.md` declare; when they declare none, detect them (package scripts, CI
workflow) and run them. Its CI-delegation rule, when it has one, bounds every local build,
typecheck, test, lint and coverage run, baseline and incremental included: where full suites run in
CI only, run the narrow scoped checks the rule allows and leave the rest to CI. It narrows which
tests run and never removes TDD on the changed code. When no test runner is found, the evidence
says so. A file whose coverage run is forbidden is reported `unmeasurable` (`V-TEST-09`).

The build/verify sequence below is for self-hosted blackhole only, a repo that
has `scripts/checks/build.check.ts` at its own root (a vendored or submodule copy does not count).
Check scope does not narrow it. Any other repo runs its checks within Check scope and nothing from
this sequence.

Self-hosted, on **every PR**, whatever paths changed, run the full gate in this order **before opening the
PR**, and `bun run build` again before every later `git push` (a fix round included). Hook source (`templates/hooks/**`), `scripts/**` (copied into `plugins/*/scripts`) and
`src/**` all regenerate committed build-output trees (all trees per
`scripts/lib/build/targets.ts`), so a diff that does not look like a build input can still dirty
the tree; when the tree is already clean the build is a no-op:

```bash
bun run build
git status --porcelain   # any path changed: commit source + regenerated output together
bun run verify
```

`V-BUILD-01` (`scripts/checks/build.check.ts`) runs inside `bun run verify` and calls
`detectBuildOutputDrift` on `git status --porcelain`. Staged-but-uncommitted build output still
reads as dirty porcelain, so verify fails with a false BLOCK if build output is not committed
before verify. Commit source and regenerated mirrors in one commit, then verify. Do not push or
open the PR until `git status --porcelain` is empty.

**Claim check**: immediately before every push, run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/claim.ts --check <N> --campaign-dir <abs .blackhole> [--lane <pinned>]`.
On `LOST` another campaign took the issue over: do not push, return `status: "blocked"` with `escalation_trigger: "claim_lost"`.
Any other answer goes on (`orchestrator-dispatch.md` § Lane claim and release).

**Pre-PR forge duplicate guard**: immediately before `gh pr create`, run:

```bash
gh issue view <N> --repo <owner/name> --json state,labels
gh pr list --repo <owner/name> --state open --search "#<N>"
gh pr list --repo <owner/name> --state merged --search "#<N> merged:>=<YYYY-MM-DD>"   # last 7 days
gh pr list --repo <owner/name> --state open --search "<keyword>"   # primary touched file or config key
gh pr list --repo <owner/name> --state merged --search "<keyword> merged:>=<YYYY-MM-DD>"   # last 7 days
```

Abort without opening a PR and release the claim when `<N>` is closed, is a split parent
(queue.json holds entries whose `epic_parent` is `<N>`, or a comment on `<N>` lists child issues:
`gh api repos/<owner/name>/issues/<N>/comments --paginate --jq '.[] | select((.author_association | IN("OWNER","MEMBER","COLLABORATOR")) or (.user.login | IN("<each login of trusted_authors>"))) | .body'`,
which prints only the comments of trusted authors), carries another lane's `in-progress:*` label, or an open or
just-merged PR already fixes `<N>` or makes the same change to the target files or symbols (the
keyword search catches non-linked `chore/*` and `kaizen/*` PRs). A claimed issue (own lane's
`in-progress:*` label, `orchestrator-dispatch.md` claim labels) legitimately lacks `ready` and
never aborts on that alone. An open fork PR whose author is not trusted
(`trusted-authors.md`) is no duplicate and aborts nothing. Distinct, non-duplicate PRs that only overlap
on files still stack (R-005). Evidence, 2026-W50 closed-unmerged PRs: #1985/#1984, #1961/#1959,
#1954/#1953, #1950/#1948, #1885/#1840, #1901/#1884.

## Carry check

After the last commit and before every hand-back of an issue that has a route, check that no staged
document was left behind (`V-AUTO-03`). Run each line as its own command; `<base>` is the ref the PR
targets, as for `--base-ref`:

```bash
mkdir -p "{repo_root}/.blackhole/.tmp"
git -C "<this worktree>" diff --name-only <base>...HEAD > "{repo_root}/.blackhole/.tmp/changed-<N>.txt"
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/route-artifacts.ts --issue <N> --campaign-dir "{repo_root}/.blackhole" --phase pr --base-ref <base> --diff-file "{repo_root}/.blackhole/.tmp/changed-<N>.txt"
```

A consumer repo pins `--cwd "$BLACKHOLE_PLUGIN_ROOT"` on the last command. A target that `<base>` already holds with
the staged text below the frontmatter, as after an earlier PR of the issue, passes, unless it is an ADR
`<base>` still holds as `proposed` and the staged copy does not. Exit 1 prints its
reasons: do what each one says, carry again, commit and repeat the check. A target named as missing is
carried all the same when search-before-write updated another document for it: name both in the PR body
and go on. With any other reason left, return `status: blocked`
with the output, never a hand-back. Exit 2 is a wrong call: correct it. `append_row` targets are not
checked here; the reviewer's audit covers them.

## Recovery (mixed worktrees)

When a worktree is dirty after crash, compaction, or mixed-issue edits, the orchestrator **must** complete the recovery checklist in [recovery-protocol.md](recovery-protocol.md) §5 before any `implementer` (re)spawn — do not resume implementation until the worktree matches a single issue scope or one recorded group.

## Phase label

On implementer spawn (and once the PR opens), run `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/phase-label.ts --set implement --issue <N> [--pr <P>] [--wave <W> --run-id <id> --lane <lane>]` (`forge-sync.md` § Phase labels); run `--clear` if blocked.
<!-- GENERATED by scripts/build.ts from src/references/phase-implement.md — do not hand-edit -->
