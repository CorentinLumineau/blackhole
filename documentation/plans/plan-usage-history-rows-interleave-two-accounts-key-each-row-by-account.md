---
type: plan
summary: "Key every usage-history row by account so the cache guard and the status-page pace row read only the session's own weekly readings"
status: archived
outcome: implemented
review_trigger: "on issue-close #2667"
created: 2026-12-21
last_updated: 2026-12-21
---
# Plan - Issue #2667

## Objective
Make each session read only its own account's weekly usage readings from the shared `.blackhole/usage-history.jsonl`, by keying every history row with the account key blackhole already uses for worker slots (design Option B, ADR-137, owner-approved 2026-12-21). Fixes: (1) the false SKIP, where the rate-limit cache guard refuses account A's own cache because account B's row is newest; (2) the false accept of B's cache by A's session when the cache file is shared; (3) the status-page Pace row showing B's pace when the cache guard refuses. `liveAccountWindows` (Peers row) keeps reading every row and is out of scope (#2663). Pareto: gain 5, effort 3, priority 40.

Data-structure orientation (verified at the production call sites, not declarations): `foreignCacheReason` consumes `readUsageHistory(...)` rows and reduces to the newest (`scripts/lib/usage-source.ts:132-133`); `paceOf` filters `history` by `observed_at` and appends the session's own reading (`scripts/lib/campaign-status/budget.ts:121-126`); `accountKey(env)` returns a string and is called with an env object (`scripts/lib/worker-slots.ts:62-64`).

## Touch-Paths
- `scripts/lib/usage-history.ts`
- `scripts/lib/usage-history.test.ts`
- `scripts/lib/usage-budget.ts`
- `scripts/lib/usage-source.ts`
- `scripts/lib/usage-source.test.ts`
- `scripts/usage-probe.ts`
- `scripts/usage-probe.test.ts`
- `scripts/lib/campaign-status/budget.ts`
- `scripts/lib/campaign-status/budget.test.ts`
- `src/references/blackhole-state.md`
- `src/references/run-context.md`
- `src/references/status-page.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
- `src/references/blackhole-state.md` § Paths (line 46 row for `usage-history.jsonl`): add the optional `account` field to the row field list, state rows are one per (`observed_at`, `account`). Edit the `src/` source, then rebuild (`bun run build`) so generated trees follow; never hand-edit generated output.
- `src/references/run-context.md` (cache guard paragraph): the anchor is per account (own newest row, else newest unkeyed row, never another key's); correct "one file per machine" to "one file per config dir by default, one per machine only when `resource_policy.pace.cache_path` is set" (`scripts/lib/rate-limit-cache.ts:44-47`).
- `src/references/status-page.md` (Pace row, ~line 288): the Pace row reads the session's own rows.
- ADR-137, the decisions INDEX row and the Active Constraints bullet are already staged by the design route (`.blackhole/staged/2667/`); not re-staged here. Search-before-write: no new `documentation/` file is created by this plan beyond the staged plan body.

## Critical Files
- `scripts/lib/usage-source.ts`
- `scripts/lib/usage-history.ts`
- `scripts/lib/worker-slots.ts`

## Codebase Conventions
- Reuse `accountKey` from `scripts/lib/worker-slots.ts:62-64` (`V-INT-02`); add no second hash of `CLAUDE_CONFIG_DIR`. Check at implement time that importing `worker-slots.ts` from `usage-history.ts`/`usage-source.ts` creates no import cycle; if it does, import it only from the callers that already depend on it and pass the key down as a string.
- One filter helper in `scripts/lib/usage-history.ts` owns the account rule (SRP, `V-DRY-01`); every reader goes through it.
- Optional field on `WeeklyReading` (`scripts/lib/usage-budget.ts:292`); `isReading` accepts rows with or without `account` and refuses only a present non-string `account`.
- `readJsonl` keeps whole parsed objects (`scripts/lib/fs.ts:72-82`), so keyed rows survive an older plugin's rewrite; no migration script (legacy rows age out under `MAX_LINES`).
- Tests: bun test, colocated `*.test.ts`; local runs only scoped, through `with-test-lock`; CI is the full-suite verification (`ci-first-verification`).
- Comments: carry the anchor-rule invariant once, at the helper definition; reference it by symbol elsewhere. No issue numbers in source comments (`V-DOC-06`).
- Never write a raw path, account id or domain into code comments, fixtures or docs: fixtures use neutral synthetic keys such as `acct-a` / `acct-b`.

## Database/API Schema Changes
Row baseline for `.blackhole/usage-history.jsonl` (one JSON object per line, newest `MAX_LINES` kept):

| Field | Before | After |
|---|---|---|
| `observed_at` | number, required | unchanged |
| `used_percentage` | number, required | unchanged |
| `resets_at` | number, required | unchanged |
| `account` | absent | optional string = `accountKey(env)` (`BLACKHOLE_ACCOUNT`, else 12-hex digest of the config dir); a stamped row always carries it, an unkeyed legacy row omits it |

Signature changes: `foreignCacheReason(limits, historyPath, now, account = accountKey())` (trailing default parameter, existing callers compile); `appendUsageReading` replaces an earlier row only when both `observed_at` and `account` match (an unkeyed new row matches only unkeyed rows).

Anchor rule (pinned by tests, one helper): given history rows, the session's key `K` and `now`: the anchor is the newest row whose `account === K`; if the session has no row with key `K`, the newest unkeyed row (no `account` field); rows carrying another key never anchor. The existing "last probed window already reset => no anchor => cache read unchecked" behaviour is kept (an anchor with `resets_at <= now` returns no refusal). Note on the design text: the design sketch said unkeyed rows apply when the session has no *unexpired* own row; this plan follows the stated constraint ("if I have none") literally, i.e. any row with key `K` suppresses the unkeyed fallback. Pin this in a test.

Writers: `scripts/usage-probe.ts` `writeReading` and `scripts/lib/usage-source.ts` `fileProvider` both stamp `account: accountKey(env)`; `fileProvider` uses `options.env ?? process.env`.
Readers: `cacheProvider` (key from `options.env ?? process.env`, threaded from `usageSourceFor`) and `campaign-status/budget.ts` (`foreignCacheReason` at ~215 and the `paceOf` history input at ~219) resolve the same key. `liveAccountWindows` and `scripts/campaign-status.ts:557` are unchanged.

## Dependency Blast-Radius
| consumer | classification | note | verification |
|---|---|---|---|
| `scripts/lib/usage-budget.ts:292` (`WeeklyReading`) | TRANSPARENT | optional field; literals still type-check | reasoned: optional property |
| `scripts/lib/usage-history.ts:17` (`isReading`) | TRANSPARENT | accepts keyed and unkeyed rows | reasoned: validator widened, never narrowed for valid old rows |
| `scripts/lib/usage-history.ts:24` (`appendUsageReading`) | TRANSPARENT | dedupe on (`observed_at`, `account`) | reasoned: same-account behaviour unchanged |
| `scripts/lib/usage-source.ts:120` (`fileProvider`) | TRANSPARENT | stamps key | reasoned: additive field |
| `scripts/lib/usage-source.ts:146` (`cacheProvider`) | TRANSPARENT | passes session key | reasoned: default keeps callers correct |
| `scripts/lib/campaign-status/budget.ts:215,219` | TRANSPARENT | same key, filtered history | reasoned: updated in same PR |
| `scripts/campaign-status.ts:557` (`liveAccountWindows`) | TRANSPARENT | still reads every row | reasoned: untouched |
| `scripts/pace-gate.ts`, `pace-floor.ts`, `usage.ts`, `usage-budget.ts`, `run-context.ts` | TRANSPARENT | all via `usageSourceFor` | executed at implement time: scoped tests of these files stay green |
| `scripts/lib/state-branch.ts:30` | TRANSPARENT | file name unchanged, still local | reasoned: no path change |

## Threat Model
Surface: a local JSONL file stores a new identity-derived field; no network, auth or endpoint is added.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | A session writes rows under another account's key and so anchors or hides that account's cache check | Low | Key comes from the local environment only (`BLACKHOLE_ACCOUNT` or config dir); same trust boundary as the worker-slot store and the file itself, which any local process could already edit | Accepted Risk |
| Tampering | A hand-edited row with a non-string `account` or hostile value | Low | `isReading` refuses a non-string `account`; the value is only compared by equality, never used as a path, shell or log template | Mitigated |
| Repudiation | Which account wrote a row is not attributable | Low | Key is a 12-hex digest of a local path or an operator-set label, not an email or OAuth id (ADR-137 keeps the "no identifier stored" stance); attribution beyond that is not a goal | Accepted Risk |
| Information Disclosure | Key reveals the config-dir path or an account email | Medium | `accountKey` stores a sha256 digest, never the path; no account email, OAuth id or raw path is written to code comments, fixtures, docs or the row. `BLACKHOLE_ACCOUNT` is an operator label and the existing worker-slot store already persists it | Mitigated |
| Denial of Service | Keyed/unkeyed mix makes the guard refuse a valid cache and SKIP the campaign | Medium | Fallback rule: unkeyed rows anchor only without an own-keyed row; existing unkeyed tests must pass unchanged; two accounts sharing one config dir share one key and keep today's `resets_at` check (no regression) | Mitigated |
| Elevation of Privilege | None: no new permission, process or command execution path | Low | n/a | Mitigated |

## Execution Strategy & Stop Conditions
- If importing `accountKey` into `usage-history.ts` or `usage-source.ts` creates an import cycle, then stop and pass the key as a string argument from callers that already import `worker-slots.ts`, instead of adding a second hash helper.
- If any pre-existing `usage-source.test.ts` case about an unkeyed foreign cache fails after the change, then revert the anchor edit and fix the helper; never edit those cases to pass.
- If the regression tests do not fail on the plan base before the fix lands, then halt and re-examine the reproduction instead of continuing to implement.
- If a changed file outside the Touch-Paths appears in `git diff --stat`, then revert that file and file a separate issue.
- If `bun run build` leaves generated trees differing from a clean rebuild, then rerun the build rather than hand-editing generated output.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run the scoped tests of the four touched test files (`usage-history`, `usage-source`, `usage-probe`, `campaign-status/budget`) through `with-test-lock` before editing. — **AC**: baseline pass/fail counts for those four files quoted in the completion evidence.
- [ ] **T1 Row shape and anchor helper**: In `scripts/lib/usage-history.ts` and `scripts/lib/usage-budget.ts`, add optional `account` to `WeeklyReading`, accept it in `isReading` (refuse a non-string), dedupe `appendUsageReading` on (`observed_at`, `account`), and add one exported helper implementing the anchor rule for a key and a history. — **AC**: `usage-history.test.ts` has cases proving two rows with equal `observed_at` and different `account` are both kept, a same-account row replaces, a row with a non-string `account` is dropped, and the helper returns the newest own-keyed row, else the newest unkeyed row, never another key's row (`bun test scripts/lib/usage-history.test.ts` green).
- [ ] **T2 Writers stamp the key**: `scripts/usage-probe.ts` `writeReading` and `scripts/lib/usage-source.ts` `fileProvider` append rows with `account: accountKey(env)` reusing `accountKey` from `scripts/lib/worker-slots.ts`. — **AC**: `usage-probe.test.ts` asserts the appended row carries `account` equal to `accountKey` of the test env, and a `usage-source.test.ts` case asserts a usage-file read appends a keyed row; `grep -rn "createHash" scripts/lib/usage-history.ts scripts/lib/usage-source.ts scripts/usage-probe.ts` returns no match (scope: those three files; no exemptions).
- [ ] **T3 Readers resolve the same key**: `foreignCacheReason` takes a trailing `account` (default `accountKey()`), anchors through the helper; `cacheProvider` passes `accountKey(options.env ?? process.env)`; `campaign-status/budget.ts` passes the same key to `foreignCacheReason` and feeds `paceOf` only the helper-filtered own history. — **AC**: tests in `usage-source.test.ts` and `campaign-status/budget.test.ts` pass (see T4/T5), and `liveAccountWindows` tests in `usage-history.test.ts` pass unchanged with rows of mixed keys all counted.
- [ ] **T4 Regression test at `usageSourceFor` level (write first, red)**: In `scripts/lib/usage-source.test.ts` add an interleaved two-account case: history rows keyed `acct-a` (reset ~+90 h) and `acct-b` (reset ~+109 h) with `acct-b` newest; call `usageSourceFor` with env selecting `acct-a` and a cache carrying A's window. Also cover: B's cache refused for A when shared; own-keyed row suppresses a newer unkeyed row; only-unkeyed rows anchor exactly as today; another key's rows never anchor; own newest row expired gives no refusal. — **AC**: before the fix the A-reads-own-cache case fails (cache refused, `final: true`) and after the fix all new cases and every existing `another account wrote the shared cache` case pass unchanged.
- [ ] **T5 Pace row test (write first, red)**: In `scripts/lib/campaign-status/budget.test.ts`, in the not-probed branch via `readBudgetPanel` with history interleaving `acct-a` and `acct-b` rows for env `acct-a`, assert the pace is computed from `acct-a`'s rows only, and that an unkeyed-only history still produces today's pace. — **AC**: test fails on the plan base (pace uses B's window) and passes after T3.
- [ ] **T6 Docs and rebuild**: Update `src/references/blackhole-state.md` § Paths row, `src/references/run-context.md` guard paragraph and `src/references/status-page.md` Pace note from `src/`, then run `bun run build`. — **AC**: the `usage-history.jsonl` row in `src/references/blackhole-state.md` lists `account`; `grep -n "one file per machine" src/references/run-context.md` returns no match (scope: that file; no exemptions); `git status` shows generated trees regenerated by the build and no hand edit.
- [ ] **Verify Integrity**: Typecheck and lint the changed files, scoped tests of the four test files green, push and read CI (full suite runs in CI only). — **AC**: scoped tests, typecheck and lint clean locally and the CI run on the pushed head is green, job names and statuses quoted in the completion evidence.

## Sprint Contract
Per-task acceptance criteria above are the contract; the definition of done adds: both history writers stamp the key, both `foreignCacheReason` callers resolve the same key, the anchor rule is pinned by tests, `liveAccountWindows` still reads every row, existing unkeyed foreign-cache tests pass unchanged, the interleaved two-account regression exists at `usageSourceFor` level, docs rebuilt from `src/`, and no raw path, account id or domain appears in comments, fixtures or docs.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files (13 files; the six docs/test pairs are one cohesive row-contract change, kept in one PR) |
| `touch_paths_ssot_gap` | PASS |
