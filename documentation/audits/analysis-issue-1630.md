---
type: analysis
summary: "Evidence pass for issue 1630: what the shipped PR-dependency mirror already covers, the two gaps (pre-PR depends_on edges, epic_parent as sub-issues), every consumer of the interfaces a fix touches, and the rate-limit budget"
status: current
review_trigger: "on issue-close #1630"
created: 2026-12-01
last_updated: 2026-12-01
---

# Analysis - issue #1630

Base `a38f07f56`. Read-only; no forge write.

## What already ships (closed #1217, ADR-027)

| Capability | Where | Note |
|---|---|---|
| Native `blocked_by` read/write on GitHub and Gitea, issue to issue | `scripts/lib/forge-adapter/github.ts:194`, `gitea.ts:270`, one flow in `scripts/lib/forge-adapter/dependencies.ts` (`readDependencies`, `writeDependencies`) | 404/410 returns `null` from `list`, every other failure including 403 throws (`isUnavailable`) |
| Two-way three-way merge against the last sync | `scripts/lib/pr-dependencies.ts` `merge3`, state `forge_deps.synced` | cross-repo edges stay body-owned (`forge-sync.md` section 6.7) |
| Stack first, native edge only where a stack cannot say it | `planPrDependencies` restack and `viaStack` logic | owner ruling R-005 (stacking is the only behavior) |
| Issue-body write-back of `depends_on` as `Blocked by #N` | `forge-sync.md` section 6.5, `scripts/forge-deps.ts` | already visible on the forge as text, not as native edges |

Base-drift check (critic defect 4): between `9ddde441` and `a38f07f56` the commits touching these files are `0ed1a5d62` (backlog hygiene), `8ff520645` and `52b02082a` (gt migration). `git diff 9ddde441..HEAD -U0 -- src/references/forge-sync.md` changes only lines 68, 448, 499-524 and 565-566, so sections 6.5 (226), 6.6 (265), 6.8 (296) and the "PR dependencies on the forge (two-way)" block (338) are unchanged. `scripts/lib/pr-dependencies.ts` and `scripts/lib/forge-adapter/dependencies.ts` are unchanged since `9ddde441`.

## The two real gaps

1. **Pre-PR `depends_on` is not a native edge.** `planPrDependencies` skips every entry failing `isOpenPr` (`scripts/lib/pr-dependencies.ts:111`, defined `scripts/lib/stack-parent.ts:234`: `pr != null` and not merged/closed), and `syncPrDependencies` skips it again when reading (`pr-dependencies.ts:244`). The type itself forbids a PR-less target: `DependencyTarget.pr: number` (`scripts/lib/forge-adapter/types.ts:138`), and `readDependencies`/`writeDependencies` call `bodies.read(target.pr)` (`dependencies.ts:92,114`).
2. **`epic_parent` has no native mirror.** `Part of #N` sets `epic_parent` and is deliberately never written back (`forge-sync.md` section 6.5 "Do not rewrite `Part of #N`"). The forge sub-issue tree does not exist for queue epics.

## Consumers of the interfaces a fix changes

| Interface | Consumers (file) | Change |
|---|---|---|
| `DependencyTarget.pr` (number to number or null) | `forge-adapter/types.ts`, `dependencies.ts`, `github.ts:179,183`, `gitea.ts:257,261`, `gitlab.ts:150,154,164`, `dependencies.test.ts`, `pr-dependencies.test.ts`, `backlog-hygiene.test.ts:89` | type-checker finds every site |
| `PrDepsPlan.pr`, `PrDepsReportRow.pr` (number to number or null) | `pr-dependencies.ts`, `pr-deps-sync.ts`, `pr-deps-sync.test.ts` | rows for pre-PR issues |
| `ForgeDependencies` shape | unchanged | none |
| `forge_deps` queue field | `queue-dag.md:69`, `campaign-status/types.ts:37`, `pr-dependencies.ts` `ForgeDepsState`, `forgeDeclaredCrossRepo` | add optional `read_at` |
| `ForgeAdapter` interface (new sub-issue methods) | object-literal doubles: `scripts/backlog-hygiene.test.ts:89`; `FakeForge` in `scripts/lib/campaign-status/forge-fake.ts`; the three backends | compile-time breakage in doubles only |
| `epic_parent` | `scripts/lib/forge-sync.ts:70,143,156` (body parse and merge), `campaign-status/board.ts:80` (display), `types.ts:49` | read-back writes only this field |

## REST surface (GitHub), verified 2026-11-29 on the public and the private repo

- `GET repos/{o}/{r}/issues/{n}/dependencies/blocked_by`: 200.
- `GET repos/{o}/{r}/issues/{n}/sub_issues`: 200 even with no children, so it separates "feature present" from "no parent". `GET .../parent` answers 404 when the issue has no parent, so it cannot serve as the availability probe.
- Writes: `POST .../issues/{parent}/sub_issues {sub_issue_id}` (global issue `id`, not `number`; `replace_parent` is false by default, so a child that already has another parent is refused with 422), `DELETE .../issues/{parent}/sub_issue {sub_issue_id}`. Limits documented by GitHub: 100 sub-issues per parent, 8 nesting levels, same-repo or same-owner only. The existing `runGhApi` already sends a JSON body with any method (`cli.ts:53-57`).
- Gitea has no sub-issue API; GitLab children are work items (Premium epics). Neither is probed here.

## Rate budget

Primary REST is 5000 requests per hour for the token. Existing sync cost: one GET per open-PR queue issue. Naive pre-PR widening would add one GET per non-terminal queue issue (100+). Chosen bound: at most 40 pre-PR `blocked_by` reads per sync, oldest `forge_deps.read_at` first, issues with a queue edge or a recorded forge edge first; at most 20 distinct epic parents read and 30 sub-issue writes (each write is 2 calls) per sync. Worst case per sync is under 200 calls, with 3 syncs to cover a 100-entry queue.

## Ruling check

`documentation/reference/product-principles.md` `rulings_revision: 8`. R-005 (stacking is the only behavior) is consistent: the pre-PR path is exactly the table row "B depends on an issue with no PR yet: blocked by that issue". No active ruling conflicts.
