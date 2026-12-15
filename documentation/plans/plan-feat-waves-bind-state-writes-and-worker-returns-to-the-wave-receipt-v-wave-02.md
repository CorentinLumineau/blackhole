---
type: plan
summary: "Plan for issue 1790: bind queue writes (state-write-guard) and worker returns (validate-worker-json --receipt) to the wave receipt, V-WAVE-02"
status: archived
outcome: implemented
review_trigger: "on issue-close #1790"
created: 2026-12-03
last_updated: 2026-12-03
related: []
---

# Plan - Issue #1790

## Objective

Slice S5 of the owner-approved wave-plan design (#1785, approved 2026-12-02, core first). Pareto: gain 5, effort 5, priority 30 (>= 30, plan proceeds, at the floor).

Bind queue writes and worker returns to the wave receipt that S4 (#1789) writes, so skipping `wave-plan.ts check` is useless (V-WAVE-02, BLOCK):

1. `scripts/lib/state-write-guard.ts`, `issues` leg: a candidate queue entry that gains or changes a `dispatch {receipt_id, role, step, at}` stamp, turns `in-flight`, or changes `phase` while in-flight is refused unless the current receipt authorizes it. The guard recomputes `receipt_id` from the receipt's recorded digest and approved set, so an edited receipt fails. A live entry that is unchanged passes, including a legacy in-flight entry with no stamp (same pattern as `ledgerEnumError`).
2. `scripts/validate-worker-json.ts --receipt <path>` refuses a return whose `(role, issue)` the receipt does not hold.
3. Multi-repo: the same receipt (same `receipt_id`) sits in every covered campaign dir; each guard run reads the receipt next to its own live file and matches only its own repo's unit keys.
4. V-WAVE-02 row in `blackhole-vcodes.md`.

Decisions recorded here (not open questions):
- **The guard judges integrity and membership, never freshness.** It cannot recompute the planner inputs (the gate JSONs and forge reads are S4's), and the queue digest changes with every stamp write in the same wave, so a freshness test would refuse the second stamp of a four-unit fan-out. Staleness stays S4's `check` concern (design failure mode 9). Strongest alternative: the guard re-derives the wave plan and compares; rejected (V-KISS-01, it would make the guard a second planner and need inputs it does not receive).
- **A live stamp is accepted as proof for a later phase change and a later return.** The stamp was itself guard-checked against a receipt at spawn, so a worker dispatched under wave N can still triage in wave N+1 after a newer receipt replaced the file (Recovery ladder, `orchestrator-runtime.md` § Triage). Without this, cross-turn recovery would be refused as off-receipt. Membership in the *current* receipt is the other accepted proof.
- **Legacy values are exempt, as in `queueEnumError`/`ledgerEnumError`.** A live status or phase outside `QUEUE_STATUSES`/`QUEUE_PHASES` (the `in-review` to `in-flight` remap of `scripts/queue-migrate.ts`) is not a bound transition. Clearing a stamp, leaving in-flight (merge, close, `pr-closed-unmerged` back to `ready`) and any unchanged entry are never bound.
- **Receipt location.** `<dir of the live file>/wave-receipt.json` (`<dir of tmp>` on a first write), because the guard sees only `--tmp`/`--live` (design section 6, item 6). No new flag on the guard CLI.
- **No new V-code beyond V-WAVE-02 and no new config key.** V-WAVE-01 is S4's row.
- **Known rollout cost.** `scripts/lib/forge-sync.ts:71` advances an in-flight `implement` entry that gained an own PR to `review`. Stamped entries pass (live stamp). An unstamped legacy in-flight entry is refused until a receipt holds it; the refusal reason names the remedy. This is the design's "only new transitions are bound" (failure mode 8) read strictly, and it is accepted rather than exempted so the binding has no silent hole. **Amended (owner decision 114):** the shipped guard exempts this pure forge-sync advance (`pr`, `phase` and `pr_facts` gained, nothing else changed) and a first write with no live file, so the rollout cost above no longer applies.

## Dependencies (depends_on)

- **#1789 (S4)** is the stated dependency and is open: it creates `scripts/wave-plan.ts`, `scripts/lib/wave-plan.ts`, the receipt writer, `receipt_id`, and the V-WAVE-01 row. Recommended `depends_on: [1789]`; the orchestrator owns that write. #1789 itself waits on #1788 (S3).
- Branch from `origin/main` after #1789 has merged. If `git show origin/main:scripts/wave-plan.ts` fails, or no exported receipt-id function and receipt type exist on `origin/main`, stop and return `blocked` naming #1789. Never invent the receipt shape in this slice.
- Contract this plan relies on, by meaning (adapt to S4's real field names, quote them in the completion evidence): the receipt records `receipt_id`, the inputs digest it was hashed from, the approved set, and per unit the issue members and the step roles to spawn; the id function is a pure export that hashes digest plus approved set; unit keys are `repo#issue` in a multi-repo campaign and the bare issue number in a single-repo one, whichever S4 chose.
- #1791 (S6) and #1792 (S7) do not touch the guard or the validator; no overlap.

Out of scope: the receipt writer and `check` rules (S4), `pace-log --receipt` (S4), the shipped Workflow driver (S9), freshness or re-derivation in the guard.

## Touch-Paths
- `scripts/lib/state-write-guard.ts` (receipt binding in the `issues` leg: `receiptBindingError`)
- `scripts/lib/state-write-guard.test.ts` (red-first cases, incl. CLI exit codes)
- `scripts/lib/wave-receipt.ts` (S4's receipt module if it exists, else the file S4 exported the type from; adds `readReceiptFile`, `receiptHolds`, `receiptKey` only if S4 has no equivalent)
- `scripts/lib/wave-receipt.test.ts`
- `scripts/validate-worker-json.ts` (`--receipt` flag, membership refusal on the CLI and recover-transcript paths)
- `scripts/validate-worker-json.test.ts`
- `scripts/wave-plan.test.ts` (S4's file: one multi-repo fan-out case, plus the fan-out write only if S4's `check` does not already write every `--campaign-dir`)
- `src/references/blackhole-vcodes.md` (V-WAVE-02 row)
- `src/references/blackhole-state.md` (Write protocol step 3: receipt refusal bullet)
- `src/references/orchestrator-runtime.md` (Triage step 1: pass `--receipt`)
- `src/references/queue-dag.md` (`dispatch` field row: states the guard binding)
- `documentation/decisions/ADR-*-wave-plan-check-and-receipt.md` (only when S4 created it: one line under its binding section naming the guard and validator seams; no new ADR)

plus all generated dist trees per `scripts/lib/build/targets.ts` (run `bun run build`; `src/**` and `scripts/**` both compile into them).

Owner-gated paths: the repo has no `contributor-contract.json`, so none of the paths above is owner-gated.

## Documentation Impact
`src/references/blackhole-vcodes.md`, `src/references/blackhole-state.md`, `src/references/orchestrator-runtime.md`, `src/references/queue-dag.md` (all in Touch-Paths: the V-code row, the guard's refusal list, the triage command and the `dispatch` field now describe the binding, `V-DOCSYNC-01`). `documentation/decisions/**`: search-before-write considered, the wave-plan ADR is S4's and is amended in place, no new file under `documentation/` is created by this slice. `documentation/INDEX.md` is regenerated by the carry step, not hand-edited.

## Critical Files
- `scripts/lib/state-write-guard.ts`
- `scripts/validate-worker-json.ts`
- `scripts/lib/campaign-status/queue.ts`
- `scripts/lib/campaign-status/types.ts`
- `scripts/lib/forge-sync.ts`
- `scripts/queue-migrate.ts`

(S4's wave-plan CLI, lib and receipt module exist only after #1789 merges; they are under Touch-Paths, not here, so the existence check does not depend on the unmerged slice.)

## Codebase Conventions
- **Guard rules are pure helpers called from `validateStateWrite`.** `queueKeyError`, `queueEnumError` and `ledgerEnumError` (`scripts/lib/state-write-guard.ts:62-105`) each return `string | null` and the caller wraps it as `{ ok: false, reason }`. `receiptBindingError(candidateIssues, liveIssues, receiptDir)` follows that shape, and the "unchanged legacy value passes" comparison follows `ledgerEnumError`'s live-vs-candidate map (`:89-105`).
- **Reuse, never reimplement (`V-INT-02`).** Enums from `QUEUE_STATUSES`/`QUEUE_PHASES` (`scripts/lib/campaign-status/queue.ts`); the receipt id function and receipt type from S4; JSON reads from `readJsonFile` (`scripts/lib/fs.ts`); flags from `parseFlags` (`scripts/lib/argv-flags.ts`, `V-ARGV-01`); the `dispatch` and `QueueIssue` shapes from `scripts/lib/campaign-status/types.ts:35`.
- **Hand-rolled hash is forbidden.** `receipt_id` is recomputed only through S4's exported function; two implementations would let the writer and the verifier drift.
- **CLI conventions.** Guard CLI exit 0 ok / 1 refused (reason on stderr) / 2 usage (`scripts/lib/state-write-guard.ts:243-281`). The validator throws from `parseCliArgs` for a usage fault and exits 2, prefixes a refusal with its V-code (`V-AUTO-03: ...`, `scripts/validate-worker-json.ts:156`), and applies the check on the CLI and `--recover-transcript` paths, not hook mode (no issue there).
- **Tests**: `bun:test`, `makeTempDir` fixtures (`scripts/lib/fs.ts`), CLI cases spawn `bun run` like `runStateWriteGuardCli` in `state-write-guard.test.ts`; a regression test may carry its issue number in its title only; no issue numbers or change history in source comments (`V-DOC-06`), one canonical rationale per concept (`V-DOC-05`).
- **Build outputs**: regenerate with `bun run build`, never hand-edit generated trees. Content-gate ceilings and counts are re-derived live at implement time, never frozen from this plan.

## Database/API Schema Changes

No `queue.json`, ledger or config schema change: `dispatch`, `pr_facts` and `ac_count` already exist in `QueueIssue` (`scripts/lib/campaign-status/types.ts`). `wave-receipt.json` is S4's file; this slice only reads it. API baseline (`V-API-01`):

```ts
// scripts/lib/state-write-guard.ts (internal helper; validateStateWrite signature unchanged)
const receiptBindingError = (candidate: unknown, live: unknown, receiptDir: string): string | null;

// scripts/lib/wave-receipt.ts (reuse S4's equivalents where they exist)
export function readReceiptFile(file: string): { ok: true; receipt: WaveReceipt } | { ok: false; reason: string };
export function receiptHolds(receipt: WaveReceipt, key: string, role?: string, step?: string): boolean;
```

`readReceiptFile` refuses an absent file, unparseable JSON, a missing digest or approved set, and a stored `receipt_id` that differs from the recomputed one (reason: "receipt_id does not match its digest and approved set").

Guard rule table, evaluated per candidate entry against the live entry with the same key (an absent live entry counts as "not in-flight, no stamp"):

| Transition | Bound when | Authorized when |
|---|---|---|
| stamp gained or changed | candidate `dispatch` is present and differs from live `dispatch` | receipt holds (key, stamp.role, stamp.step) and `stamp.receipt_id === receipt.receipt_id` |
| turns in-flight | candidate status `in-flight`; live status in `QUEUE_STATUSES` and not `in-flight`, or entry absent | receipt holds key |
| phase change while in-flight | candidate status `in-flight`; live phase in `QUEUE_PHASES`; phase differs | receipt holds key, or the live entry carries a `dispatch` stamp |
| never bound | stamp removed, leaving in-flight, unchanged entry, live value outside the enum | n/a |

A bound transition with no readable receipt is refused with the receipt path and "run `wave-plan.ts check`". Every refusal reason names the entry, the transition and the remedy. The guard CLI and `installStateFile` gain the rule through `validateStateWrite`; callers that never create a bound transition (forge-sync of new `ready` entries, `pareto-score`, `queue-migrate`) behave exactly as today.

Validator contract: `--receipt <abs path to wave-receipt.json>` requires `--issue` (usage fault, exit 2, otherwise). A return for role R and issue N is refused (exit 1, `V-WAVE-02: ...`) unless the receipt holds (key(N), R) or, when `--campaign-dir` is also given, `<campaign-dir>/queue.json`'s entry N carries a `dispatch` stamp with role R. A receipt that fails `readReceiptFile` refuses every return. Without `--receipt`, behavior is byte-identical to today.

## Execution Strategy & Stop Conditions
- If `scripts/wave-plan.ts` or an exported receipt-id function is absent from `origin/main` when implementation starts, then stop and return `blocked` naming #1789 as the unmet dependency; never create the receipt writer or `check` in this slice.
- If S4's receipt has no field from which the approved set and digest can be read back (so `receipt_id` cannot be recomputed), then halt the guard task and return `blocked` quoting the receipt type; never hash a different input set.
- If a stamp-less in-flight entry is refused during any existing test in `forge-sync`, `queue-migrate` or `stack-repair`, then narrow the rule (legacy exemption) and add a test for it rather than editing those scripts.
- If CI shows a `V-CONTENTGATE-01` ceiling breach on `scripts/validate-worker-json.ts`, `scripts/lib/state-write-guard.ts` or `src/references/blackhole-state.md`, then move the new logic into `scripts/lib/wave-receipt.ts` or trim prose; never raise a ceiling.
- If `bun run build` changes a file outside the generated trees and the Touch-Paths, then revert that change and stop.
- If CI fails on a test unrelated to the guard, the validator or the receipt module, then record it in `worker_json` and file a forge issue; do not widen the diff.
- If the guard would refuse a write whose bound transitions are all absent, then abort that code path: an unbound write must never need a receipt.

## Task Breakdown
- [ ] **T0 Baseline (CI only, no local test run)**: record the base head SHA and its CI state via `gh pr checks`; confirm #1789 is merged with `git show origin/main:scripts/wave-plan.ts`; read S4's receipt type, id function, unit-key format and writer, and list them in the completion evidence. — **AC**: the evidence quotes the base SHA, its CI status, and S4's exported names and field names; no test command is run on the workstation; if S4's files are absent the run returns `blocked`.
- [ ] **T1 Red-first guard tests (written first, never run locally)** in `scripts/lib/state-write-guard.test.ts`, each with a live queue and a candidate in a temp dir, plus a receipt written with S4's writer or a fixture built through S4's id function: (a) tmp setting #42 `ready` to `in-flight` with no receipt file -> `ok:false`, and CLI exit 1; (b) the same with a receipt holding #42 -> ok; (c) a candidate gaining `dispatch` for #42 role `implementer` step `implement` when the receipt holds only `reviewer-77` -> refused; with a matching receipt and `stamp.receipt_id` -> ok; a stamp whose `receipt_id` differs from the receipt's -> refused; (d) phase change `implement` to `review` on an in-flight #42 not in the receipt and with no live stamp -> exit 1; the same entry with a live stamp -> ok; (e) a receipt whose approved set was edited after writing (id unchanged) -> refused as an edited receipt; (f) a live in-flight entry with no stamp, unchanged in the candidate -> ok with no receipt file; (g) a live `in-review` status remapped to `in-flight` -> ok; (h) a stamp removed and an `in-flight` entry going `merged` -> ok. — **AC**: cases (a), (c) mismatch, (d) no-stamp, (e) fail against today's guard in the first CI run (red) and every case passes after T3 (green); the red CI job and the green CI job are both quoted.
- [ ] **T2 Receipt reader** in `scripts/lib/wave-receipt.ts` (extend S4's module; never duplicate its id function): `readReceiptFile`, `receiptHolds`, key derivation matching S4. Tests in `scripts/lib/wave-receipt.test.ts`: absent file, malformed JSON, edited approved set, edited digest, holds/not-holds by role and step. — **AC**: `wave-receipt.test.ts` passes in CI; `grep -n "createHash\|sha256" scripts/lib/wave-receipt.ts scripts/lib/state-write-guard.ts scripts/validate-worker-json.ts` shows no hashing outside S4's single id function.
- [ ] **T3 Guard rule** in `scripts/lib/state-write-guard.ts`: add `receiptBindingError` per the rule table, call it in `validateStateWrite` after the live file is read and before the `!liveExists` early return, only when `entityKey === 'issues'`; derive the receipt dir from the live path (tmp path on a first write) and the repo part of the key from `<dir>/config.json` when S4's key format needs it. — **AC**: T1 passes in CI; `validateStateWrite`'s signature and the CLI flags are unchanged (`git diff` shows no change to `parseCliArgs`); `scripts/queue-migrate.test.ts`, `scripts/forge-sync.test.ts` (or their equivalents) stay green in CI with no edit to those scripts.
- [ ] **T4 Red-first validator tests then `--receipt`**: in `scripts/validate-worker-json.test.ts` add `implementer-77` return (`--role implementer --issue 77`) against a receipt holding `reviewer-77` -> exit 1 with a `V-WAVE-02` line; against a receipt holding `implementer-77` -> exit 0; `--receipt` without `--issue` -> exit 2; an edited receipt -> exit 1; a `--campaign-dir` queue whose entry 77 carries an `implementer` stamp and a receipt that no longer holds it -> exit 0; no `--receipt` -> output identical to today. Then implement the flag in `scripts/validate-worker-json.ts` for the CLI and `--recover-transcript` paths through `readReceiptFile`/`receiptHolds`, update the usage text. — **AC**: the three red cases fail in the first CI run and pass after the change; `bun run scripts/validate-worker-json.ts` with no args still prints the usage block listing `--receipt`; hook mode (`--hook`) behavior is unchanged (existing hook tests green).
- [ ] **T5 Multi-repo fan-out**: in `scripts/wave-plan.test.ts` add a two-campaign-dir case: after a passing `check` with two `--campaign-dir` values, both dirs hold a byte-identical `wave-receipt.json` (same `receipt_id`); the guard run in dir A refuses a stamp for a unit keyed to repo B and accepts one keyed to repo A. If S4's `check` already writes every named dir, no production change; otherwise add the per-dir atomic write (`.tmp` then rename) to S4's writer. — **AC**: the new case passes in CI; `sha256sum` of the two receipt files in the test fixture is equal (asserted in the test); a single-`--campaign-dir` run still writes exactly one receipt.
- [ ] **T6 Docs and V-code**: add the V-WAVE-02 row to `src/references/blackhole-vcodes.md` (BLOCK, "state write or worker return outside the wave receipt", enforcement site `scripts/lib/state-write-guard.ts` and `scripts/validate-worker-json.ts`); add the receipt refusal bullet to `blackhole-state.md` Write protocol step 3; add `--receipt` to `orchestrator-runtime.md` Triage step 1; extend the `dispatch` row in `queue-dag.md`; add one line to S4's ADR when it exists. Run `bun run build`. — **AC**: `grep -nF 'V-WAVE-02' src/references/blackhole-vcodes.md` returns the row with severity `BLOCK`; `grep -n "receipt" src/references/blackhole-state.md src/references/orchestrator-runtime.md src/references/queue-dag.md` finds each edit; `bun run verify` is green in CI (V-CONTENTGATE, V-TREE-01, doc-health, vcode parity); no hand edit under a generated tree.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |

## Scope Amendments

- widen: `scripts/lib/wave-plan.ts`. S4 inlined the id hash in `buildReceipt` and exported no id function. The plan forbids a second hash, so the hash moved into an exported `receiptId` that `buildReceipt` and every verifier call; it now also covers each unit's step and chain, and (#2511) its group members.
- widen: `scripts/lib/wave-receipt.ts` is new. S4 had no receipt module, so the plan's "else the file S4 exported the type from" fallback resolved to a new file.
- widen: `scripts/lib/build/facts.ts`. `VCODE_TABLE_ROW_COUNT` rises by one for the V-WAVE-02 row (V-GROUND-01 counts the table).
- widen: `scripts/wave-plan.ts`. Every campaign dir sharing a repo name gets a `repo@dir` id, not only the later ones, so a bare `repo#N` unit key never names two dirs.
- The plan's ADR line is skipped: no wave-plan ADR exists on main.
