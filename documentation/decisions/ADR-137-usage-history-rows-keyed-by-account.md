---
type: adr
summary: "Each usage-history.jsonl row carries an optional account key (BLACKHOLE_ACCOUNT, else a hash of the config dir, reused from worker-slots accountKey); the rate-limit cache guard and the status-page pace row anchor on the session's own rows, with unkeyed rows as a fallback only when the session has none of its own"
status: accepted
review_trigger: "on a change to the usage-history row shape, the cache guard anchor (foreignCacheReason), or on issue-close #2663"
created: 2026-12-21
last_updated: 2026-12-21
related:
  - documentation/reference/product-principles.md
---

# ADR-137: Usage-history rows are keyed by account

## Status

accepted (Design Track; owner decision PD-61 and the 2026-12-21 decision entry under `autonomy.mode: full`; see § Gate)

### What the owner needs to decide (R-003 executive summary)

- **What**: how a session tells its own weekly usage readings apart from another account's in the one shared
  `.blackhole/usage-history.jsonl`. The provisional choice (Option B) adds an optional `account` field to every row,
  using the account key blackhole already uses for worker slots (`BLACKHOLE_ACCOUNT`, else a hash of the Claude
  config dir). The cache guard and the status-page pace row then read only the session's own rows. Rows without the
  field, written before the change or by a session on an older plugin, count only when the session has no row of its
  own.
- **Why**: the route asked for design (`needs_design`). This changes a stored row shape, and the owner's own comment
  set out two approaches with different trade-offs. The reproduction below also shows a second symptom the comment
  did not cover: when the cache guard refuses, the status page shows the other account's weekly pace as this one's.
- **Evidence**: on `origin/main` d64249e82, with history interleaving account A (reset at +90 h) and account B (reset
  at +109 h), B's line newest: A's own cache is refused (`scripts/lib/usage-source.ts:133-138`, the #2662 false SKIP);
  B's cache is accepted by A's session (the same lines; this matters when the cache file is shared); and the pace row
  computes B's pace (`scripts/lib/campaign-status/budget.ts:121-126`, `:219`; `scripts/lib/usage-budget.ts:320`). The
  account key exists at `scripts/lib/worker-slots.ts:62-64`.
- **Per-option consequence**:
  - **A** (accept any recent unexpired reading): a one-function change with no schema change. Its strongest case is
    exactly that: no new field and no legacy rows, and it removes the false SKIP. Its cost is that it turns the guard
    off in the case it exists for. When two accounts share one cache, the foreign cache is accepted whenever the other
    account has probed in the last week. It also leaves the pace row showing the other account's pace.
  - **B** (account key per row, provisional): fixes the false SKIP, closes the false accept, and fixes the pace row,
    in about five files with one optional field. Its cost is a row-schema change. Two accounts that share one config
    dir (the #1377 desktop account switch) get one key, so they stay on today's `resets_at` check.
  - **C** (one history file per account): no row-schema change. It breaks the Peers row's two-account detection and
    the state-branch exclusion by file name, and the guard has no anchor until each account probes again.
- **Next**: if the aggregate returns `ready`, the promote stage stages the ADR and a Standard-track plan implements
  Option B. If it returns `blocked`, the owner picks A, B or C. Under `autonomy.mode: full` the agent may decide
  and report.

## Requirements Framing

Issue #2667 (part of #2663, which follows #2662). Acceptance criteria:

1. **Verify first.** Reproduce two interleaved readings with different `resets_at` and show whether `weeklyPace` or
   the pace gate uses the other account's reading.
2. **If it does**, make each pace computation use only the current account's readings (by `resets_at` or by keying
   the history by account), with a regression test.

Verification done at draft time (offline script through `with-test-lock`, importing the live modules at d64249e82):

| Probe | Result | Reading |
|---|---|---|
| `foreignCacheReason(A's cache)` with B's row newest | refused | the #2662 false SKIP: the gate sees no reading and `final: true` stops the chain (`usage-source.ts:147`, `:255`) |
| `foreignCacheReason(B's cache)` with B's row newest | accepted | false accept when two accounts share one cache file (a shared config dir, or a `resource_policy.pace.cache_path` set in the shared `config.json`) |
| `weeklyPace(history only)` | `decelerate`, required 0.72 %/h | B's window: the reading is B's, shown on A's status page |
| `weeklyPace(history + A's own reading)` | A's window | the owner's comment holds here: an own reading anchors the window |

So the owner's root-cause comment is right about the false SKIP and right that `weeklyPace` is safe *when* `paceOf`
appends an own reading. It does not cover the not-probed branch: after a refusal, `readBudgetPanel` passes no own
reading (`budget.ts:150-156`), so the pace row shows the other account's pace. AC2 therefore covers both the
`foreignCacheReason` anchor and the `paceOf` input. The pace gate (`scripts/pace-gate.ts:62`) does not call
`weeklyPace`. It is affected only through the cache guard's refusal.

Constraints: no ruling in `documentation/reference/product-principles.md` (revision 9) touches usage pacing.
`liveAccountWindows` and the Peers row note belong to #2663 and stay out of scope. Pareto: gain 5, effort 3, priority
40, above the 30 floor.

## Options + Trade-off Matrix

Decision type `data-model-change`. Rubric: Risk 35, Reversibility 25, Maintainability 20, Effort 20
(`design-rubric.md`). Scores run 1-5, and 5 is best.

| Option | Risk | Reversibility | Maintainability | Effort | Weighted |
|---|---|---|---|---|---|
| A: accept any unexpired recent reading | 1 | 5 | 3 | 5 | 3.20 |
| B: account key per history row | 4 | 4 | 4 | 3 | 3.80 |
| C: one history file per account | 2 | 3 | 3 | 2 | 2.45 |

- **A.** `foreignCacheReason` compares the cache with every unexpired reading instead of the newest one. Risk 1: with
  two accounts on one shared cache, both windows are always in the history, so the guard accepts either. That is the
  #1377 case the guard was built for. It also does not touch the pace-row mixing. Reversible and cheap.
- **B.** An optional `account` field from `accountKey(env)` (`worker-slots.ts:63`, reused under `V-INT-02`). It
  anchors on the newest same-key row, keeps the 900 s `resets_at` check inside those rows, and filters `paceOf`'s
  history the same way. Unkeyed rows are a fallback, used only when the session has no unexpired row of its own key.
  Risk 4, not 5: two accounts under one config dir share a key and stay on today's check, and a session on an older
  plugin keeps today's behavior for itself until it upgrades. Reversibility 4: the field is optional and ignored by any reader that does not look for it.
- **C.** `usage-history-<key>.jsonl`. This touches six path sites, `MACHINE_FILES` (exact names,
  `state-branch.ts:30`: a miss pushes per-machine data to the state branch), and `liveAccountWindows`, which then has
  to glob. The old file is orphaned, and the guard runs without an anchor until each account probes again.

**Provisional Chosen: Option B.** The primary's margin over A is (3.80 - 3.20) / 3.80 = 15.8 %, below the 30 %
dominance delta (`scripts/lib/config-defaults.ts:59`). The aggregate is therefore likely to return `blocked` on
dominance whatever the critics score. The high Effort and Reversibility scores give A a weighted total close to B's,
even though A fails the safety property this guard exists for.

ADR citations: none. No ADR is cited as decisive evidence (`adr_citations: []`). The guard's history is commit
5d1d1aa81 (#1471, closes #1377), which states that "no account email or identifier is read or stored". Option B
stores a config-dir hash, not an account email or OAuth id. See the Assumption Audit.

## Adversarial Evaluation

Pending. At draft stage the workflow spawns the two blind critics on the options brief, with the provisional Chosen
and the owner's stated preference stripped. Their synthesis is added here once the aggregate has run.

## Component Decomposition

N/A: single-component design. The change stays inside the one existing usage-history row contract: two writers, two
readers and one validator. It adds no new boundary, module or service.

## Design Principles Validation

| Axis | Mark | Note |
|---|---|---|
| SRP | ✓ | `usage-history.ts` still owns the row shape. Readers filter through one helper there, so the account rule is not repeated in each reader |
| DRY / `V-INT-02` | ✓ | reuses `accountKey` from `worker-slots.ts:63` rather than a second hash of `CLAUDE_CONFIG_DIR` |
| KISS | ✓ | one optional field and one filter helper, with no migration script; legacy rows age out under the 200-line cap |
| YAGNI | ✓ | no OAuth-id lookup and no per-account Peers logic (that belongs to #2663) |
| OCP | ~ | `foreignCacheReason` gains a trailing `account` parameter with a default. Existing callers compile, but the default reads `process.env` |
| Pattern | ✓ | same identity-key pattern as the worker-slot store (`resolveStore`, `worker-slots.ts:74-78`) |

## Refactoring Impact Analysis

Interfaces changed: the `WeeklyReading` row (optional `account`), `foreignCacheReason(limits, historyPath, now,
account?)`, the `appendUsageReading` dedupe key, and the `paceOf` history input.

| Consumer | Classification | Note |
|---|---|---|
| `scripts/lib/usage-budget.ts:292` | TRANSPARENT | `WeeklyReading` gains an optional `account`; existing literals still type-check |
| `scripts/lib/usage-history.ts:17` | TRANSPARENT | `isReading` accepts rows with or without `account` and refuses only a non-string `account` |
| `scripts/lib/usage-history.ts:24` | TRANSPARENT | dedupe on `(observed_at, account)`; behavior within one account is unchanged |
| `scripts/lib/usage-history.ts:34` | TRANSPARENT | `liveAccountWindows` reads `resets_at` only (#2663 may switch it to keys) |
| `scripts/usage-probe.ts:160` | TRANSPARENT | `writeReading` stamps `accountKey(process.env)`; updated in the same PR |
| `scripts/lib/usage-source.ts:120` | TRANSPARENT | `fileProvider` stamps `accountKey(options.env ?? process.env)` |
| `scripts/lib/usage-source.ts:146` | TRANSPARENT | `cacheProvider` passes the session key |
| `scripts/lib/campaign-status/budget.ts:215` | TRANSPARENT | the parameter default keeps this call correct |
| `scripts/lib/campaign-status/budget.ts:219` | TRANSPARENT | history filtered to own rows (unkeyed rows only as a fallback) before `buildBudgetPanel` |
| `scripts/campaign-status.ts:557` | TRANSPARENT | same file name and same `resets_at` read |
| `scripts/lib/state-branch.ts:30` | TRANSPARENT | file name unchanged, still local only |
| `scripts/pace-gate.ts:62`, `pace-floor.ts:48`, `usage.ts:42`, `usage-budget.ts:138`, `run-context.ts:83` | TRANSPARENT | all go through `usageSourceFor` |
| Older plugin versions writing the same file | TRANSPARENT | `readJsonl` keeps whole parsed objects (`fs.ts:72-82`), so keyed rows survive their rewrite. Their unkeyed rows are ignored by any session that has its own keyed row, and that older session keeps today's behavior |
| `src/references/blackhole-state.md:46` | DEPRECATION | the row field list gains `account`; doc update in the same PR |
| `src/references/run-context.md:110` | DEPRECATION | the guard paragraph says the anchor is per account; doc update in the same PR |

No BREAKING consumer.

### Follow-up plan sketch (Option B, for the Standard-track plan after the Gate)

Touch-Paths: `scripts/lib/usage-history.ts`, `scripts/lib/usage-budget.ts`, `scripts/lib/usage-source.ts`,
`scripts/usage-probe.ts`, `scripts/lib/campaign-status/budget.ts`, their `*.test.ts`, `src/references/blackhole-state.md`,
`src/references/run-context.md`, `src/references/status-page.md`, plus all generated dist trees per
`scripts/lib/build/targets.ts`.

- AC1 (repro, red first): a `usage-source.test.ts` case with interleaved rows keyed `a`/`b`. Session `a`'s own cache
  is read (today: refused), and `b`'s cache is refused for session `a` when the cache is shared.
- AC2: a `budget.test.ts` case where, in the not-probed branch, `readBudgetPanel` for account `a` computes pace from
  `a`'s rows only (today: `b`'s window).
- AC3: with no own-keyed unexpired row, unkeyed rows anchor exactly as today, and the existing `another account
  wrote the shared cache` suite passes unchanged. With one own-keyed row, a newer unkeyed row from another window
  neither refuses the session's own cache nor enters its pace.
- AC4: `appendUsageReading` keeps two rows with the same `observed_at` and different `account`.

## Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| Two accounts on one campaign use different `CLAUDE_CONFIG_DIR`s | ~ | True in #2662. False in #1377 (desktop account switch under the default config dir), where both share one key and keep today's `resets_at` check: no regression, no gain |
| `accountKey` is stable for one account across sessions | ✓ | it depends only on `BLACKHOLE_ACCOUNT` or the config-dir path (`worker-slots.ts:63-64`) |
| A config-dir hash is not the account identifier #1471 chose not to store | ~ | it is a 12-hex digest of a local path, not an email or OAuth id. The worker-slot store already persists it |
| Older plugin writers keep the new field on rewrite | ✓ | `readJsonl` pushes each parsed object whole (`fs.ts:72-82`), and `writeJsonlCapped` stringifies them back (`fs.ts:85-90`) |
| Legacy unkeyed rows disappear within one weekly window | ✗ | not with mixed plugin versions. Plugin caches are per config dir and keyed by version, so an account on an older plugin writes unkeyed rows indefinitely. The fallback rule (unkeyed rows count only without an own-keyed row) is what makes this safe, not expiry |
| Mixed plugin versions across the two accounts | ◐ | the upgraded account is fixed. The older one keeps today's mixing for itself until it upgrades. The fix does not reach it, and nothing forces the upgrade |
| "The cache is one file per machine" (`run-context.md:110`) | ✗ | it is one file per config dir by default (`rate-limit-cache.ts:44-47`); one per machine only when `resource_policy.pace.cache_path` is set. The follow-up corrects the sentence |
| The pace gate itself does not mix accounts | ✓ | `pace-gate.ts` never calls `weeklyPace`; it is hit only through the guard's refusal |

## Gate

- `autonomy.design_autonomy`: absent from config, so it resolves to the default `true`.
- `design-aggregate.ts` verdict (`.blackhole/plans/issue-2667-design-verdict.json`): **`status: blocked`**,
  `winner: null`, reason `[dominance]` only. All three scorers chose Option B: primary margin 15.8 %, critic A 1.4 %,
  critic B 6.6 %. No critical finding and no BREAKING consumer.
- **status: approved** (owner decision recorded 2026-12-21). PD-61 answered *b) account-keyed history rows*; the
  2026-12-21 decision entry approves Option B under `autonomy.mode: full` (the agent decides design approvals and
  reports to the owner). Promoted verbatim from `.blackhole/plans/issue-2667-design.md` with
  `resume_context: design_approved`; `design-aggregate.ts` and the blind critics were not re-run.
- Next: a Standard-track plan implements Option B from the follow-up plan sketch above (AC1-AC4).
