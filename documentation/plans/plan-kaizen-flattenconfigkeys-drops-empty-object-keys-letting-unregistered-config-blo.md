---
type: plan
summary: "[Kaizen] flattenConfigKeys drops empty-object keys ({}), letting unregistered config blocks bypass V-CONFIG-02"
status: archived
outcome: implemented
review_trigger: "on issue-close #3878"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3878"
track: skip
route: {"task_type":"bugfix","plan_mode":"skip","security_review_required":true}
---

# Plan - Issue #3878

## Objective
Issue #3878 needs no implementation plan: its route is `plan_mode: skip` (`task_type: bugfix`). It asks for: [Kaizen] flattenConfigKeys drops empty-object keys ({}), letting unregistered config blocks bypass V-CONFIG-02.

## Touch-Paths
N/A — skip track makes no code changes.

## Why-no-plan
This record was written after the implementation, during the review; it is not a plan that preceded the code.

- **Implementation**: PR #3912, branch `claude/issue-3874-checks-batch`, head `d007fafdb3b77769a663dd11a3c184af1826c2d9`. Another campaign lane wrote the code.
- **What it does**: flattenConfigKeys now emits the dotted key of an empty object, so V-CONFIG-02 can report an unregistered empty block. An empty block counts as registered when the config template lists a key under it, using collectEmptyObjectKeys, which moved into the check module. findRetiredConfigKeys now relies on the single flatten walk, and the .cursor and plugins copies are updated to match.
- **Source files**: `scripts/checks/config-registration.check.ts`, `scripts/checks/content-gates.check.ts`, `scripts/lib/retired-config-registry.ts`.
- **Specs**: `scripts/verify.config-registration.test.ts`, `scripts/verify.content-gates.test.ts`. Specs in scripts/verify.config-registration.test.ts cover empty-object flattening, unregistered empty blocks, a documented empty block against a scalar at the same key, and the full check on a git-tracked config.
- **Documentation**: the diff changes no documentation page. The diff also carries 6 generated plugin copies.

## Rollback
N/A — this record changes no code. The code change is carried by PR #3912.
