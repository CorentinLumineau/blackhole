---
type: analysis
summary: "Live-reader audit of catchup.*, ci_capacity, claim_labels, release, display_targets and resource_policy.gate for issue 1868: every key has a defaulted reader, none is set in the four local campaign configs"
status: current
review_trigger: "on issue-close #1868"
created: 2026-12-03
last_updated: 2026-12-03
---

# Live-reader audit for issue 1868

| Key | Readers (non-test) | Absent-key behavior | Set in a local campaign config |
|---|---|---|---|
| `catchup.*` | `scripts/lib/catchup.ts` resolveCatchup, `lib/lane.ts` readLaneConfig, `claim.ts`, `pace-floor.ts`, `forge-sync` | defaults 80 / 75 / 80 / lane null / 24 h | no |
| `ci_capacity` | `lib/ci-capacity-reader.ts`, `ci-capacity-read.ts`, `usage-budget.ts --ci-capacity`, launch row | off | no |
| `resource_policy.gate` | `lib/resource-gate.ts` | 2500/3500 MB, load 2.0/1.0, D-state 10 | no |
| `claim_labels` | `claim-labels.ts`, `release-claims.ts`, `lib/claim-release.ts`, `lib/claim-cli.ts` | none (off) | no |
| `release` | `lib/version-bump-model.ts` (merge-risk, doctor D-RELEASE-01) | at-cut | no |
| `display_targets` | `lib/audit-module-triggers.ts`, reviewer and implementer visual evidence, `overview.ts` | inert | workflows and ssl-management: empty array |

Conclusion: dropping the first three from the registered surface and launch rows is safe because each reader already defaults; the last three sit on claim, release and V-VIS paths and stay registered.
