---
type: analysis
summary: "Improvement hunt report: bug, wave 6"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: bug
wave: 6
territory:
  bands_scanned: ["scripts", "scripts/lib"]
  exhausted: false
---

## Findings

Read at commit `07649002d`. Each finding was reproduced by calling the named function.

### F1: CONFIRMED: one pull request that closes several issues is planned once per issue

- **file:line**: `scripts/lib/pareto-order.ts:345`, also `:607`
- **severity**: MEDIUM, gain 8, effort 4. Issue #3078
- **wrong output**: pull request #50 closes #1 and #2 and needs changes: `planWave` gives two `fix-round` units, and
  `checkBatch` refuses a batch with one of them next to new work.

### F2: CONFIRMED: Merge next lists that pull request twice

- **file:line**: `scripts/lib/merge-next.ts:170`
- **severity**: MEDIUM, gain 8, effort 4. Issue #3078
- **wrong output**: two lines for #50; when #2 depends on #1, the second says that #50 waits on itself.

### F3: CONFIRMED: a ledger merge loses a hunt wave

- **file:line**: `scripts/lib/state-branch.ts:403`
- **severity**: MEDIUM, gain 5, effort 3. Issue #3079
- **wrong output**: local counted a loop, remote recorded coverage wave 3: the merge keeps wave 2.

### F4: CONFIRMED: a touch path with a bracketed folder does not match itself

- **file:line**: `scripts/lib/stack-parent.ts:41`, also `:130`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3080
- **wrong output**: `pickStackParent` gives `null` for `app/users/[id]/page.tsx` against a pull request that changes that file.

### F5: CONFIRMED: an issue still open after its pull request merged waits without end

- **file:line**: `scripts/lib/forge-sync.ts:597`
- **severity**: MEDIUM, gain 5, effort 3. Issue #3081
- **wrong output**: seven days after the merge the entry is still `in-flight`, held `pr-state-unknown`, and named nowhere.

### F6: CONFIRMED: an issue with two merged pull requests is recorded with the oldest one

- **file:line**: `scripts/lib/forge-sync.ts:201`
- **severity**: MEDIUM, gain 5, effort 3. Issue #3081
- **wrong output**: closed by #100, reopened, closed by #200: the queue records #100.

### F7: CONFIRMED: the foreign pull request hold applies to an entry that has its own

- **file:line**: `scripts/lib/forge-sync.ts:637`
- **severity**: MEDIUM, gain 5, effort 2. Issue #3082
- **wrong output**: an entry with its own open pull request is held like one without.

## Scope of this pass

Nineteen scripts of `scripts` and `scripts/lib` that earlier waves had not read closely, mostly the planning, merge and sync code. This is
the last `bug` wave under `max_waves` (6).
