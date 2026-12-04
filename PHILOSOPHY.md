# Blackhole Philosophy

Version: 1.0.1 (2026-12-04)

Change log: 1.0.1 - the owner approved the sheet on 2026-12-04 in the campaign decide round; no content change. 1.0.0 - first versioned sheet.

## Key role

Blackhole is an autonomous backlog solver. It takes an open issue backlog and drives it toward zero: one issue, one reviewed pull request, one merge, then the next. The owner sets goals and answers the few questions that really need a human; the campaign does the rest unsupervised.

## Why it exists

A rigid pipeline spends the same effort on a typo fix and on an architectural decision. Blackhole classifies each issue once (router) and derives the depth of plan, design, review and verification from that classification. The point is throughput without lowering the bar: cheap work stays cheap, risky work gets gates, and nothing is dropped silently.

## Main features

- Five-phase loop: Handle, Plan, Implement, Review, Loop (`src/references/phase-*.md`).
- Agent roster: coordinator, orchestrator, router, planner, implementer, reviewer, investigator, hunter (`src/agents/`).
- Adaptive routing: track, design, investigation and clarification needs per issue.
- Durable campaign state under `.blackhole/` (queue, findings ledger, plans, staged artifacts), with a guarded write protocol.
- Findings ledger: every finding is recorded, deferred only into a filed issue.
- Kaizen hunts: opt-in proactive discovery of bugs, coverage gaps, dependency and doc issues (`src/references/hunt/`).
- Merge gate, CI diagnosis and conflict protocol for unattended merging.
- Status page and owner-decision parking, so a human is asked only when needed.
- Multi-target builds: Claude Code, Cursor, Antigravity, Codex CLI and the skills.sh registry.

## What it does for coding procedures

Each claim below names its mechanism; a claim without one does not belong here.

- **Quality**: reviewer-enforced V-codes for SOLID, DRY, KISS and YAGNI (`src/references/blackhole-vcodes.md`); a Pareto gate files an issue only when `Priority = Gain * (11 - Effort)` reaches 30 (`V-PARETO-03`, `scripts/pareto-file.ts`).
- **Tests**: new logic needs tests written first (`V-TEST-01/02`); skipped tests, dropped assertions and unfalsifiable tests are blocked (`V-TEST-10`, `V-TEST-11`); coverage may not regress on touched files (`V-TEST-09`).
- **Review**: a reviewer verdict is aggregated by script, not by prose (`scripts/review-aggregate.ts`); design verdicts need an artifact (`scripts/design-aggregate.ts`, `V-AUTO-01`).
- **Security**: injection, secrets, authz and destructive-operation checks (`V-SEC-*`); sensitive filenames are refused before staging (`V-SEC-11`); security findings need a concrete attack scenario (`V-SEC-06`).
- **Workflow discipline**: one PR per issue linked with `Closes #N` (`V-GIT-01`); work happens in isolated worktrees on `blackhole/issue-N` branches, never on main (`V-BRANCH-*`); a plan's touch-paths bound the diff (`V-SCOPE-02`); dispatch is refused without a recorded route (`V-AUTO-03`, `scripts/route-artifacts.ts`).
- **Autonomy with a leash**: clarification gates park real product questions for the owner (`clarify-gates.md`, `decision-parking.md`); a PR can be held open until the owner approves.
- **Traces**: every decision leaves a record: findings ledger, plans, decision log (`documentation/reference/decision-log.md`), PR-body evidence, CI runs as the verification of record.
- **Documentation currency**: public-surface changes update their docs in the same PR (`V-DOCSYNC-01`), and doc-tree health is checked in CI (`V-DOCHEALTH-*`).

## Goals, scope and non-goals

Goals:

- Drive a backlog to empty with reviewed, mergeable PRs and no manual babysitting.
- Keep every finding, decision and deferral traceable.
- Stay agent-agnostic: any agentic system can run the loop from markdown manuals and the `.blackhole/` ledger.

Scope: autonomous and headless execution, campaigns, unsupervised audits, and the tooling that makes them safe (gates, ledger, status page).

Non-goals:

- Not an interactive pair-programming assistant; human-in-the-loop work belongs to Mercure.
- Not a knowledge-pack or team-process framework.
- No silent scope growth: unrelated discoveries become filed issues, not extra diff.
- No merge without the configured gates; an owner-held PR stays open until the owner approves.

## Boundary with Mercure: autonomous executor

Mercure and Blackhole are separate products with one-way awareness.

- **Mercure** is the Pro, human-in-the-loop side: knowledge packs and the shared audit contract. Blackhole does not depend on Mercure's `--auto` or `AUTO_MODE`.
- **Blackhole** is autonomous and headless: campaigns and unsupervised audits. It reuses the audit contract without depending on any Mercure auto mode (Blackhole never requires one). It is personal and marketplace-ready.
- Mercure marketplace presence is undecided and out of scope for this sheet.
- Link rule: Blackhole may cite the generic Mercure contract and philosophy (AI/mercure#1088); Mercure never points back to Blackhole.

## Boundary with consumer repos

- **Personal repos**: Blackhole runs directly against the monorepo or repo that owns the backlog, with `.blackhole/` state beside the code.
- **Pro repos**: Blackhole is not installed there; those repos meet Blackhole only through the shared Mercure audit contract, never through a Blackhole runtime dependency.
- In either case the consumer owns its conventions: Blackhole follows a repo's own documentation and lifecycle schema instead of imposing its own (`V-INT-01`).
