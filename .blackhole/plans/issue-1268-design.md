---
issue: 1268
track: design
decision_type: architecture-choice
plan_base_commit: a98beb4b186e30c5ec58455d625fade0d8293a4a
design_verdict: .blackhole/plans/issue-1268-design-verdict.json
verdict_status: blocked
verdict_reason: dominance, breaking-consumer
provisional_chosen: "Option A"
---

# Design: how playbooks name the scripts an installed plugin runs (issue #1268)

## Requirements Framing
Route: needs_design, plan_mode full, docs_impact, size m. Playbooks tell agents to run `bun run status ...` and `bun run doctor`; those are `package.json` aliases, and an installed plugin ships no `package.json` while the agent's cwd is the consumer repo. Must hold: every playbook command resolves in a plugin-only install; `doctor` and `status` act on the consumer's `.blackhole/`; a regression cannot return silently. Constraint: the Claude bundle build already rewrites `bun run scripts/<f>.ts` to the plugin root (66 live uses).

## Options + Trade-off Matrix
Decision type `architecture-choice` (`design-rubric.md`); scores 1-5, higher is better.
| Option | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) |
|---|---|---|---|---|---|
| A: path invocation in source prose, existing build rewrite, doctor made cwd-aware, new BLOCK check | 3 | 4 | 3 | 4 | 5 |
| B: ship a package.json in the bundle, keep aliases, `--cwd "$BLACKHOLE_PLUGIN_ROOT"` | 2 | 2 | 2 | 3 | 2 |
| C: plugin `bin/` launchers | 2 | 3 | 2 | 3 | 2 |
| D: keep aliases, add a resolution table to the skill entry | 1 | 2 | 5 | 5 | 1 |
No ADR is cited as evidence for any option.

## Adversarial Evaluation
Two blind critics scored all four options independently; both picked A (margins 37.7 each; primary 26.4). Their discriminating findings: B's `--cwd` moves `process.cwd()` to the plugin dir and an empty `--cwd` can fall through to the consumer's own `status` script, plus a second alias registry; C rests on plugin `bin/` reaching PATH, unverified and Claude-only; D leaves the bug and has no guard. Findings that apply to every option: the rewrite falls back to `.` when `BLACKHOLE_PLUGIN_ROOT` is unset (#1269), so #1269 is a shared prerequisite for runtime value; `doctor.ts` needs a testable checkout predicate; the guard must cover `bun <name>`, `--cwd` and `npm run` forms and derive its names from `package.json`. All three are adopted into the plan.

## Component Decomposition
N/A — single-component design (prose convention, one check module, one script fix).

## Design Principles Validation
| Axis | Score | Note |
|---|---|---|
| DRY / INT-02 | ✓ | reuses the existing build rewrite and closure shipping; no second registry |
| KISS | ✓ | text replacement plus one check; no new mechanism |
| YAGNI | ✓ | no launchers, no package.json in the bundle |
| SRP | ~ | `doctor.ts` change is a side edit of the same defect; kept because a path fix alone leaves doctor failing |
| Pattern | ✓ | same shape as `cwd-pin-guard.check.ts` |

## Refactoring Impact Analysis
| consumer | classification | note |
|---|---|---|
| `src/agents/coordinator.md` (9 sites), `src/references/*.md` (45 sites) | DEPRECATION | alias still works in a checkout |
| `scripts/doctor.ts` default root | BREAKING | `scripts/doctor.test.ts` must pass an explicit root |
| `scripts/campaign-resume-signal.ts` `DOORBELL_MESSAGE` and its test | DEPRECATION | names the alias today |
| `package.json` `status`/`doctor`, README, `.claude/CLAUDE.md` | TRANSPARENT | cwd equals the checkout root |

## Assumption Audit
- ✓ The build rewrite covers `bun run scripts/<f>.ts` and ships the closure (`claude-plugin-runtime.ts`).
- ✓ `campaign-status.ts` resolves the campaign from cwd.
- ~ `process.cwd()` is the consumer repo root in every agent session; worktrees and subdirectories may differ, so playbooks keep `--campaign-dir` available.
- ◐ The doctor checkout predicate (package.json name `blackhole` plus `scripts/verify.ts`) is a new rule; a test per case guards it.
- ◐ Cursor, Codex and Antigravity trees are not rewritten, so path prose resolves there only from a checkout (same as the 66 existing uses).
- ✗ The issue's "no runnable doctor entry point": `scripts/doctor.ts` exists on origin/main.

## Gate
status: blocked  <!-- design-aggregate.ts: dominance (primary margin 26.4 is not above 30), breaking-consumer (doctor.ts); autonomy.design_autonomy absent -->

### What the owner needs to decide (R-003 executive summary)
Decision: how playbooks name `status` and `doctor` so an installed plugin can run them. Recommendation: Option A, the path form the build already rewrites. Why: it adds no mechanism, fixes 54 sites, and a BLOCK check keeps it fixed. Evidence: three independent scorers rank A first; the rejected options each fail on a checked fact (cwd semantics, unverified PATH, no guard). Consequence of waiting: agents keep guessing the script path. Runtime value needs #1269 first or alongside. Approved by the orchestrator under autonomy `full`.
