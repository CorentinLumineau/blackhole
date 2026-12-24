---
type: analysis
summary: "Improvement hunt report: coverage, wave 5"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: coverage
wave: 5
territory:
  bands_scanned: ["scripts/lib/record-*.ts", "scripts/lib/stage-document.ts", "scripts/lib/rulings-ledger.ts", "scripts/lib/claim-ref.ts"]
  exhausted: false
---

## Findings

Each finding was checked by a run against the real code, or by running the specs with the cited code changed.

### F1: CONFIRMED: a misspelled or missing recheck verdict on a closed finding gets the review approved

- **file:line**: `scripts/lib/worker-json/validators/reviewer.ts:12`, `scripts/review-aggregate.ts:318`
- **severity**: MEDIUM, gain 6, effort 2. Issue #3176
- **wrong output**: `approved` and LGTM for a recheck entry `not-fixed`, where `not_fixed` gives `changes_requested`. Nothing is listed as unresolved.
- **verified by**: the aggregate run with a prior BLOCK row in status `resolved`, `fixed-in-pr` and `open`. Only the open row still blocks.

## Below the filing floor

- `scripts/lib/forge-adapter/claim.ts:103`: no spec fails when the rollback of a lost claim race also removes an assignment that existed before the claim. The code is correct (gain 2, effort 1).

## Not proven

- `merge-batch.ts settle` without its two base commit flags skips the check for a moved base.
- The check for an open pull request on a claimed issue reads at most 100 pull requests.

## Scope of this pass

Read in full: the files named in `bands_scanned`. Read in part, so not counted: `scripts/lib/merge-gate` (all but `merge-risk.ts`),
`scripts/lib/worker-json` (not `enum-source.ts` nor the auditor, hunter, investigator, planner and router validators) and
`scripts/lib/forge-adapter` (not the three forge backends). Not read: `scripts/lib/improvement-loop`.
