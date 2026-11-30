---
issue: 1284
track: quick
plan_base_commit: 3731ab2b9345909eff5c9af17a98964acfb6acc5
task_type: bugfix
status: halted-low-roi
---
# Plan #1284: unquoted GIT_TRACE= words outside an assignment slot block read-only commands

## Objective
Stop `findGitTraceTargets` treating `echo GIT_TRACE=/abs` / `grep GIT_TRACE=/abs f` as a trace target.

## Pareto gate (Step 5): HALT
Gain 3 x (11 - Effort 2) = 27 < 30 (V-PARETO-03). Planning halted; recommend archival as low ROI.

## Evidence
- `templates/hooks/pretooluse/utils/bash-write-target-guard.js:1361-1376`: the plain-assignment branch (`plain && TRACE_NAME_RE.test(plain[1])` then `judge`) deliberately runs for any word, outside slot position, on every clause.
- Narrowing it to command-position/env/declarer slots would fail open for exec wrappers whose operands are assignments but are not parsed as slots (`sudo`, `nice`, `xargs`, `ssh host`, ...), reopening the #1246 hole. The false positive is the fail-closed cost of a security guard, only for an absolute-path value on a read-only command.
- Any fix also touches the generated hook trees and needs a version bump (V-PLUGIN-01), disproportionate to the gain.

## Touch-Paths (if the owner overrides)
- templates/hooks/pretooluse/utils/bash-write-target-guard.js plus all generated dist trees per scripts/lib/build/targets.ts
- scripts/hooks-bash-write-options.test.ts
- package.json (version bump)

## Acceptance criteria (if overridden)
- **AC**: `echo GIT_TRACE=/abs/x` and `grep GIT_TRACE=/abs/x f` are allowed; `sudo GIT_TRACE=/abs/x git status`, `GIT_TRACE=/abs/x git status` and `env GIT_TRACE=/abs/x git status` stay denied, in scripts/hooks-bash-write-options.test.ts.
