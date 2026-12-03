---
type: plan
summary: "Plan: JSON input (--json-in) for campaign-record park and resolve, schema-validated before any write"
status: archived
outcome: implemented
review_trigger: "on issue-close #1761"
created: 2026-12-03
last_updated: 2026-12-03
---

# Plan - Issue #1761

## Objective
Add `--json-in <file|->` to `campaign-record.ts park` and `resolve`: the input is a JSON object with the same fields as the flag form, schema-validated before any write, and the command prints the created or resolved row as JSON. Flag forms keep working unchanged. `decision-parking.md` shows the JSON form.

## Touch-Paths
- `scripts/lib/campaign-status/record-json.ts` (new: `readJsonIn`, `parseParkJson`, `parseResolveJson`)
- `scripts/lib/campaign-status/record-json.test.ts` (new)
- `scripts/campaign-record.ts` (USAGE, `Flags.jsonIn`, `--json-in` in `parseFlags`, `park` and `resolve` branches)
- `scripts/lib/campaign-status/pending-decisions.test.ts` (end-to-end `runRecord` cases)
- `src/references/decision-parking.md` (JSON form example, two spots: park and resolve)
- `fixtures/decision-parking/park-input.example.json` (new example input, referenced by the test)
- plus all generated dist trees per `scripts/lib/build/targets.ts` (`bun run build`, since `src/` and a copied script change)
- `documentation/plans/plan-feat-campaign-record-json-input-for-park-and-resolve-schema-validated.md`, `documentation/INDEX.md` (carry step)

No owner-gated paths: the repo has no `contributor-contract.json`.

## Codebase Conventions
- `runRecord(argv, now, ...)` returns the stdout string and throws on refusal; `import.meta.main` prints or exits 1 (`campaign-record.ts:339-346`). Tests call `runRecord` directly with a temp campaign dir (`pending-decisions.test.ts:5,23-31`).
- Park validity is owned by `pendingDecisionError` (2 to 4 options, unique non-empty labels, `recommended` an in-range index, blocks positive ints; `pending-decisions.ts:70-93`). The JSON path reuses it through `addPendingDecision`; the schema layer only maps JSON fields to the same `Omit<PendingDecision,"id">` input and adds the label-based `recommended` check (`V-INT-02`, `V-DRY-01`: no second copy of the option rules; shared helpers `requireText`, `parseRefs`, `isIsoDate` stay the single text/refs/date validators, exported from or reused by the new module only if extraction is smaller than duplication).
- Unknown id on resolve is already refused before any write by `resolvePendingDecision` (`pending-decisions.ts:148-154`), and `readPendingDecisions` runs before any `writePendingDecisions`; `--json-in` keeps that order.
- Writes go through `writePendingDecisions` / `writeDecisionsFile` (state write guard); unchanged.
- Flag parser is the local `parseFlags` in `campaign-record.ts` (valued flags table); `--json-in` is added there, not via `argv-flags.ts` (V-ARGV-01 allowlist does not include this file).
- Read-input helper: file path or `-` for stdin (`fs.readFileSync(0, "utf8")`), parsed with `JSON.parse`; empty or unparseable input throws a message naming the source.
- Build outputs: `scripts/campaign-record.ts` is copied into `plugins/blackhole*/scripts/`; run `bun run build` after editing it and `src/references/decision-parking.md`.
- Comments: one canonical rationale per concept, no issue numbers in source comments (`V-DOC-05/06`).

## Task Steps
Schema (decided here, a strict subset of the flag semantics):
- park JSON: `{"question": string, "options": [{"label": string, "consequence"?: string}, ...], "recommended": string (an option label), "evidence"?: string, "refs"?: number[], "gate"?: string}`. Unknown keys rejected (typo guard). `refs` maps to `blocks` as in the flag form.
- resolve JSON: `{"id": "PD-<n>", "answer": string, "date"?: "YYYY-MM-DD"}`. Unknown keys rejected.
- `--json-in` cannot be combined with any other park/resolve field flag (`--question`, `--options`, `--recommended`, `--evidence`, `--refs`, `--gate`, `--id`, `--answer`, `--date`); `--campaign-dir` is allowed. Combining is refused before reading state.
- Output: park prints `JSON.stringify(decision, null, 2)` (the created or merged `PendingDecision` row); resolve prints the written `OwnerDecision` record as JSON (the same row appended to `owner-decisions.json`, including `concept_approval` when derived). Flag forms keep their current one-line text output.

1. [ ] **T1 Schema module, test first.** Create `record-json.test.ts` then `record-json.ts`. AC: the test file has cases (each asserting a thrown message, run by CI) for park: missing `options`, one option, five options, empty label, duplicate labels, `recommended` not among labels, missing `question`, non-array `refs`, unknown key, non-object root, empty/invalid JSON; for resolve: missing `id`, id not `PD-<n>`, missing `answer`, bad `date`, unknown key; and happy-path parse of both shapes. `bun run verify` is not run locally; CI job is the proof.
2. [ ] **T2 Wire park and resolve.** In `campaign-record.ts` add `--json-in` to `Flags`/`parseFlags`/`USAGE`/header comment; in `park` and `resolve`, when `flags.jsonIn` is set read and validate the JSON (refuse mixing with field flags) and feed the same `addPendingDecision` / `resolvePendingDecision` path. AC: `pending-decisions.test.ts` has `runRecord(["park","--json-in",file,"--campaign-dir",dir], now)` creating `PD-1` and returning JSON that `JSON.parse`s to an object with `id: "PD-1"` and `recommended` equal to the label index; a `--json-in` run and an equivalent flag-form run on separate dirs produce deep-equal `pending-decisions.json`; resolve via `--json-in` returns the record and empties `pending-decisions.json`; re-park of identical JSON does not duplicate (existing dedup).
3. [ ] **T3 Reject before write.** AC: tests assert for invalid park JSON (missing options, recommended not among options), resolve with unknown id, and a mixed `--json-in` plus `--question` call that `runRecord` throws AND `pending-decisions.json` and `owner-decisions.json` are byte-identical to before (or still absent).
4. [ ] **T4 Flag forms unchanged.** AC: the pre-existing flag-form park/resolve tests in `pending-decisions.test.ts` and `decide-round.test.ts` are untouched and still pass in CI; a new test asserts the flag-form park output string is unchanged (`Parked PD-1: ... waiting)`).
5. [ ] **T5 stdin form.** AC: `readJsonIn("-")` is covered by injecting the reader (the helper takes an optional `read: (src) => string` defaulting to fs/stdin) so the test needs no real stdin; one test uses it for park and resolve.
6. [ ] **T6 Docs.** `decision-parking.md` park block gains a JSON form (heredoc piped into `--json-in -`, plus the file form) naming the schema and that field flags cannot be combined; the resolve bullet gains the `--json-in` form. AC: `grep -c "json-in" src/references/decision-parking.md` is at least 2 and the example JSON equals `fixtures/decision-parking/park-input.example.json` content (test in `record-json.test.ts` parses the fixture through `parseParkJson`). Then `bun run build` and commit regenerated trees.
7. [ ] **T7 CI.** Push, read `gh pr checks` on the head; fix only the failing job from its log.

## Documentation Impact
- `src/references/decision-parking.md` (JSON form) and its generated copies via build. `blackhole-state.md` row for `pending-decisions.json` needs no change (writer unchanged). None other.

## Task Type
feature, Quick Track, no security-review (the input is a local file or stdin the operator controls; no endpoint, auth or user-data surface; STRIDE screen: all no).

## Execution Notes
- Gain 4, Effort 3, Priority 32 (>= 30, passes `V-PARETO-03`).
- Smallest design: no new dependency, no JSON-schema library; a hand-written validator in one module (V-KISS-01). Rejected: a shared `.schema.json` file plus validator library (extra dependency for two tiny shapes).
- Out of scope: other subcommands (`scope`, `decision`) gain no JSON input.
