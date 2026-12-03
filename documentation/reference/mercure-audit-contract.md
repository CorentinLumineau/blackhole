---
type: reference
summary: "Vendored Mercure audit contract: snapshot shape, version policy, re-sync, findings adapter, dedup and conformance check"
status: current
review_trigger: "on release"
created: 2026-12-03
last_updated: 2026-12-03
related:
  - documentation/audits/mercure-audit-contract.json
  - scripts/lib/audit-findings.ts
  - scripts/checks/audit-conformance.check.ts
---

# Mercure audit contract

Blackhole consumes the audit contract that Mercure owns and has no dependency on any Mercure auto mode. The contract is never edited here: a Mercure change is a re-sync of the snapshot.

## Snapshot

`documentation/audits/mercure-audit-contract.json` records the contract: `contract_version`, `synced_at`, `source`, `source_status`, the findings `envelope.required_fields`, `severity_scale`, `dimensions`, `labels`, `issue_title_format`, `report_path_pattern`, `report_frontmatter_keys` and `category`. `source_status: "issue-body"` means Mercure has not yet published a machine-readable artifact and the values come from the contract issue body; a later sync from a real artifact replaces the file without a schema change.

## Version policy

Only major `1` is accepted. `loadContract` throws on a malformed or other-major `contract_version`, and a findings envelope carrying a different major is rejected. The conformance check fails on the same condition.

## Re-sync

1. Read the current contract from the Mercure source.
2. Update the snapshot values and bump `contract_version` and `synced_at`.
3. If the major changed, update the adapter and this document in the same change.

## Findings adapter

`scripts/lib/audit-findings.ts` is pure and makes no network call.

- `validateFindingsEnvelope` requires every envelope field, a severity in the scale and a known dimension.
- `mapToLedgerRows` returns ledger row drafts with `vcode: V-AUDIT-04`; `CRITICAL`/`HIGH` collapse to `BLOCK`, `MEDIUM`/`LOW` to `WARN`, and the summary carries `[audit:<dedup-key>]`. The orchestrator assigns ids and remains the only ledger writer.
- `mapToIssueDrafts` builds the title from the contract format, the `audit/remediation` label and a `<!-- audit-dedup: <key> -->` body marker.
- `dedupFindings` drops a finding whose contract `dedup_key` or computed key appears in a prior run, an open issue body or a ledger summary. The computed key is the first 16 hex characters of sha256 over `dimension|file|normalized(rule ?? title)`.

## Conformance check

`scripts/checks/audit-conformance.check.ts` (`V-AUDIT-03`, blocking) fails when a scanned line depends on `AUTO_MODE` or `--auto` without a non-dependency marker, when the snapshot version is not major 1, or when a present `PHILOSOPHY.md` lacks a required section. An absent `PHILOSOPHY.md` skips that leg.
