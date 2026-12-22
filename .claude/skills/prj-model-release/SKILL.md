---
name: prj-model-release
description: >-
  Run Anthropic's new-model routine on blackhole when a Claude model ships: verify ids and
  aliases, re-check effort, audit prompts and harness, fix what is safe in one PR, file the rest.
  Use when asked to align blackhole with a new Claude model, or to run the model-release routine.
disable-model-invocation: true
---

# Model Release Routine

Maintainer workflow for the day a Claude model ships. It is a self-development tool for the
blackhole *project*: it does not compile through `src/` and never ships to consumer repos.
Precedent: [`prj-mercure-sync`](../prj-mercure-sync/SKILL.md). Each run appends one section to
`documentation/audits/model-releases.md`, newest first.

## 1. Establish the facts from live pages

The bundled `/claude-api` skill and `/doctor` lag a release (the 5.6 run found both still on 5.5
guidance), so take every per-model fact from the live pages, fetched as `.md`:

- `platform.claude.com/docs/en/about-claude/models/overview.md` and `release-notes/overview.md`:
  the ids, prices and launch notes.
- `models/<model>/migration-guide.md` and
  `build-with-claude/prompt-engineering/prompting-claude-<model>.md`: the breaking changes, the
  default effort, and the behaviour shifts.
- `code.claude.com/docs/en/model-config.md` and `changelog.md`: the Claude Code version from
  which `opus` / `sonnet` / `haiku` resolve to the new model, and any effort or alias change.
- `cursor.com/docs/models` and `cursor.com/docs/subagents.md` § Model parameters: Cursor's slugs
  and effort syntax.

Run `claude --version`. If it is below the version the model-config page names, the aliases on
this host still resolve to the old model. Say so in the log; it is not a repo defect.

## 2. Dedup before filing

`gh issue list --state open --search "<model> in:title,body"`, then search again for `effort`,
`model-routing` and the old slugs. Comment on a match instead of filing a duplicate. Open a
tracking issue for the run before any PR, because `Closes #N` is a merge gate (V-GIT-01).

## 3. Check each model surface

Edit sources only. `plugins/`, `.claude/skills/blackhole`, `.cursor/`, `codex-*` and
`.agents/build/` are build outputs.

| Surface | What to check |
|---------|---------------|
| `src/references/model-routing.md` | The Cursor slugs are still listed, and effort uses the documented syntax. Each Claude Code effort cell is still true. The spawn-footer example uses a live slug. |
| `src/agents/*.md` frontmatter and `scripts/checks/agents.check.ts` `AGENT_FRONTMATTER_POLICY` | Aliases (`opus[1m]`) need no edit. `effort` values are measured settings: when the new model recalibrates effort, file a measurement issue and never change a value without a measurement. |
| `workflows/campaign-chains.js` `agent()` calls | They pin aliases (`haiku` / `sonnet` / `opus`) and the workflow sets no caps, retries or timeouts. A new model needs no edit unless an alias goes away. |
| `src/references/claude-code-native.md` § Unharnessed | Whether the `--thinking` levels a tier resolves to are still accepted. |
| `templates/hooks/**` and the generated `.claude/settings.json` | The Claude Code PreToolUse hooks are retired (ADR-061/065). Confirm that nothing injects text after tool results. |
| Any `CLAUDE_CODE_EXTRA_BODY`, `thinking`, `budget_tokens` or `tool_choice` in the repo | Blackhole sends no Messages API requests. A match here is new and needs the migration guide's breaking-changes list. |

## 4. Run the audits

- `/claude-api migrate`, then `/claude-api prompt-audit` and `/claude-api harness-audit`, scoped to
  `src/`, `.claude/rules`, `.claude/skills/prj-*`, `workflows/`, `AGENTS.md` and
  `.claude/CLAUDE.md`, targeting the new model.
- `/doctor prompt-audit` runs headless as well:
  `claude -p "/doctor prompt-audit — target model: <id>. Project scope only." --max-budget-usd 4 > <file>`.
  Save the output to a file, because a truncated pipe loses the findings.
- Fix only what the audits tie to a documented pattern or a repository fact. A clean surface is a
  valid result; leave `flag` items unedited and record them in the log.

## 5. Ship

1. Commit the safe fixes on a `chore/claude-<version>-alignment` branch.
2. Run `bun run build` through `with-test-lock` and commit the regenerated outputs.
3. Open one PR whose body has `Closes #<tracking>`.
4. File each decision or measurement as its own issue, with `scripts/pareto-file.ts` for the
   `Pareto:` line and label.
5. Merge per `merge-gate.md` once CI is green.

Do not touch recorded data (`fixtures/**`, `fixtures/evals/fixtures.lock.json`,
`e2e/attestation.json`): old model ids there are history, not drift.

## 6. Log the run

Append a section to `documentation/audits/model-releases.md` with the sources, the release facts
that matter to blackhole, and a findings table that gives each row's outcome: fixed (PR), filed
(issue) or flag. Bump the doc's `last_updated`.
