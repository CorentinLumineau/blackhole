---
type: plan
summary: "Give the resumed-session test in peer-campaigns a per-run session id so two test runs on one machine no longer see each other's child process"
status: archived
outcome: implemented
review_trigger: "on issue-close #4139"
created: 2026-12-31
last_updated: 2026-12-31
issue: "#4139"
track: quick
---

# Plan - Issue #4139

## Objective
The test `CLI detect sees a dead-pid record as a live peer while a process with --resume <session> is running, then drops it once that process exits` passes while another run on the same machine has its own child process alive.

Root cause: `RESUMED` is a fixed string (`scripts/peer-campaigns.test.ts:1221`), the test puts it on a real child's command line (`:1364`), and the CLI reads every process on the machine (`ps -ww -eo pid=,stat=,args=`, `scripts/peer-campaigns.ts:90-94`). Another run's child therefore makes the last `detect` answer `peers` instead of `solo`.

## Touch-Paths
- `scripts/peer-campaigns.test.ts`

Not touched: `scripts/peer-campaigns.ts` and `scripts/lib/peer-campaigns.ts` (machine-wide detection is the behaviour under test).

## Documentation Impact
None — test-only change; no behaviour, public surface or documented procedure changes.

## Task Breakdown
1. Red first, at the base commit: start one decoy process, run only the failing test by name, then stop the decoy by the PID you started.
   `bun -e 'setTimeout(() => {}, 60000)' -- --resume resumed-1111-4000-8000-000000000001 &` then `with-test-lock bun test scripts/peer-campaigns.test.ts -t "CLI detect sees a dead-pid record"`.
   **AC**: the test fails with `Expected: "solo"`, `Received: "peers"`. Keep the decoy short-lived: it also fails any other run of the old test on this machine.
2. In `scripts/peer-campaigns.test.ts`, add `import { randomUUID } from 'crypto';` to the imports and change the `RESUMED` line to ``const RESUMED = `resumed-${randomUUID()}`;``. Change nothing else.
   **AC**: `git merge-tree --write-tree HEAD origin/antigravity/issue-4079` (read only, after the commit; skip when the ref is absent) reports no conflict.
   **AC**: `grep -rn "resumed-1111-4000-8000-000000000001" scripts/` returns no match (no exemptions). The id is 44 characters of `[A-Za-z0-9_-]`, inside `SESSION_ID` (`scripts/lib/peer-campaigns.ts:110`) and `RESUME_FLAG_ID` (`:206`).
3. Green: repeat the command pair of task 1 with the same decoy, then stop the decoy.
   **AC**: the same test passes while the decoy is alive.
4. Confirm no other test on the branch puts a fixed session id on a real process: `grep -rnE -- "--resume|--session-id|'-r'" scripts/ | grep "\.test\.ts:"`.
   **AC**: the only real process carrying `--resume` or `--session-id` with a session id is the child in the test above. Exempt: `worker-slots.test.ts`, whose `--session a` the process scan does not match and which reads only its own temp directory; ids passed through the environment (`OBSERVER`, via the `cli` helper) or in-process deps, parser input strings in `scripts/lib/peer-campaigns.test.ts`, and `--resume` used as a flag of `initiative-design.ts` without a session id.

## Follow-up (not work now)
Open PR #4082 (branch `antigravity/issue-4079`, not ours, do not touch it) adds two more tests to the same file that put a fixed `WAITING` id on a real process. They are not on `main`. Once #4082 is merged, bring `main` into this issue's branch and give `WAITING` a per-run id the same way, as a follow-up commit. If this issue's PR merges first, the same change needs its own issue, because the third acceptance criterion would no longer hold.

Keeping the edit to the import block and the `RESUMED` line keeps the merge with #4082 clean.
