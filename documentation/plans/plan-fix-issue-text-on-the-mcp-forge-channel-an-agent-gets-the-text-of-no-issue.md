---
type: plan
summary: "fix(issue-text): on the mcp forge channel an agent gets the text of no issue"
status: archived
outcome: implemented
review_trigger: "on issue-close #3919"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3919"
track: quick
supersedes_adr: null
related: [documentation/decisions/ADR-048-github-rest-forge-channel.md]
adopted_pr: null
---

# Plan - Issue #3919

## Objective
A campaign whose only way to GitHub is the GitHub MCP tools does not start, and says why, instead of returning every issue as not read. The first of the two pull requests of milestone M9; #3271 follows, because the two share no file and one plan for both was over the file budget of a group.

## Touch-Paths
- `scripts/run-context.ts`
- `scripts/run-context.test.ts`
- `scripts/lib/run-context.ts`
- `scripts/lib/run-context.test.ts`
- `fixtures/run-context/unknown-host-no-forge.json`
- `src/references/forge-channels.md`
- `src/references/trusted-authors.md`
- `src/references/run-context.md`
- `src/references/forge-sync.md`
- `src/references/phase-loop.md`
- `src/references/merge-gate.md`
- `documentation/decisions/ADR-048-github-rest-forge-channel.md`
- `documentation/decisions/INDEX.md`

The generated copies follow from `bun run build` and are committed with it.

Not touched: `scripts/issue-text.ts` (it already fails closed), the agent files under `src/agents/`.

## Documentation Impact
- `forge-channels.md` and `trusted-authors.md` say that no campaign runs on the `mcp` channel and what the owner does about it.
- `run-context.md`, `forge-sync.md`, `phase-loop.md` and `merge-gate.md` each have one sentence about a campaign on `mcp`; it goes or changes.
- ADR-048 gets a dated amendment: its consequence "a host with neither `gh` nor a token reaches the forge only through the agent's MCP tools" no longer describes a campaign.

## Critical Files
- `scripts/run-context.ts`
- `scripts/run-context.test.ts`
- `scripts/lib/run-context.ts`

## Codebase Conventions
- `routeRunContext` is the only routing table. `missing` ends the bootstrap with exit 1 and one line per gap; `warnings` never do.
- `forge_channel` records what was found, also when the run may not start.
- Never edit a generated copy; edit `src/` or `scripts/` and build.

## Database/API Schema Changes
None. `route.forge_channel` keeps its three values and `null`.

## Threat Model
| STRIDE | Threat | Mitigation |
|---|---|---|
| Elevation of privilege | Text without author data is used because the forge channel is `mcp` | No input is added to `issue-text.ts`: it still fails closed on `mcp`, and the campaign stops before any worker starts |
| Denial of service | A repository that is not on GitHub is refused because the session also has GitHub MCP tools | On such a repository `mcp` is no channel at all: the adapter warning of today applies and nothing is missing |

Spoofing, tampering, repudiation, information disclosure: no new input, output or permission.

## Design Decisions
- **A campaign does not start on `mcp`.** The issue asks for this decision first. The repository answers it: `forge-sync.ts`, `claim.ts` and `issue-text.ts` each read the forge themselves, no worker starts without a claim, and the claim cannot reach the forge there. Today such a run loops on "retry next turn" with no reason.
- **Rejected: a file with what `issue_read` returned.** The agent writes that file, so the author in it is the agent's word and no longer the forge's, and the agent has read the raw text before anything judged it. It would also leave the claim and the sync broken.
- **The stop is in `routeRunContext`**, where every other gap is named, and not in `issue-text.ts`, which would say it once per issue.
- **MCP tools stay useful outside a campaign start**: the operation table keeps its `mcp` column for a single step an agent does by hand, and a session with a token (cloud, Project thread) keeps the `rest` channel.

## Acceptance Criteria
- [ ] AC1: with GitHub MCP tools as the only channel the run stops with that reason, and both pages say so - test: `scripts/lib/run-context.test.ts::GitHub MCP tools alone do not start a campaign, and the reason is named`
- [ ] AC2: text without author data stays unread - test: `scripts/issue-text.test.ts::prints nothing of %s` (row "an issue with no author", unchanged)

## Task Breakdown
- [ ] **T1 Tests** - `mcp` alone: one `forge:` entry in `missing` that names the reason, `forge_channel` still `mcp`; `mcp` beside `gh` or a token: nothing missing; `mcp` alone on a Gitea or GitLab repository: the adapter warning, nothing missing, `forge_channel` null; no warning to run each step through an `mcp` row. The fixture with no channel gets the shorter remedy. - **AC**: AC1 fails on the base commit.
- [ ] **T2 Code** - `routeRunContext` drops `mcp` when the repository is not on GitHub, and adds to `missing` when `mcp` is the only channel: `forge: GitHub MCP tools alone; the sync, the claim and the issue read are scripts and cannot use them, so give the session an authenticated gh or a GitHub token`. The general entry stops offering MCP tools as a remedy. The "run each forge step through its row" warning stays for `rest`. - **AC**: AC1 and AC2.
- [ ] **T3 Pages** - the five references and the amendment. `forge-channels.md` keeps its table and says above it that a campaign needs `gh` or `rest`. - **AC**: `rg -n "mcp" src/references` shows no sentence that lets a campaign run on `mcp`.
- [ ] **T4 Build** - `bun run build`. - **AC**: a second build changes no file.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Sprint Contract
Done when the head is green in CI and an independent review found no open blocker.
