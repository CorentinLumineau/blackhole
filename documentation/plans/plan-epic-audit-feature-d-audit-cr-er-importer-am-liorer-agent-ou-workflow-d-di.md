---
type: plan
summary: "Design note and split proposal for the audit feature epic (#1518): all four children already merged, one optional residual slice"
status: archived
outcome: implemented
review_trigger: "on issue-close #1518"
created: 2026-12-03
last_updated: 2026-12-04
---

# Epic #1518 — Audit feature: design note and split proposal

## Objective

Give Blackhole an autonomous, read-only audit route that consumes the Mercure-owned audit contract without any dependency on a Mercure `--auto` / `AUTO_MODE`, opens a draft docs PR in the audited repo, files `audit/remediation` issues and stops without merging. This note supersedes the earlier four-child split plan for this issue.

## Finding: the epic is already delivered

Verified against `origin/main` (d0ddfd7f9). All four children of the earlier split are merged and closed; no feature slice remains.

| Slice | Delivered by | Evidence on `origin/main` |
|---|---|---|
| Step 0, PHILOSOPHY.md | PR #1877 (issue #1857), fixed by #1934 | `PHILOSOPHY.md` v1.0.0; all sections `V-AUDIT-03` requires |
| Ingest `[audit]` issues outside the default scope | PR #1938 (issue #1858) | `scripts/forge-scope.ts` (`audit_scope_labels`, default `["audit"]`, `isAuditIssue`, `issueMatchesScope` bypass); `src/references/forge-sync.md` (`kind: "audit"`, `auditKey`, one open issue per audit x repo, lane/`agent:*` claims unchanged); `scripts/lib/forge-sync.test.ts` |
| Vendored Mercure contract, findings adapter, conformance check | PR #1878 (issue #1859) | `documentation/audits/mercure-audit-contract.json` (major 1), `documentation/reference/mercure-audit-contract.md`, `scripts/lib/audit-findings.ts`, `scripts/checks/audit-conformance.check.ts` (`V-AUDIT-03`: no `AUTO_MODE`/`--auto` coupling, contract major, PHILOSOPHY sections) |
| `auditor` agent and `audit` route runner | PR #1945 (issue #1860) | `src/agents/auditor.md`, `src/references/audit-route.md`, `scripts/audit-route.ts` (`route`, `target`, `run`, `ledger`; draft PR only, remediation filing, dedup vs prior runs, open issues and ledger) |

Epic acceptance criteria map: Step 0 (met, approval below), ingest (met), autonomous route with draft PR and no merge (met), no auto-mode dependency (met, `V-AUDIT-03`), dedup (met), boundary with kaizen/hunt and `campaign-audit` (met, `audit-route.md` § Boundary), multi-repo (met, repo read from the issue, not `config.repo`), versioned contract plus conformance check (met), no merge without owner OK (met, runner has no merge call and the validator rejects `pr.draft: false`).

## Chosen option

The issue offers three forms and says to take the thinnest that respects the queue/claim protocol. The earlier plan and the merged work chose **option 1 (new `auditor` agent) reading the contract as in option 3**, with the route dispatched by a deterministic predicate (`scripts/audit-route.ts route`) rather than a new campaign kind beside kaizen. Option 2 (parallel campaign cycle) was rejected: it duplicates queue, claim and ledger handling and risks a second hunt on the same dimension. Option 3 alone (runners with no agent) was rejected: the audit needs judgment, which is agent work, while the deterministic parts already live in the script. The shipped design matches this choice, so nothing is re-opened.

| Option | Complexity | Consistency with existing pattern | Reversibility | Verdict |
|---|---|---|---|---|
| 1 agent plus route predicate (shipped) | Low | High, reuses queue, claim, ledger, `validate-worker-json` | High | Chosen |
| 2 parallel campaign kind | High | Low, second cycle next to kaizen | Medium | Rejected |
| 3 runners only | Medium | Medium, loses agent judgment | High | Rejected |

This note is retrospective: the decision is realised in merged code and approved by the owner (decision 121, 2026-12-04), so no blind-critic pass or `design-aggregate.ts` run was made and no ADR is staged. The Cross-Cutting Heuristic finds nothing new to promote (the route is one subsystem, already documented in `audit-route.md`).

## Owner approval

Decision 121 (decide round 2026-12-04) approves PHILOSOPHY.md and the option choice for #1518. PHILOSOPHY.md still carries the line "owner approval required before it is final" in its change log, which is now stale.

## Split proposal

One residual slice, optional; the epic can be closed without it.

### Slice A — record the owner approval in PHILOSOPHY.md (size:xs)

- Touch-Paths: `PHILOSOPHY.md`
- AC1: the `Version:` line reads 1.0.1 and the change log gains a 1.0.1 entry stating the owner approved the sheet on 2026-12-04 (decide round, decision 121).
- AC2: the phrase "owner approval required before it is final" no longer appears in `PHILOSOPHY.md` (`grep -c` returns 0).
- AC3: the version marker and every section `scripts/checks/audit-conformance.check.ts` `PHILOSOPHY_SECTIONS` requires remain, so `V-AUDIT-03` passes in CI (CI verifies; no local run).
- Pareto: gain 3, effort 1, priority 30 (meets `V-PARETO-03`).
- Note: it does not need another owner gate; decision 121 already covers it.

### Epic closure

After Slice A merges (or is declined), close #1518 with a comment listing the four merged PRs above.

## Residual risks

- The contract is pinned with `source_status: "issue-body"`: Mercure has not published a machine-readable artifact yet. A later re-sync is a snapshot replacement (`mercure-audit-contract.md` § Re-sync), not a child of this epic.
- No live end-to-end audit run on a real `[audit]` issue from monorepo#5721 was observed during this pass; only the code and unit tests were read.
- Gitea issue links stay one-way: Blackhole may cite AI/mercure#1088, never the reverse.

### What the owner needs to decide (R-003 executive summary)

Nothing blocks. Optionally confirm that Slice A may be filed, or close #1518 directly. Evidence: all four children merged on `origin/main`; decision 121 already approved the sheet and the option.
