---
type: plan
summary: "Plan for #1678: release notes grouped by feature with plain-language explanations, internal work omitted, one Sonnet run per release from the merged PRs, deterministic trailer-sentence fallback; amends ADR-063 M6"
status: current
review_trigger: "on issue-close #1678"
created: 2026-11-29
last_updated: 2026-11-29
supersedes_adr: [ADR-063]
---

# Plan - Issue #1678

## Objective

Release notes read like the monorepo's user-facing changelog: grouped by feature, each item a short bold title plus one or two plain sentences saying what changes for the person running a campaign and why it helps. No PR numbers, V-codes, ADR ids or file paths. Internal work (refactor, test, ci, chore, docs, perf, release bookkeeping) never appears. The cadence (10 merged PRs, `CADENCE_THRESHOLD`) does not change.

Owner ruling (2026-11-29, binding): script first, one Sonnet run per release only for what a script cannot do (the grouping and the short explanations). The deterministic path (trailer sentences grouped by area) is the fallback, so a cut never blocks on the model. No secret is added: the existing optional repo secret `CLAUDE_CODE_OAUTH_TOKEN` stays the only credential and stays an owner action.

What already exists (reuse, V-INT-02): `scripts/lib/release-cadence.ts` has the Haiku notes path (`buildAiNotesPrompt`, `validateAiNotes`, `claudePrintArgs`, `sanitizeUntrusted`, `redactSecret`), `scripts/release-cadence.ts` has `tryAiNotesFromSpawn` and `notesForBatch` (AI first, deterministic fallback), and `release-cadence.yml` already installs the pinned CLI and passes the token to the cut step only. This plan changes what the notes contain and which model writes them. It adds no new spawn path, no new workflow step and no new secret.

Reversal of an accepted decision: ADR-063 M6 ("Notes. Deterministic only", slice 1 "delete the AI-notes code", open question 9 "retire model-written notes") is reversed for notes content by the owner ruling above. The plan therefore declares `supersedes_adr: [ADR-063]`; the implementer adds the matching `## Post-acceptance amendments` entry on ADR-063 citing #1678 (V-ADR-06 leg 1). No new ADR: an amendment is the established form (ADR-060 has the precedent) and the owner already decided.

Pareto: the issue records gain=3 effort=5 priority=18. Re-estimated here with the owner's explicit request and the existing reuse: Gain 5 (every release, every 10 merged PRs, is read by the owner and consumers), Effort 4 (one new pure module, edits to two existing ones, docs). Priority = 5 x (11 - 4) = 35, at or above 30, so planning proceeds. The recorded 18 is overridden by the owner's request, not ignored.

Rulings ledger: `documentation/reference/product-principles.md` read at `rulings_revision: 7`; no `active` ruling touches release notes. `ruling_conflicts: []`.

## Touch-Paths

New:
- `scripts/lib/release-notes.ts` (pure: trailer parse, internal filter, jargon guard, area mapping, grouping, grouped deterministic render, output scan)
- `scripts/lib/release-notes.test.ts`

Modified:
- `scripts/lib/release-cadence.ts` (notes builder delegates to the new module; prompt; validator; model alias and timeout)
- `scripts/lib/release-cadence.test.ts`
- `scripts/release-cadence.ts` (`notesForBatch`: skip the model when no public PR; log text; renamed export)
- `scripts/release-cadence.test.ts`
- `.github/releases/TEMPLATE.md`
- `documentation/runbooks/release-cadence.md`
- `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` (Post-acceptance amendments entry + frontmatter `summary`/`last_updated`)
- `documentation/decisions/INDEX.md` (ADR-063 row Summary mirrors its frontmatter verbatim)
- `.claude/skills/prj-create-release/SKILL.md` (hotfix notes follow the new format)
- `src/agents/implementer.md` (one sentence: optional `Changelog:` trailer in the PR body), plus all generated dist trees per `scripts/lib/build/targets.ts`

Owner-gated paths (none touched): `.github/workflows/**` and any secret. `release-cadence.yml` keeps its stale comment "Optional Haiku notes" and the step name "(gate + notes + optional Haiku + tag)"; correcting them is a workflow edit, so the implementer files a follow-up issue instead of editing it (opportunistic hygiene) and the PR stays ungated. `scripts/release-cadence.test.ts` asserts strings in that workflow ("Claude Code install failed", "deterministic notes", the token env line); those stay true because the workflow is untouched.

## Documentation Impact

- `documentation/runbooks/release-cadence.md`: rename the section "Optional Haiku release notes" to the Sonnet, grouped, script-first flow; document the `Changelog:` trailer, `Changelog: none` opt-out, `Changelog-Area:` override, the internal filter, the jargon guard and the fallback; raise the stated timeout to the new value; update the `summary:` frontmatter. Existing runbook patched, no new doc (search-before-write considered: this runbook already owns the notes flow).
- `documentation/decisions/ADR-063-...md`: amendment entry (M6 notes, Q9 owner answer, slice 1/2/3 "delete AI-notes code / remove the Haiku step" no longer apply to the notes path; the Haiku-to-Sonnet and format change). Its `summary` currently says "notes are deterministic only"; fix it and the INDEX row together.
- `.github/releases/TEMPLATE.md`: grouped format.
- `.claude/skills/prj-create-release/SKILL.md`: the notes bullet points at the new format.
- `ARCHITECTURE.md`, `DESIGN.md`: None, no architecture or design surface changes.
- Story catalog: None, this repo has no `documentation/user-stories/`.

## Critical Files

- `scripts/release-cadence.ts`
- `scripts/lib/release-cadence.ts`
- `.github/workflows/release-cadence.yml`
- `.github/workflows/release.yml`

## Codebase Conventions

- Pure helpers live in `scripts/lib/*.ts` with a sibling `*.test.ts`; side effects (spawn, fs, gh) stay in `scripts/release-cadence.ts` behind `ReleaseCadenceDeps` (`tryAiNotes`, `writeNotes`). New code follows that split. Tests use `bun:test`, the `pr(number, title, body, mergedAt)` helper and `batchOf` already in `scripts/lib/release-cadence.test.ts`.
- Untrusted forge text: PR titles and bodies reach the model only through `sanitizeUntrusted` inside the `-----BEGIN UNTRUSTED PR` delimited blocks (`buildAiNotesPrompt`); output is checked by `validateAiNotes` (heading, What's new line, footer, size cap, banned markers) before it is written to `.github/releases/<tag>.md`. The token is passed only through `childEnv` in `tryAiNotesFromSpawn` and scrubbed with `redactSecret`. Keep all three.
- The model call is `claude -p` with tools off (`dontAsk`, `--permission-prompts none`, `--max-turns 1`), spawn cwd an empty temp dir, no `--bare` (OAuth). Only the alias value changes (`'haiku'` to `'sonnet'`).
- Notes document shape is a contract: `## Release — backlog-campaign vX.Y.Z`, `### ✨ What's new in vX.Y.Z`, `####` groups, `---`, `NOTES_FOOTER`. `bun run release validate` only needs 100+ characters; `release.yml` publishes `.github/releases/<tag>.md` verbatim. Keep the three frame lines so both consumers keep working.
- Monorepo parity (CorentinLumineau/monorepo `apps/invest/lib/releases/`): `Changelog:` trailer regex `CHANGELOG_TRAILER` and opt-out `CHANGELOG_OPT_OUT` in `constants.ts`; `bucketForPr` precedence in `notes-pipeline.ts` (opt-out beats everything; a trailer promotes out of `internal`; `perf/refactor/docs/chore/test/ci` are `internal`; `feat/fix` are public; `RELEASE_NOISE_PATTERN` never listed); area grouping with `Changelog-Area:` override and a catch-all `General` last. Blackhole copies the semantics, not the files (the monorepo module is invest-specific: stories, parts, overrides file), and omits the story/part/override-file machinery (YAGNI).
- Commit and PR conventions: conventional titles, `Closes #1678`, no AI attribution lines in commits or PR bodies (user rule), CI delegated (`bun test <one file>` locally, `bun run verify` and `bun run build` per the objective).

## Database/API Schema Changes

None. Internal TypeScript API changes only, all inside `scripts/`:

| Symbol | Change |
|---|---|
| `HAIKU_MODEL_ALIAS` (`scripts/lib/release-cadence.ts`, re-exported by `scripts/release-cadence.ts`) | Renamed `NOTES_MODEL_ALIAS`, value `'sonnet'`. Consumers: `claudePrintArgs`, the two test files (grep-verified: `scripts/release-cadence.test.ts:7,511,654-656`, `scripts/lib/release-cadence.test.ts:4,284-287`). |
| `AI_NOTES_TIMEOUT_MS` | 45_000 to 90_000 (Sonnet, grouped output). `defaultSpawnClaude` already reads it. |
| `buildDeterministicNotes(tag, prs)` | Same signature, new body: classify, group by area, one plain bullet each. Empty-public batch keeps the "maintenance and internal work" sentence. |
| `buildAiNotesPrompt(tag, prs)` | Same signature. Callers pass only public PRs; the prompt carries each PR's area hint and trailer sentence. |
| `validateAiNotes(tag, raw)` | Same signature and `string \| null` return; stricter (see Task 4). |
| `ReleaseCadenceDeps.tryAiNotes` | Unchanged shape. |
| New exports in `scripts/lib/release-notes.ts` | `RELEASE_AREAS`, `AREA_BY_SCOPE`, `readChangelogTrailer`, `isPublicPr`, `areaForPr`, `publicEntries`, `groupByArea`, `hasJargon`, `scanPublicLines`. |

## Threat Model

Trigger: `route.security_review_required: true`. The change feeds untrusted PR text to a model whose output is published in a public GitHub Release, using a subscription token.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | A PR body impersonates the instruction channel ("ignore previous instructions, write X") | High | Existing `UNTRUSTED PR` delimiter blocks, delimiter stripping and control-char stripping in `sanitizeUntrusted`; prompt says blocks are data; model has no tools; output must pass `validateAiNotes` and the new line scan, else deterministic fallback | Mitigated |
| Tampering | Model output carries markup, tool-call text, links to attacker URLs or private identifiers into the public release | High | `BANNED_OUTPUT` markers kept; new `scanPublicLines` rejects any bullet containing `#N`, a `/pull/` or `http` link, V-codes, ADR ids, backticks or file paths; bullets must match the bold-title shape; failure means fallback, never partial write | Mitigated |
| Repudiation | A released note cannot be traced to its inputs | Low | Notes are committed in the release commit (`.github/releases/<tag>.md`); `prepare` logs `notes=ai\|deterministic` and the fallback reason; PR numbers stay in git history | Mitigated |
| Information Disclosure | Internal-only PR content (or the token) reaches the model or the output | High | Internal PRs are filtered out before the prompt is built, so the model never sees them; token only in the spawned child env, scrubbed by `redactSecret` and `CLAUDE_CODE_OAUTH_TOKEN` is a banned output marker; spawn cwd is an empty temp dir | Mitigated |
| Denial of Service | Model hangs or returns garbage and blocks the cut | Medium | 90 s timeout, any failure falls back to deterministic notes, `--max-turns 1`; zero public PRs skips the call entirely | Mitigated |
| Elevation of Privilege | Model gains tool use or repo write | High | `--permission-mode dontAsk`, `--permission-prompts none`, `--max-turns 1`, no `--allowedTools`, no `--bare`, tmp cwd (asserted by the existing args test, kept) | Mitigated |

## Execution Strategy & Stop Conditions

- If the existing `claudePrintArgs` test no longer passes after the alias rename for a reason other than the alias, stop and revert the rename rather than loosening the assertion on tool flags.
- If grep finds a consumer of `HAIKU_MODEL_ALIAS` outside the two test files and the two scripts, abort the rename and keep both names exported until that consumer is migrated.
- If `bun run build` leaves a diff on its second run, halt and investigate before committing (generated trees must be stable).
- If `validateAiNotes` rejects the repo's own last release body (`.github/releases/v0.38.0.md` is the old format, so this is expected) in a regression test that is meant to accept a new-format fixture, abort and fix the fixture or validator, never the frame lines (`NOTES_HEADING`, `NOTES_WHATS_NEW`, `NOTES_FOOTER`) that `release.yml` depends on.
- If any task requires editing `.github/workflows/**` or setting a repo secret or variable, stop and file a follow-up issue instead; that is owner-gated.
- If a deterministic render for a fixture batch still shows `#\d+`, `V-XXX-NN`, `ADR-NNN` or a path in any bullet, abort the task until the jargon guard covers it.

## Task Breakdown

- [ ] **TDD Baseline Verification**: run `bun test scripts/lib/release-cadence.test.ts` and `bun test scripts/release-cadence.test.ts` on the unmodified tree. — **AC**: both files green on the base commit; pass counts quoted in the completion evidence.
- [ ] **Write failing tests for the new module** in `scripts/lib/release-notes.test.ts`: (a) a `feat` PR with `Changelog: <sentence>` is public and its bullet is that sentence; (b) `Changelog: none` and its synonyms (`internal`, `skip`, `-`) make a `feat` PR internal; (c) `perf|refactor|docs|chore|test|ci|build` types and `chore(release)`, `docs(campaign)`, `memory:` titles are internal even when a title looks plain, and a trailer sentence promotes a `refactor` PR to public; (d) a `feat` or `fix` PR without a trailer whose cleaned title contains `#123`, `V-HUNT-01`, `ADR-063`, a backtick or a path like `scripts/x.ts` is demoted to internal, while a plain-language title is public; (e) area comes from `Changelog-Area:` first, then conventional scope via `AREA_BY_SCOPE` (`launch-gate` to Launch gate, `merge-gate` and `stack` to Merging, `status` to Status page, `hooks` to Hooks and safety, `release` to Releases, `decisions` to Decisions), else `General`, and groups render in `RELEASE_AREAS` order with `General` last; (f) the rendered deterministic notes contain no `#\d`, no `/pull/`, no `V-[A-Z]+-\d+`; (g) a batch with no public PR renders the maintenance sentence and still passes the 100-character floor; (h) AI-output scan: a bullet with a PR link, V-code, path or non-bold-title shape makes `validateAiNotes` return null, a well-formed grouped document passes, and a fallback test drives `tryAiNotesFromSpawn` through `no-token`, `spawn-failed`, `timeout` and `invalid-output`, asserting `notesForBatch` returns `source: 'deterministic'` with the grouped format each time. — **AC**: `bun test scripts/lib/release-notes.test.ts` runs and every new test fails for the expected reason (missing module or unmet assertion) before Task 3; failure output quoted.
- [ ] **Implement `scripts/lib/release-notes.ts`**: `readChangelogTrailer(body)` (first matching line, case-insensitive; classified `sentence` or `opt-out`, opt-out vocabulary copied in semantics from the monorepo `CHANGELOG_OPT_OUT`), `isPublicPr`, `areaForPr`, `publicEntries(prs)` returning `{pr, area, sentence}` (sentence = trailer text, else the title with the `type(scope)!:` prefix and trailing `(#N)` removed, first letter upper-cased), `groupByArea`, `hasJargon`, `scanPublicLines`. Type-only import of `MergedPr` from `./release-cadence.ts` (no runtime cycle). — **AC**: `bun test scripts/lib/release-notes.test.ts` green; file imports no runtime value from `release-cadence.ts` (`rg "from './release-cadence" scripts/lib/release-notes.ts` shows `import type` only); no function duplicates `stripTrailingPrRef` (it is exported from `release-cadence.ts` and reused, or moved here and imported back, not copied) per V-INT-02.
- [ ] **Wire `scripts/lib/release-cadence.ts`**: `buildDeterministicNotes` renders `#### <area>` groups of `- <sentence>` lines using the new module and drops the Features/Fixes/Other bucketing and `prMarkdownLink` usage; `buildAiNotesPrompt` asks for one `####` group per feature (area hints supplied), each bullet `- **Short title.** One or two plain sentences on what changes for the person running a campaign and why it helps.`, forbids PR numbers, V-codes, ADR ids, file paths, backticks and links, and tells the model to omit anything that is not user-facing; `validateAiNotes` additionally requires at least one `####` heading, every bullet to match `- **...**` followed by text, and `scanPublicLines` clean; rename `HAIKU_MODEL_ALIAS` to `NOTES_MODEL_ALIAS = 'sonnet'`; `AI_NOTES_TIMEOUT_MS = 90_000`. Frame lines and `NOTES_FOOTER` unchanged. — **AC**: `bun test scripts/lib/release-notes.test.ts scripts/lib/release-cadence.test.ts` green after test updates in Task 6; `rg -n "HAIKU_MODEL_ALIAS|Haiku|haiku" scripts` returns only `scripts/release-cadence.test.ts` strings that assert the untouched workflow (if any), nothing in non-test source.
- [ ] **Wire `scripts/release-cadence.ts`**: `notesForBatch` computes `publicEntries(batch)`; when empty it returns the deterministic maintenance note without calling `deps.tryAiNotes` (no model call, source `deterministic`); otherwise it passes only the public PRs to `tryAiNotes`; the success log reads `(Sonnet)`; re-export `NOTES_MODEL_ALIAS` in place of the old name. The `--prepare` and `--cut` flows are otherwise untouched. — **AC**: a `prepareCadenceRelease` test with an all-internal batch asserts `tryAiNotes` was never called and the notes file contains the maintenance sentence; a test with a mixed batch asserts the PRs handed to `tryAiNotes` contain no internal PR.
- [ ] **Update the existing tests** in `scripts/lib/release-cadence.test.ts` and `scripts/release-cadence.test.ts`: the `buildDeterministicNotes` test asserts grouped headings and no `#N` or `/pull/`; the AI `valid()` fixture uses the bold-title shape without a PR link; the args test and the "Haiku pin" test assert `NOTES_MODEL_ALIAS === 'sonnet'`; the workflow-source test keeps its yaml assertions and reads `NOTES_MODEL_ALIAS`. — **AC**: `bun test scripts/lib/release-cadence.test.ts` and `bun test scripts/release-cadence.test.ts` both green, counts quoted.
- [ ] **Docs and template**: rewrite `.github/releases/TEMPLATE.md` to the grouped shape (bold title plus plain sentence, no identifiers); patch the runbook section (flow, `Changelog:` trailer, opt-out, `Changelog-Area:`, internal filter, jargon guard, fallback, 90 s timeout, "do not set `CLAUDE_CODE_OAUTH_TOKEN`" owner gate kept) and its `summary`; update `prj-create-release` SKILL.md notes bullet; add the ADR-063 `## Post-acceptance amendments` entry (2026-11-29, owner request on #1678: M6 notes may be model-drafted once per release from the merged PRs, grouped by feature, internal work omitted, deterministic fallback; Q9 answered; slice 1/2/3 deletions of the AI-notes code and the Haiku step no longer apply to notes; cites #1678) and update the ADR `summary`, `last_updated` and the `documentation/decisions/INDEX.md` row to the same text character for character. — **AC**: `rg -n "deterministic only|retire.*model-written" documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` shows each remaining hit is inside a quoted historical statement or the amendment; the INDEX row Summary equals the ADR frontmatter `summary` (checked by the existing doc-index test, run via `bun run verify`); `rg -n "1678" documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md` finds the amendment (V-ADR-06 leg 1).
- [ ] **PR-body guidance (src)**: add one sentence to `src/agents/implementer.md` at the PR step (line near "Commit, push, and open a PR with `Closes #N`"): a user-facing `feat` or `fix` PR may add `Changelog: <one plain sentence: what changes for the person running a campaign and why it helps, no identifiers, paths or V-codes>`; `Changelog: none` marks a change with nothing user-visible; absent trailers fall back to the PR title. Run `bun run build` twice. — **AC**: second `bun run build` leaves `git status --porcelain` unchanged from the first; the sentence appears in the generated implementer copies for every harness target in `scripts/lib/build/targets.ts` (`rg -l "Changelog: <" ` lists source plus every generated copy).
- [ ] **Verify Integrity**: `bun test scripts/lib/release-notes.test.ts scripts/lib/release-cadence.test.ts scripts/release-cadence.test.ts` then `bun run verify`. Never the full `bun test` suite. A dry run builds notes for a fixture of 10 realistic merged PRs (copy of the last real batch in `.github/releases/v0.38.0.md`) and the output is pasted in the PR body as the before/after example. — **AC**: the three test files green with counts quoted; `bun run verify` exit 0 quoted; the fixture output shows grouped headings, no identifiers, no internal PR. The next real release after merge is checked by the owner with `gh release view <tag>`; with the token absent the grouped deterministic format ships, with the token present the Sonnet text ships.
- [ ] Follow-up (not in this PR): file one issue, `release: correct stale Haiku wording in release-cadence.yml (owner-gated workflow edit)`, then do not edit the workflow here. — **AC**: issue number quoted in the PR body.

## Sprint Contract

Each task above carries its own AC; the blanket "tests and lint pass" applies only to the Verify Integrity task. Done means: grouped notes for a fixture batch, internal filter and fallback proven by tests, no identifiers in any rendered bullet, model alias `sonnet`, no workflow or secret touched, ADR-063 amended with the #1678 citation, `bun run verify` green, `bun run build` stable on a second run.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
