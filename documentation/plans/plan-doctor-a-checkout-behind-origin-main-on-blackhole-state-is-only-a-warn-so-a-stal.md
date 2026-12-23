---
type: plan
summary: "doctor: a checkout behind origin/main on .blackhole state is only a WARN, so a stale slot still launches"
status: archived
outcome: implemented
review_trigger: "on issue-close #2845"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2845"
track: quick
supersedes_adr: null
---

# Plan - Issue #2845

## Objective
`doctor` fails on a checkout whose tracked `.blackhole` state is behind the target branch, so a stale clone does not launch.

## Root cause
`checkStateKind` in `scripts/doctor.ts` marks every result `WARN`. Only a failing `BLOCK` changes the exit code, which is what stops the launch gate. `checkStateWrite` already says why it refused, and the check drops that reason.

## Design decisions
- **`BLOCK` only for `reason === 'behind'`.** A failed fetch stays `WARN`: offline is not stale. A passing row stays `WARN`. A local state kind is never refused, so never blocked.
- A behind checkout is blocked whether or not it has local edits: it cannot write state either way.
- The refusal message already names the `git pull --rebase` to run; keep it as the row's detail.

## Touch-Paths
- `scripts/doctor.ts`
- `scripts/doctor.test.ts`
- `src/references/blackhole-state.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
`src/references/blackhole-state.md`, section "State kind per repo": `doctor` blocks a behind checkout and warns when the fetch fails.

## Issue acceptance criteria, red tests and mutations
In `scripts/doctor.test.ts`, under `describe('checkStateKind')`.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Behind blocks | the existing behind case, renamed: severity `BLOCK`, exit code from the checks is not 0, the detail still names repository and branch | keep `WARN` |
| 2 | A failed fetch warns | point the clone's `origin` at a missing directory: severity `WARN`, `ok: false`, exit code 0 | `BLOCK` for every refusal |
| 3 | A level or local checkout is unchanged | the existing two tests | `BLOCK` regardless of `ok` |
| 4 | The reference says so | read in review; no test | - |

## Task Breakdown
- [ ] **Failing test**: rows 1 and 2. — **AC**: row 1 fails today; row 2 passes today and fails under its mutation.
- [ ] **Severity**: take it from the refusal's reason and update the function's comment. — **AC**: the four `checkStateKind` cases pass.
- [ ] **Reference**: the sentence in `blackhole-state.md`, then `bun run build`. — **AC**: `bun run verify` passes.
- [ ] **Mutations**: apply each once and revert. — **AC**: each fails its named test.

## Execution Strategy & Stop Conditions
- If another caller treats the `state-kind` row's severity as fixed, stop and report it.
- If the eval lock goes stale from the reference edit, run `bun run eval:lock write` and say so.
