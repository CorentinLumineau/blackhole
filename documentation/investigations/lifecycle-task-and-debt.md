---
type: analysis
summary: "Verification of F-01004/F-01006: dead CLOSED filter and undocumented lifecycle_debt semantics"
status: current
created: 2026-12-03
last_updated: 2026-12-03
review_trigger: "on file change"
---
# Investigation - findOpenDocLifecycleTask and lifecycle_debt (#1851)

- `readOpenIssues` requests `state: 'open'`, so the `CLOSED` filter in `findOpenDocLifecycleTask` is unreachable.
- Queue and ledger branches are reachable when the forge read is unavailable and are tested.
- `lifecycle_debt` is a unique-path count over non_enum, stale_current and archived_open; non_enum does not need a queue. Not yet stated in `doc-governance.md`.
