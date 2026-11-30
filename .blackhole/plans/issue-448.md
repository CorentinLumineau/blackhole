---
issue: #448
plan_base_commit: 41ae5bb
rulings_checked_at: 4
track: quick
task_type: feature
threat_screen_passed: true
ui_gate: null
---

# Plan - Issue #448

## Refresh note (2026-08-07, against `origin/main` @ `8de7f7f`)

This is a **refresh**, not a rewrite. Three things changed since the plan's prior base
(`ca7ad1e`) and are each resolved below without re-litigating the design already agreed with
#447's planner:

1. **Dependency merged.** #447 is `status: merged` (PR #470, squashed as `8de7f7f`) —
   `.blackhole/queue.json`'s `447` entry confirms this and `448`'s entry already carries
   `depends_on: [447]` with `status: ready`. Task 0 below is retained as a verification step
   (cheap, and the orchestrator invariant it checks is still worth confirming at implement time)
   but is no longer a blocking unknown — it is expected to pass immediately.
2. **`file-patterns.json` verified against the real file, not the anticipated shape.** Read via
   `git show origin/main:templates/hooks/pretooluse/patterns/file-patterns.json`. Actual
   `sensitiveFiles[]` (14 entries): `env`, `env-suffixed`, `credentials-json`, `secrets-json`,
   `pem`, `private-key` (`.key`), `certificate` (`.crt`), `id-rsa`, `id-ed25519`, `ssh-dir`,
   `aws-credentials`, `netrc`, `npmrc`, `pypirc`. Each entry is exactly
   `{id, pattern: <JS-regex-source>, flags, reason}` — confirms the plan's Codebase Conventions
   row below, no shape surprises. **Coverage gap discovered**: issue #448's own AC #1 lists
   `*.p12` and `*.keystore` as example sensitive-filename patterns; **neither exists in the
   shipped `sensitiveFiles[]` array**. Per `V-INT-02` this plan still does **not** define a
   second list to cover the gap — see the new Task Breakdown item "Verify AC pattern coverage"
   below, which turns the gap into a logged `new_findings[]` row against #447's owned artifact
   rather than silent under-coverage or scope creep into `templates/hooks/pretooluse/**`
   (explicitly excluded from this plan's Touch-Paths).
3. **`implementer.md`'s insertion anchor moved.** PR #487 (issue #467, open, not yet merged —
   confirmed via `git -C /tmp/blackhole-campaign/wt-467 diff 3b229b6..601591c --
   src/agents/implementer.md`) inserts a new unconditional `## Carry Staged Artifacts` section
   in **exactly** the gap this plan originally targeted: between `### Execution Mode` and
   `### Verification Evidence Gate`. Because #467 is expected to land before #448 implements
   (both are `ready`/open against the same file, #467 has no `depends_on` on #448), this plan's
   new `### Sensitive-Filename Staging Gate` subsection is re-anchored to **after**
   `## Carry Staged Artifacts` and before `### Verification Evidence Gate` — see Touch-Paths and
   the design section below. Step 6 bullet ordering is unaffected: the new bullet still goes
   immediately before the "Commit, push, and open a PR..." bullet, now simply after more
   existing bullets (`Carry Staged Artifacts`, `Companion-doc sync`, lint/test, coverage-
   regression) than the pre-#467 file had. **If #467 has not yet merged when this plan's
   implementer session starts**, treat `### Execution Mode` (not `## Carry Staged Artifacts`) as
   the anchor instead — see Stop Conditions.

   Additionally, `scripts/lib/build/facts.ts` is now a contested file: `VCODE_TABLE_ROW_COUNT`
   moved `62→64` with #447/#470, and PR #486 (open, issue #478/#476 leg A) is independently
   bumping `EXPECTED_CHECK_COUNT` in the same file (its own PR body: "bump EXPECTED_CHECK_COUNT
   36→37" — computed against a base older than #470, since #470 already carried it to `38`; #486
   will need its own rebase, not this plan's concern). This plan's task below reads
   `VCODE_TABLE_ROW_COUNT` live and edits **only** that constant — `EXPECTED_CHECK_COUNT` is a
   different, unrelated counter (distinct check-registration total) that this issue never
   touches; do not read or write it.

**Track decision**: remains **quick**. None of the three changes above alter scope, touch a new
file, or introduce a security-sensitive surface beyond what was already planned — they relocate
an anchor and correct an assumed count to a verified one. No escalation to standard warranted.
(This sentence predates PR #500's security-mode review BLOCK on `V-THREAT-01` — see the
formal ## Threat Escalation Check section below, added in the following refresh, for the
recorded frontmatter stamp this informal sentence was never a substitute for.)

## Refresh note (2026-08-07, against PR #500's security-mode review — V-THREAT-01 BLOCK, F-00078)

PR #500's security-mode review returned **BLOCK** on `V-THREAT-01`: this plan's frontmatter
carried `track: quick` with `threat_screen_passed: null`, while the issue registers a new
BLOCK-severity security control (`V-SEC-11`). Per `V-THREAT-01`, a Quick-track plan touching a
security surface must carry an explicit stamp — the prose sentence above ("No escalation to
standard warranted") is a judgment, not the formal record the frontmatter field exists to hold.
This refresh resolves the BLOCK. **PR #500's code is unaffected and stays open** — the
implementer's TDD cycle and the derived `VCODE_TABLE_ROW_COUNT` bump were sound; only this
plan's threat-screen posture needed to be made explicit. See the new `## Threat Escalation
Check` section immediately below for the formal resolution: **Quick track retained,
`threat_screen_passed: true`, `task_type: feature`**.

## Threat Escalation Check (V-THREAT-01)

**Trigger**: `queue.json`'s issue #448 entry carries no `route` object (today's queue — router
dispatch not yet wired in for this issue), so there is no live `route.security_review_required`
flag to read. The review that returned the BLOCK ran in security mode anyway and flagged this
plan on content grounds — the issue itself defines a new **BLOCK**-severity V-code
(`V-SEC-11`). Absent a `route` object, this planner treats that as the trigger and runs the
3-question STRIDE-lite screen (Quick Track's threat-escalation bullet) rather than skipping it
on a technicality — an unstamped frontmatter field is the defect the review is BLOCKing on,
regardless of which formal path produced the trigger.

**3-question STRIDE-lite screen**:

1. **Does this change touch auth/authz?** No. The gate is a filename-pattern comparison run
   inside the implementer's own workflow before `git add` — it does not authenticate or
   authorize any actor, and it does not sit on an auth/authz code path.
2. **Does it read or write user data?** No. Per the plan's own design (see "Sensitive-Filename
   Staging Gate — design" above), the check is filename-only: it reads the *paths* about to be
   staged and tests them against `sensitiveFiles[]` regexes. It never opens, reads, or writes
   file *contents*, and it mutates no application or user data — its only effect is excluding a
   path from a `git add` invocation and emitting a `new_findings[]` row.
3. **Does it add or modify an endpoint?** No. This is a prompt-level instruction inside
   `src/agents/implementer.md`'s workflow text, not a runtime API surface, network listener, or
   request handler.

All three answers are **no** — by the letter of the Quick Track screen, escalation to Standard
is not required.

**Engaging with the key-rotation stake directly** (the reason a screen was warranted here at
all, despite the three "no" answers above): the plan's own prose states that once a
secret-shaped file is committed, "the only remedy left is key rotation, not a fix commit" — a
real, asymmetric-cost failure mode. But that is a **severity-of-consequence** argument, not a
**surface-of-attack** argument, and the STRIDE-lite screen (and the Standard Track's six-category
STRIDE table it would escalate to) tests the latter: auth boundaries, data flows crossing a
trust boundary, and network/endpoint surfaces — the dimensions a STRIDE table has categories
for (Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of
Privilege). A full STRIDE table over "does this regex correctly exclude sensitive filenames
before `git add`" would produce empty/N/A rows for Spoofing, Repudiation, Denial of Service, and
Elevation of Privilege — it adds review-process weight without adding assurance, because this
mechanism has no identity, no availability surface, and no privilege boundary to evaluate.

The actual assurance gap the review correctly surfaced is a different one — that `V-SEC-11` is
**prose-only with zero mechanical backstop** (F-00079, WARN, deferred to #438, the issue that
owns that entire class of prose-only gate). That is a control-*strength* question, not a
control-*surface* question, and a Standard-track Threat Model section would not have closed it
either: the mechanical backstop (turning this into code a hook actually runs) lives in #447's
PreToolUse hook wiring, which is explicitly outside this issue's Touch-Paths. Escalating this
plan to Standard would add a STRIDE table with four N/A rows and would not touch the real gap;
it would not have prevented F-00079 and would not prevent it now.

**Resolution**: **Quick track retained.** `threat_screen_passed: true`. The residual assurance
gap (prose-only enforcement) remains correctly tracked as a WARN follow-up at #438 rather than
folded into this plan as a Threat Model section that would not address it. `task_type: feature`
— this issue adds a new capability (a staging-time gate + its V-code), it is not a bug fix.

## Objective

Add a mechanical, filename-only staging gate to `src/agents/implementer.md` so an implementer
worker **refuses to `git add`** any path matching the shared sensitive-filename pattern set
before it ever reaches a diff — independent of, and prior to, `V-SEC-03`'s review-time content
scan. The refusal is reported to the orchestrator (`new_findings[]`) and to the PR description,
never silently dropped. Register the mechanism's own V-code (`V-SEC-11`, BLOCK) in the vcodes
SSOT so it is auditable and dedup-able like every other finding.

**Pareto gate**: Gain 6 (medium — a proactive filename gate closing an unbounded-cost failure
class), Effort 1 (xs — single prompt file + one SSOT row + a machine-checked constant bump).
Priority = 6 × (11 − 1) = **60** ≥ 30 (`documentation/audits/mercure-parity-surface.md` § 5b,
same row this issue was filed from). Passes the gate with margin; proceeding.

**`plan_base_commit` history**: original plan drafted at `ca7ad1e` (one merge ahead of the
orchestrator's dispatched `b126635e`, itself re-verified against `git rev-parse HEAD` at that
time — #466, docs-only, no Touch-Path relevance). Refreshed to `8de7f7f` for the dependency/
anchor/count reconciliation (three merges further: `33f8bbe`, `3b229b6`, `8de7f7f` — see Refresh
note above). This second refresh re-bases to `origin/main`'s `41ae5bb` to resolve PR #500's
`V-THREAT-01` review BLOCK (see the `## Threat Escalation Check` section above) — no
intervening commits touch this plan's Touch-Paths or its dependency/anchor findings, so nothing
else in this plan changes as a result of the re-base.

### Dependency decision — RESOLVED: #447 merged, #448 unblocked

**Status update**: #447 is `status: merged` in `queue.json` (PR #470, squashed as `8de7f7f`,
closed 2026-08-07). The sequencing analysis below is retained verbatim as the historical
rationale for why `depends_on: [447]` was the correct call — it is no longer a live decision,
it is a closed one. `queue.json`'s `448` entry already carries `depends_on: [447]` and
`status: ready`; Task 0 below re-verifies this mechanically rather than re-deciding it.

The orchestrator's coordination note required this plan to state explicitly how the implementer
behaves if the shared pattern file is absent at implementation time, and to pick one of two
options: (a) #448 creates the canonical file and #447 extends it, or (b) #448 is sequenced after
#447 merges. **This plan picked (b).** Rationale:

1. The coordination note itself already assigns ownership — `queue.json` issue #448's `notes`
   field reads *"shared sensitive-filename pattern set owned by #447, consumed by #448"*.
   Having #448 author the canonical artifact would invert an ownership call already made one
   level up, not resolve an open question.
2. #447 (Priority 64) outranks #448 (Priority 60) — `documentation/audits/mercure-parity-surface.md`
   § 5b — and `V-PARETO-02` sorts the ready set by Priority descending, so #447 is already
   expected to be picked up first in an unconstrained queue. Declaring `depends_on: [447]` turns
   an incidental ordering into a hard guarantee instead of leaving it to scheduling luck.
3. #447's pattern data must be shaped for its own Node-context PreToolUse hook to `require()`/
   import directly (`documentation/audits/mercure-parity-surface.md` § 5b, Pri 64 row). #448 has
   no visibility into that shape until #447's own plan is written. A placeholder authored here
   risks a second, wasted reconciliation edit inside #447 once it lands — the exact duplication
   this issue's AC #3 exists to prevent, just relocated one file over.

**Orchestrator action required before spawning the implementer**: set `depends_on: [447]` on
this issue's `queue.json` entry (currently `[]`) and hold `status` until #447 reaches `merged`
or `closed`. This plan's Task Breakdown Task 0 restates that as a Stop Condition.

**Conflict-filter note**: #447's `queue.json` entry still carries the campaign default
`touch_paths: ["src/**", "scripts/**", "fixtures/**"]` (its own plan hasn't narrowed it yet),
which glob-overlaps this plan's Touch-Paths below. That overlap is resolved by `depends_on`
(queue-dag.md Step 2), not by the Step 3 conflict-deferral heuristic — the two issues are never
eligible to run concurrently, so there is nothing for Step 3 to arbitrate.

**Confirmed directly with #447's planner** (agent-to-agent coordination, this session): the
sequencing decision above is independently corroborated by `.blackhole/plans/issue-447.md`
itself — its Codebase Conventions row "#448 coordination (shared pattern data)" states
"Sequencing: #448 should merge **after** this PR lands (the file and its schema must exist and
be stable before something cites it)", and its Touch-Paths section explicitly reserves
`src/agents/implementer.md` as "owned by #448." Both plans agree independently; no conflict to
resolve.

**Canonical path + shape (confirmed, not guessed)**: the shared file is
`templates/hooks/pretooluse/patterns/file-patterns.json` — SSOT, hand-authored,
repo-root-relative, always present in blackhole's own checkout (`issue-447.md` Touch-Paths: this
is raw JSON, deliberately kept outside the `src/` markdown build pipeline so `processFile`'s
generated-marker footer never corrupts it). Mirror copies land at
`{{AGENT_DIR}}/hooks/patterns/file-patterns.json` for `.claude`-marketplace and Gemini-family
build targets only (`compileGeminiTree`'s new `copyHooksDir`) — **not** for `.claude/` native,
Cursor, skills.sh, or Codex (`issue-447.md` Design Decision 1). Shape: `{"version":1,
"blockedSystemPaths":[...], "pathTraversal":[...], "sensitiveFiles":[{"id":str,
"pattern":<JS-regex-source-string>, "flags":str, "reason":str}, ...]}` — #448 reads only the
`sensitiveFiles` array; `blockedSystemPaths`/`pathTraversal` belong to #447's own Bash/Write-Edit
interception, not this staging check.

**Verified against the real file (this refresh)**: `git show
origin/main:templates/hooks/pretooluse/patterns/file-patterns.json` confirms the shape above
exactly — `version: 1`, top-level `blockedSystemPaths`/`pathTraversal`/`sensitiveFiles` arrays,
each `sensitiveFiles[]` entry `{id, pattern, flags, reason}`. 14 entries currently:
`env`, `env-suffixed`, `credentials-json`, `secrets-json`, `pem`, `private-key`, `certificate`,
`id-rsa`, `id-ed25519`, `ssh-dir`, `aws-credentials`, `netrc`, `npmrc`, `pypirc`. Note: `*.p12`
and `*.keystore` (both in issue #448's own AC #1 illustrative list) are **not** present in this
set — see the Task Breakdown's "Verify AC pattern coverage" task for how this gap is surfaced
without this plan defining a second list.

**Absent-file behavior at implementation time** (the specific question the coordination note
asked to be answered, not left implicit): because of the sequencing decision above, the shared
pattern file is expected to exist for every #448 implementation session. The implementer still
does not *hardcode a single assumed resolution path* — see the Sensitive-Filename Staging Gate
design below — because `{{AGENT_DIR}}/hooks/patterns/file-patterns.json` only resolves for two
of the six compile targets (per the confirmed answer above); it tries that path, then the
repo-root-relative SSOT path, in order. If neither resolves — a target that neither ships the
`hooks/` tree nor vendors blackhole's full source (e.g. an isolated marketplace install managing
an unrelated external repo) — that is a pre-existing, orthogonal limitation of the
`{{AGENT_DIR}}` cross-reference mechanism generally (flagged by #447's planner, not introduced or
closable by either issue). This plan's answer to "what does the implementer do then" is: it
fails closed exactly like the mis-wired-dependency case — never invents, restates, or falls back
to a second bespoke pattern list, returns `status: "blocked"` with a `new_findings[]` row instead
of shipping unprotected. Full mechanics below.

## Touch-Paths

- `src/agents/implementer.md`
- `src/references/blackhole-vcodes.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (compiled output of the two
  source files above — do not hand-enumerate or hand-edit the generated trees)
- `scripts/lib/build/facts.ts` — mandatory co-edit, not a build source (no dist-tree fan-out):
  bumping `VCODE_TABLE_ROW_COUNT` is required by the pre-existing `V-GROUND-01` ground-truth
  check the moment a row is added to `blackhole-vcodes.md` (see Codebase Conventions below)

Explicitly excluded (owned by #447 per the orchestrator's coordination note): any `hooks.json`
wiring, the plugin target trees' hook manifests, the destructive-command patterns JSON, or the
file-write patterns set itself. This plan only *consumes* that artifact from `implementer.md`.

## Codebase Conventions

| Touchpoint | Convention | Source |
|---|---|---|
| Shared sensitive-filename pattern set | SSOT: `templates/hooks/pretooluse/patterns/file-patterns.json` (repo-root-relative, hand-authored, owned by #447). Mirrors at `{{AGENT_DIR}}/hooks/patterns/file-patterns.json` for `.claude`-marketplace + Gemini-family targets only. `sensitiveFiles[]` entries: `{id, pattern: <JS-regex-source>, flags, reason}` — match via `new RegExp(pattern, flags)`, not glob. #448 MUST read this array, never define a second list (`V-INT-02`/`V-DRY-01`). | `.blackhole/plans/issue-447.md` Codebase Conventions row "#448 coordination"; confirmed directly by #447's planner this session |
| V-code table row count is machine-checked | `src/references/blackhole-vcodes.md`'s `\| V-...` row count is declared once in `scripts/lib/build/facts.ts`'s `VCODE_TABLE_ROW_COUNT` and independently re-scanned by `scripts/checks/ground-truth.check.ts` (`V-GROUND-01`, exercised by `scripts/verify.ground-truth.test.ts` / `bun run scripts/verify.ts`). Any new vcode row requires the matching constant bump in the **same PR**, or `verify` fails. **Baseline confirmed `64` on `origin/main` @ `8de7f7f`** (this refresh) — #447/#470 already landed `V-HOOK-01`/`V-HOOK-02`, bumping `62→64`. Still **do not hardcode `64`** in the implementation session — the "Register V-SEC-11" task below re-reads the live count at implement time, since further merges may land between plan-refresh and implement. | `scripts/lib/build/facts.ts:28` (`origin/main` @ `8de7f7f`), `scripts/checks/ground-truth.check.ts:44-62` |
| `scripts/lib/build/facts.ts` is a contested file right now — touch only `VCODE_TABLE_ROW_COUNT` | PR #486 (open, issue #478/#476 leg A) is independently bumping the **different**, unrelated `EXPECTED_CHECK_COUNT` constant in the same file (currently `38` on `origin/main`; #486's own PR body computes its bump against a base that predates #470, so #486 will need its own rebase — not this plan's concern). This plan's task edits `VCODE_TABLE_ROW_COUNT` only; read and preserve whatever `EXPECTED_CHECK_COUNT` value is present, never touch it. | `scripts/lib/build/facts.ts:28,114` (`origin/main` @ `8de7f7f`: `VCODE_TABLE_ROW_COUNT=64`, `EXPECTED_CHECK_COUNT=38`); PR #486 description |
| Unconditional cross-cutting implementer gates are their own `### <Name> Gate` subsection | New session-wide obligations (independent of execution mode/track) are written as a dedicated `###` subsection near the other unconditional gates (`Reuse Check Gate`, `Scout Check`, `Bugfix Gate`, and — as of PR #487/#467, pending merge — `## Carry Staged Artifacts`), not inlined into the numbered step list. | `src/agents/implementer.md` §§ Reuse Check Gate, Scout Check, Bugfix Gate; PR #487 diff (`## Carry Staged Artifacts`) |
| Findings surface via `new_findings[]`, never a direct ledger write | Workers never write `findings-ledger.json` directly (single-writer invariant); they return findings in their JSON response and the orchestrator appends them serially post-barrier. | `blackhole-state.md` § Single-writer invariant; `worker-schemas.md` implementer contract |

## Task Breakdown

- [ ] **Task 0 — Pre-flight Dependency Gate** (orchestrator-side, precedes worker spawn):
  re-confirm `queue.json` issue #448 carries `depends_on: [447]` and issue #447's `status` is
  `merged` or `closed` — **expected to pass immediately**, this refresh already confirmed
  `447.status == "merged"` (PR #470) and `448.depends_on == [447]` directly against
  `.blackhole/queue.json`; retained as a mechanical re-check, not a live unknown. — **AC**:
  `jq -e '.issues["448"].depends_on | index(447)' .blackhole/queue.json` and
  `jq -e '.issues["447"].status == "merged" or .issues["447"].status == "closed"' .blackhole/queue.json`
  both succeed before the implementer worker is spawned.
- [ ] **TDD Baseline Verification**: run `bun run scripts/verify.ts` and `bun test` to capture the
  green baseline before any edit, in particular the current `V-GROUND-01` result. — **AC**: both
  commands' pass/fail output quoted in the completion evidence, including the literal
  `V-GROUND-01` result line.
- [ ] **Register `V-SEC-11` — red→green ground-truth cycle (reuses the existing check, no new
  test file)**: first record the live baseline — `grep -cE "^\| V-"
  src/references/blackhole-vcodes.md` and the current `VCODE_TABLE_ROW_COUNT` value in
  `scripts/lib/build/facts.ts` (confirmed `64` on `origin/main` @ `8de7f7f` at this refresh —
  **still read both values fresh at implement time rather than trusting this number**; a merge
  landing between refresh and implement would make it stale again, exactly as `62` went stale
  when #447 merged). Add one row to `src/references/blackhole-vcodes.md`'s V-SEC family (after
  `V-SEC-10`): `| V-SEC-11 | Sensitive-filename staged before commit — a path matching the
  shared file-write pattern set (owned by #447) reached \`git add\` without a refusal + ledger
  log; independent of \`V-SEC-03\`'s content scan | BLOCK |`. Re-run `bun run scripts/verify.ts`
  and confirm `V-GROUND-01` now fails with `vcode table rows: declared <baseline>, found
  <baseline+1>` (red). Then bump `VCODE_TABLE_ROW_COUNT` from `<baseline>` to `<baseline+1>` —
  **only that constant**; leave `EXPECTED_CHECK_COUNT` exactly as found (see Codebase
  Conventions row on the `facts.ts` contested-file risk) — and re-run to confirm green. —
  **AC**: the exact "declared N, found N+1" failure string is quoted from the red run (whatever
  N actually is this session); `V-GROUND-01: ok: true` is quoted from the green run after the
  `facts.ts` edit; a diff of `facts.ts` shows exactly one changed line (`VCODE_TABLE_ROW_COUNT`).
- [ ] **Verify AC pattern coverage against the real `file-patterns.json`**: compare issue #448's
  AC #1 illustrative pattern list (`.env*`, `credentials*`, `*.key`, `*.pem`, `id_rsa*`,
  `.aws/credentials`, `*.p12`, `*.keystore`) against the live `sensitiveFiles[]` array read at
  implement time. This refresh already found `*.p12` and `*.keystore` absent from the shipped
  set (verified via `git show origin/main:templates/hooks/pretooluse/patterns/file-patterns.json`
  — 14 entries, no p12/keystore id). Per `V-INT-02` do **not** add a second pattern list to close
  this gap. Instead log one `new_findings[]` row: `kind: "bug"`, targeting
  `templates/hooks/pretooluse/patterns/file-patterns.json` (owned by #447), `summary`: "AC #1 of
  #448 lists `*.p12`/`*.keystore` as sensitive-filename examples; `sensitiveFiles[]` has no
  matching entry for either — coverage gap in the shared pattern set", `gain`/`effort` per the
  orchestrator's usual filing gate. If the live array has since gained p12/keystore coverage by
  implement time, this task is a no-op (confirm and note "no gap found" instead of filing). —
  **AC**: completion evidence quotes either the filed `new_findings[]` row's `summary` field
  verbatim, or the live `sensitiveFiles[]` id list showing p12/keystore coverage now present.
- [ ] **Implement the Sensitive-Filename Staging Gate**: add a new `### Sensitive-Filename
  Staging Gate (unconditional, V-SEC-11)` subsection to `src/agents/implementer.md`. **Anchor**:
  if `## Carry Staged Artifacts` (PR #487/#467) is present in the file at implement time, insert
  immediately after that section and before `### Verification Evidence Gate`. If `## Carry
  Staged Artifacts` is **not** yet present (PR #487 hasn't merged), insert immediately after
  `### Execution Mode` and before `### Verification Evidence Gate` instead — the pre-#467
  anchor. Either way, per the design below. Add one bullet inside step 6 ("Verify & Open PR"),
  immediately before the existing "Commit, push, and open a PR..." bullet (i.e. last among the
  gate bullets — it must see every path about to be staged, including any files a preceding
  `Carry Staged Artifacts` step copied in), pointing to the new gate. — **AC**:
  `grep -c "Sensitive-Filename Staging Gate" src/agents/implementer.md` returns `1`;
  `grep -Ec '\.env\*|credentials\*|\*\.key|\*\.pem|id_rsa\*|\.aws/credentials|\*\.p12|\*\.keystore'
  src/agents/implementer.md` returns `0` (issue #448's own AC-listed glob patterns never
  restated); and `grep -Ec '\\.env\$|\\.pem\$|\\.key\$|id_rsa\[' src/agents/implementer.md` also
  returns `0` (a sample of #447's actual regex-source patterns, confirmed against the live file
  this refresh, likewise never restated) — satisfies issue #448 AC #3 (`V-INT-02`/`V-DRY-01`)
  against both the issue's own illustrative list and #447's real one.
- [ ] **Rebuild dist trees**: run `bun run build` so the two source edits propagate to every
  generated target declared in `scripts/lib/build/targets.ts`. — **AC**: `git status --porcelain`
  after the build shows changes only under the source files above and their declared generated
  trees — no file outside this plan's Touch-Paths is modified (`V-SCOPE-02`).
- [ ] **Verify Integrity**: run `bun run scripts/verify.ts` and `bun test` one final time
  end-to-end. — **AC**: both commands exit 0; full output (or the relevant pass/fail summary)
  quoted in the completion evidence.

### Sensitive-Filename Staging Gate — design (content for the new implementer.md subsection)

**Anchor (re-verify at implement time — PR #487/#467 is open, not yet merged)**: place
immediately after `## Carry Staged Artifacts` and before `### Verification Evidence Gate` if
that section exists in the file; otherwise place immediately after `### Execution Mode` and
before `### Verification Evidence Gate` (the pre-#467 anchor). See Task Breakdown's "Implement
the Sensitive-Filename Staging Gate" task for the same instruction.

- **Applies unconditionally** — every execution mode and plan track, no branch skips it. Runs
  immediately before every `git add` inside step 6, independent of and prior to `V-SEC-03`'s
  review-time content scan (`blackhole-vcodes.md`). A stray `.env`, `credentials.json`, or
  `*.pem` created inside an approved Touch-Path is a filename problem, not a content problem —
  this gate catches it before the file ever reaches a diff, at which point the only remedy left
  is key rotation, not a fix commit.
- **Pattern source (single canonical location, `V-INT-02`/`V-DRY-01`)**: before the first `git
  add` of the session, locate `file-patterns.json` by trying two candidate paths in order —
  neither is restated as a copy, both resolve to the one canonical file #447 ships:
  1. `{{AGENT_DIR}}/hooks/patterns/file-patterns.json` (resolves on `.claude`-marketplace and
     Gemini-family installs, which receive the compiled `hooks/` tree).
  2. `templates/hooks/pretooluse/patterns/file-patterns.json`, repo-root-relative (resolves on
     any install that vendors blackhole's full source tree — including this repo's own
     dogfooding install — since it is the hand-authored SSOT, always present there).
  Read the file's `sensitiveFiles[]` array only (`blockedSystemPaths`/`pathTraversal` belong to
  #447's own Bash/Write-Edit interception, not this check). Do not restate, paste, or re-derive
  any pattern from that array anywhere in this file.
- **Match rule**: for every path about to be staged, test it against every entry in
  `sensitiveFiles[]` by constructing `new RegExp(entry.pattern, entry.flags)` and testing the
  candidate path — **regex match against `pattern`+`flags`, not a glob match** (the shared file
  is JS-regex-source data, not glob strings). Any match: exclude that path from `git add` — never
  `git add -A`/`git add .` blindly over an unfiltered file list.
- **Report, never silent** — every exclusion is reported both ways:
  - **To the orchestrator**: one `new_findings[]` row — `vcode: "V-SEC-11"`, `severity:
    "BLOCK"`, `file`: the excluded path, `summary`: pattern matched + one-line context (e.g.
    "matched `.env*` — excluded from staging, not committed").
  - **In the PR description**: one line per exclusion, `Sensitive-Filename Exclusion: <path>
    (matched <pattern>) — not staged` — same PR-body-artifact convention as the Reuse Check
    entry, produced even though nothing reached the diff (the negative result — "this file
    never appeared" — is exactly the audit trail needed to confirm the gate ran).
  A match excluded but not reported in *both* places is the failure this gate exists to
  prevent — the exclusion is worthless if nobody downstream learns a secret-shaped file almost
  shipped.
- **Absent-pattern-file fallback (defensive, no bypass)**: #447 already merged (see this plan's
  Dependency decision), so the shared file is expected to be found by one of the two candidate
  paths above every session. If **neither** resolves — whether from a
  mis-wired `depends_on`, or from the pre-existing `{{AGENT_DIR}}` cross-target limitation this
  plan's Dependency decision section already names (an isolated install with neither the
  `hooks/` tree nor a vendored source checkout) — do **not** invent, restate, or fall back to a
  second bespoke pattern list. Stop before the first `git add`, return `status: "blocked"`, and
  log one `new_findings[]` row (`vcode: "V-SEC-11"`, `severity: "BLOCK"`, `summary`: "shared
  sensitive-filename pattern file not found at either candidate path — implementation halted
  before staging") so the orchestrator can distinguish a dependency-wiring bug from the known
  cross-target limitation instead of the worker silently shipping unprotected.

## Sprint Contract

Every task above carries its own `— **AC**:` condition; those are the definition of done. No
task in this plan falls back to the blanket "all tests and linters pass" phrasing — each has a
narrower, machine-verifiable check. The Verify Integrity task's full-suite green run is the
closing confirmation that no narrower AC regressed anything outside its own scope.

## References

- Issue evidence: `documentation/audits/mercure-parity-surface.md` § 5b, Priority 60 row.
- Sibling plan (dependency, shared-artifact owner, now merged): `.blackhole/plans/issue-447.md`
  — its Codebase Conventions row "#448 coordination (shared pattern data)", Touch-Paths
  "explicitly out of scope" note reserving `src/agents/implementer.md`, and Design Decision 1
  (`{{AGENT_DIR}}` target coverage) are the direct sources for this plan's path/shape/sequencing
  claims above.
- Merged artifact (this refresh's direct verification, not inferred): `git show
  origin/main:templates/hooks/pretooluse/patterns/file-patterns.json` — real shape and 14-entry
  `sensitiveFiles[]` contents cited above.
- Concurrent file collision (this refresh's finding): PR #487 (issue #467, open @ `601591c`)
  diff to `src/agents/implementer.md` — `git -C /tmp/blackhole-campaign/wt-467 diff
  3b229b6..601591c -- src/agents/implementer.md` — adds `## Carry Staged Artifacts` in the same
  `### Execution Mode` → `### Verification Evidence Gate` gap this plan targets; resolved via
  the conditional anchor above.
- Contested constants file (this refresh's finding): `scripts/lib/build/facts.ts` — PR #486
  (issue #478/#476 leg A, open) independently bumps `EXPECTED_CHECK_COUNT`; this plan touches
  only `VCODE_TABLE_ROW_COUNT` in the same file.
- Ground-truth conformance precedent: `scripts/checks/ground-truth.check.ts`,
  `scripts/verify.ground-truth.test.ts`, `scripts/lib/build/facts.ts:28`.
- Single-writer invariant (why this gate reports via `new_findings[]` rather than writing the
  ledger directly): `src/references/blackhole-state.md` § Single-writer invariant.
- Rulings ledger: `documentation/reference/product-principles.md` (`origin/main` @ `41ae5bb`,
  `rulings_revision: 4`) — R-001 (documentation-integration floor), R-002 (merge_mode no
  default), and R-003 (decision gates carry an executive summary) are the only `active`
  rulings; none constrains an implementer-prompt gate + vcodes row change (no `AskQuestion` gate,
  no `merge_mode` touch, no `documentation/` file). No conflict.
- Review BLOCK this refresh resolves: PR #500 security-mode review, `V-THREAT-01` (F-00078,
  confidence 95) — see `## Threat Escalation Check (V-THREAT-01)` above for the full resolution.
