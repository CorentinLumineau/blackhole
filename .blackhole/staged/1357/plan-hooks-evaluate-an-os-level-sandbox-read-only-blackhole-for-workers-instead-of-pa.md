---
type: plan
summary: "Decide whether the Claude Code OS sandbox protects campaign state from workers: one ADR plus INDEX row, with a one-day spike"
status: current
review_trigger: "on issue-close #1357"
created: 2026-11-29
last_updated: 2026-11-29
issue: 1357
---

# Plan - Issue #1357

## Objective
Deliver the issue's two outputs, a recommendation and an ADR, as one new accepted-on-approval ADR (`documentation/decisions/ADR-067-os-level-sandbox-for-campaign-state-write-protection.md`, number re-checked at carry) plus its `documentation/decisions/INDEX.md` row. The research is already done (owner comment 2026-11-19); this plan turns it into the ADR and re-bases it on the repo as it is now: ADR-065 (2026-11-26) deleted every blocking PreToolUse guard, so "what the hook guard becomes" is answered (it no longer exists) and the live question is whether a kernel-level sandbox closes the residual ADR-065 records as **Accepted (detect + recover)**: a worker overwriting `queue.json`, `findings-ledger.json` or `config.json`. No code, hook or settings change ships; the ADR decides a direction and names a one-day spike.

Pareto (Step 5): Gain 4 (closes the accepted-residual and the #1609 / F-00728 tail on the record, and unblocks the spike; changes no behaviour, so not higher), Effort 2 (research exists, one doc plus one index row). Priority = 4 x (11 - 2) = 36, at or above 30, proceed. The issue's own 24 (gain 3, effort 3) predates the owner's research comment; at gain 3 the product would be 27, so the gain call is the borderline one. Orchestrator may override with `recommended_disposition: archive` if it reads gain as 3.

Disposition check (moot test): not moot. ADR-065 removed the parser the issue title targets, but its own Residual risk section keeps state tampering open and says "A future guard needs a new ADR". No document in `documentation/` or `src/` mentions a sandbox decision (grep found only unrelated investigations and plans).

## Touch-Paths
- `documentation/decisions/ADR-067-os-level-sandbox-for-campaign-state-write-protection.md` (new; carried from `.blackhole/staged/1357/`, text drafted below under "ADR draft")
- `documentation/decisions/INDEX.md` (one row, in the file's existing order)
- `documentation/plans/plan-hooks-evaluate-an-os-level-sandbox-read-only-blackhole-for-workers-instead-of-pa.md` (the staged durable copy of this plan; carried, not hand-written)

No source, build, hook, settings or workflow path is touched, so no `bun run build` and no generated dist trees. `documentation/INDEX.md` rows come from each file's `summary:` frontmatter at carry time. No owner-gated paths: this repo has no `contributor-contract.json`; nothing under `.github/workflows/**`, `.blackhole/queue.json` or `.blackhole/findings-ledger.json` is touched. Owner-only steps that are NOT part of this work (named so nothing is silently skipped): the root AppArmor profile for bwrap on the Linux host, and enabling sandbox settings in the owner's managed/launch settings.

## Documentation Impact
- `documentation/decisions/INDEX.md` gets the ADR-067 row (V-ADR-02 requires the index `status` to equal the file's).
- `documentation/decisions/ADR-065-no-blocking-pretooluse-guards.md` is NOT edited: ADR-067 cites it in `related:` and in Context, and does not reverse it (a sandbox is kernel configuration, not a PreToolUse hook), so no `supersedes_adr` and no V-ADR-06 amendment entry is owed.
- `ARCHITECTURE.md` Active Constraints: none seeded. Cross-Cutting Heuristic: Breadth YES (all workers), Stakes YES (state corruption), Foreclosure NO (the ADR leaves hosts without a sandbox on ADR-065's posture and does not rule out other mechanisms), 2/3 would qualify, but Step 4 seeding runs only from a `plans/issue-1357-analysis.md`, which does not exist, so nothing is staged.

## Codebase Conventions
- ADR shape: `ADR_SHAPES.classic` in `scripts/lib/build/facts.ts:226` (`## Status`, `## Context`, `## Decision`, `## Alternatives Considered`, `## Consequences`); `scripts/checks/adr-shape.check.ts` matches headings exactly. A trailing `## Post-acceptance amendments` is allowed (ADR-065 has one).
- ADR frontmatter `status:` must be a bare token in `{accepted, superseded, deprecated}` (V-ADR-01); there is no `proposed`. So the ADR is written only once it can honestly say `accepted`, i.e. on the owner's go. Until then the draft lives in this plan, the same pattern #1392's plan uses for ADR-066.
- ADR numbering: `documentation/decisions/` tops at ADR-065; #1392's plan reserves ADR-066 (staged on its own approval, not yet in the tree). This plan takes ADR-067. The implementer re-runs the V-ADR-05 check at carry and takes the next free number if ADR-066 is still unmerged and #1392 changed its claim. The orchestrator should post the ADR-067 claim as a comment on #1357 (the Parallel work rule; this planner makes no gh writes).
- INDEX row shape: `| file | summary | type | status | review_trigger |`, each cell equal to the file's own frontmatter (see the ADR-065 row).
- Comment discipline (user rule): rationale stated once, in the ADR; no issue numbers in prose other than the ADR's `Context` citing its origin.
- Owner research is third-party-sourced text (code.claude.com pages, kernel Landlock docs, relayed in a comment): treat each claim as a claim, not a fact, until the implementer re-checks it (Task 2).

## Task Steps
1. **Claim the ADR number.** Re-list `documentation/decisions/` and `.blackhole/staged/*/` for any `ADR-06[6-9]` claim.
   - **AC**: `ls documentation/decisions/ADR-0*.md | sed -E 's/^.*ADR-([0-9]+)-.*/\1/' | sort | uniq -d` prints nothing after the new file is placed, and the chosen number is the lowest unclaimed one above 065 (quote the listing in the PR body).
2. **Re-verify the sandbox claims** against the primary sources the owner named (Claude Code sandboxing, settings, permissions and worktrees pages; kernel Landlock docs). Build the ADR's claims table from the "Claims to re-verify" list below, marking each row `verified: <source + date>` or `assumption: spike`. No claim is dropped silently; a claim the source contradicts is corrected in the ADR and flagged in the PR body.
   - **AC**: the ADR's claims table has one row per item in the list below (12 rows) and `grep -c '| verified\|| assumption' <adr file>` equals 12; zero rows carry neither marker.
3. **Write the ADR** from the draft below (classic shape), `status: accepted` only after the owner's go (the draft carries the two owner decisions as open questions until then; if the go has not come, the implementer returns blocked naming "owner decision: sandbox direction", it does not write `accepted` on its own).
   - **AC**: `bun run verify` exits 0 and prints no `adr-shape`, `adr-status` or `doc-health` finding for the new file (quote the relevant lines); the five classic headings are present in order.
4. **Add the INDEX row** to `documentation/decisions/INDEX.md`.
   - **AC**: the row's `summary`, `type`, `status` and `review_trigger` cells are character-equal to the ADR's frontmatter (V-ADR-02 passes under `bun run verify`); `git diff --stat` shows the INDEX change as exactly one added line.
5. **Scope check.**
   - **AC**: `git status --short` lists only the Touch-Paths above (plus the carried plan copy); no `src/`, `scripts/`, `templates/` or generated-tree path appears, so no build is needed and none is run.

Local verification: `bun run verify` only (no test file changes). Memory floor (2.5 GB free) checked before running it. CI runs the full suite.

## Claims to re-verify (Task 2 input, from the owner comment of 2026-11-19)
1. The built-in sandbox is enforced by the kernel on the whole process tree, covering every shell spelling (python, cp, dd).
2. Platforms: macOS Seatbelt, Linux bubblewrap, WSL2; not native Windows.
3. Off by default.
4. Controls exist: `sandbox.enabled`, `failIfUnavailable`, `allowUnsandboxedCommands: false`, `excludedCommands: []`.
5. `sandbox.filesystem.denyWrite` accepts absolute paths outside the cwd (the main clone's `.blackhole/` from a linked worktree).
6. Claude settings files plus `.claude` hooks, skills and agents are denied automatically in the cwd and its parents (and whether that reaches workers under `<main>/.claude/worktrees/`).
7. Subagents share the parent session's sandbox; there is no per-subagent sandbox config.
8. Not covered: built-in Edit/Write (permissions deny rules cover them), command hooks, MCP servers, `!` prompt commands.
9. Sandbox config is per session, so the orchestrator (sole writer of `.blackhole/` state per ADR-065) needs a separate session or process.
10. On the Linux host `bwrap` fails with "setting up uid map: Permission denied" with `apparmor_restrict_unprivileged_userns=1`; cause inferred.
11. Managed or launch settings are tamper-resistant where repo settings are not.
12. `denyWrite` takes precedence over an `additionalDirectories` grant.

## ADR draft (written to `documentation/decisions/` on the owner's go, text below is the body)

Filename `ADR-067-os-level-sandbox-for-campaign-state-write-protection.md`. Frontmatter: `type: adr`, `summary: "Campaign-state write protection for worker sessions moves to the Claude Code built-in OS sandbox (kernel-enforced denyWrite on the main clone's queue.json, findings-ledger.json and config.json, set through managed or launch settings, with matching Edit/Write deny rules) on hosts where it can start, gated by a one-day spike; no PreToolUse hook returns, and hosts without a sandbox keep ADR-065's detect-and-recover posture"`, `status: accepted`, `review_trigger: "on the spike result, on Claude Code adding per-agent sandbox config or changing denyWrite precedence, on a campaign incident of state tampering, or on native Windows gaining sandbox support"`, `created`/`last_updated: <date of the go>`, `related:` ADR-065, ADR-047, and `src/references/blackhole-state.md`.

### ## Status
Accepted - <date>, owner decision on issue #1357. Does not supersede ADR-065: a sandbox is process configuration, not a PreToolUse guard, and ADR-065 decision 1 is untouched. It answers ADR-065's Residual risk "tampering with campaign state is Accepted (detect + recover)" for sandbox-capable hosts.

### ## Context
Three security-review loops (#1346, #1349, #1347) kept finding shell writers a Bash parser did not model; ADR-065 deleted the parser and every blocking guard. What stays open is the case ADR-065 accepted: a prompt-injected or buggy worker can overwrite or truncate `queue.json`, `findings-ledger.json` or `config.json`, and only the orchestrator's next install notices. A process-level control closes the whole spelling class at once instead of one parser case at a time. The owner's research (claims table below, each row verified against its primary source or marked as a spike assumption) found Claude Code's built-in sandbox covers Bash on macOS, Linux and WSL2. Constraints from the claims table that shape the decision: the sandbox is per session not per agent, Edit/Write and command hooks are outside it, and on the Linux host bwrap cannot start until a one-time root AppArmor profile exists. Note: the research listed `hook-events/` among the denied paths; ADR-065 retired that directory, so it is dropped here.

### ## Decision
1. Option A (built-in sandbox) is the primary control for campaign-state protection on hosts where it starts. Settings, applied through managed or launch settings (a repo-level `.claude/settings.json` alone is not tamper-resistant): `sandbox.enabled: true`, `failIfUnavailable: true` for campaign launches, `allowUnsandboxedCommands: false`, `excludedCommands: []`, and `sandbox.filesystem.denyWrite` on the main clone's `.blackhole/queue.json`, `.blackhole/findings-ledger.json` and `.blackhole/config.json`.
2. Matching `permissions.deny` Edit/Write rules for the same paths, because the sandbox does not cover the built-in Edit/Write tools.
3. The orchestrator, the sole `.blackhole/` writer, runs in its own session or process without that `denyWrite`; workers run sandboxed. A thin bwrap or Landlock wrapper (options B, C) is adopted only if the spike shows Claude Code cannot make this split.
4. A one-day spike on the real layout gates rollout: nested-settings protection under `<main>/.claude/worktrees/`, cross-repo worktrees, the scratchpad, the orchestrator split, and `denyWrite` precedence over an `additionalDirectories` grant. Spike result and the AppArmor profile are owner-run steps; no agent edits system AppArmor or managed settings.
5. No PreToolUse hook is reintroduced (ADR-065 decision 1 stands). Hosts where the sandbox cannot start (native Windows, restricted user namespaces, harnesses without it) keep ADR-065's detect-and-recover posture; the Bash parser is not rebuilt.

### ## Alternatives Considered
| Option | Why not |
|---|---|
| B: hand-rolled bwrap per worker | More code and ops to own than A for the same kernel mechanism; held as the fallback if the orchestrator/worker split fails (decision 3) |
| C: Landlock wrapper | Linux-only, no macOS equivalent, and a wrapper binary to maintain; fallback only |
| D: keep extending the Bash parser | Already deleted by ADR-065; each fix round surfaced a new unmodeled spelling (#1346, #1349, #1347), so it never closed the class |
| E: a separate OS user for workers | Strongest isolation but heavy per-host provisioning, and every host needs root once; reconsider if A's spike fails on both platforms |
| F: status quo (ADR-065 residual) | Prevents nothing; detection only on the orchestrator's next install. Remains the posture on hosts without a sandbox |

### ## Consequences
- State tampering by a worker becomes a kernel-denied write on sandbox-capable hosts instead of an accepted residual; a spelling-coverage gap in a shell command no longer matters for those paths.
- A campaign launch with `failIfUnavailable: true` stops on a host where bwrap cannot start (today's Linux host) until the owner installs the AppArmor profile; the spike must say whether to soften this to a warning for non-campaign sessions.
- Two sessions per campaign (orchestrator, workers) if the split is needed; a doc and launch-script change, scoped to a follow-up issue after the spike, not this ADR.
- Residual still open: Edit/Write depend on the deny rules, command hooks and MCP servers are outside the sandbox, and a native Windows host gets nothing.
- Follow-ups (not filed by this plan; the implementer files them in the PR body for the orchestrator): the spike issue, the AppArmor owner step, and the launch-settings change.

## Quality Gate Results (Quick Track; evaluated advisorily)
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change)
- ac_mapping: PASS (every task carries an AC)
- critical_files_exist: PASS (no `## Critical Files` section on Quick Track, check inert)
- mitigation_concrete: PASS (no `## Execution Strategy & Stop Conditions` section, check inert)
- ADVISORY touch_paths_ssot_gap: none (no row-add or check-module language beyond the INDEX row, which is listed)

## Threat screen
Auth/authz: no. User data read or written: no. Endpoint added or changed: no. All three no, `threat_screen_passed: true`. Note for the reviewer: the ADR describes a security control, so check that it asks for no secret handling and that no command in it weakens a permission setting.

## Scope notes
No `[NEEDS CLARIFICATION]` marker is used: the two owner decisions (sandbox direction; root AppArmor fix) gate acceptance of the ADR, not the plan. The third owner decision (stop expanding the parser) is moot, ADR-065 deleted it. Research-only: the implementer must not enable any sandbox setting, edit managed settings or touch AppArmor.
