---
type: plan
summary: "feat(verify): check the cited files inside commands, reverse citations and links outside src"
status: archived
outcome: implemented
review_trigger: "on issue-close #2844"
created: 2026-12-23
last_updated: 2026-12-23
issue: "#2844"
track: quick
supersedes_adr: null
---

# Plan - Issue #2844

## Objective
The citation check also judges a script run by a backticked command, a symbol written before its file, and the Markdown links of every living document.

## Measured on the base commit
- Command spans where `bun`, `bash`, `sh` or `node` runs a script under a repository root: about 265, none missing.
- Reverse form, a backticked name followed by its backticked code file in parentheses: 23, two whose file does not declare the name (a JSON field name and an environment variable).
- Links in living documents outside `src/`: 38, none dead.

## Design decisions
1. **A command is judged on one token only**: the script a runner executes. The runner (`bun`, `bun run`, `bun test`, `bash`, `sh`, `node`) starts the span or follows `&&`, `;` or `|`; the script is the first following token that is a path under a repository root with a `.ts`, `.mjs`, `.js` or `.sh` extension. A plugin-root variable prefix, in any of its spellings, is removed first, because it names this repository. The judged path goes through the same `PATHS_OUTSIDE_THIS_REPO` and placeholder rules as a direct citation.
2. **What counts as a consumer command, and is never a finding**: the runner is anything else (`npm`, `pnpm`, `yarn`, `go`, `make`, `git`, `gh`, a command of the consumer); the script starts with `./` or is not under a repository root; it has no listed extension; it holds a placeholder or a variable other than the plugin root; or it is listed in `PATHS_OUTSIDE_THIS_REPO`. Every argument after the script is left alone. When in doubt the check stays silent.
3. **Why a bare `scripts/x.sh` is judged**: a backticked `scripts/x.sh` alone is already refused when missing, so a command is no stricter than today.
4. **Reverse form**: only a backticked identifier (optional `()`) immediately followed by one space and a parenthesis holding one backticked code path, optionally with a line suffix. It uses `declares`, the rule of the direct form. No heuristic on the shape of the name: the two sentences that use the parenthesis for something else are reworded.
5. **Links**: `findLinkErrors` applies `findDeadMarkdownLinks` to the living documents outside `src/` (the `src/` walk already covers the rest). `livingDocs` is exported from `scripts/lib/cited-paths.ts`, so the scope has one definition.
6. **What stays unchecked is written next to the scope**: the comment above the command rule says that the other arguments of a command, other runners and fenced blocks are not read, and why.

## Touch-Paths
- `scripts/lib/cited-paths.ts`
- `scripts/lib/cited-paths.test.ts`
- `scripts/checks/links.check.ts`
- `scripts/verify.links.test.ts`
- `src/references/coordinator-dashboard.md`
- `src/references/hook-schemas.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
The scope comments in `scripts/lib/cited-paths.ts` and above `findLinkErrors`. The two reworded sentences. No other living document describes the scope.

## Issue acceptance criteria, red tests and mutations
| Acceptance criterion | Red test (in `scripts/lib/cited-paths.test.ts` unless named) | Mutation that must turn it red |
|---|---|---|
| A script inside a backticked command is checked | a temp repository whose document holds a `bun run --cwd x` command on a missing script, in bare and plugin-root forms, expects one finding each | remove the command extraction |
| The reverse form is checked like the direct one | a name followed by an existing file that does not declare it expects a finding; a declared name expects none | remove the reverse match |
| Links in every living document resolve | in `scripts/verify.links.test.ts`, a dead link in a root document, asserted through `findLinkErrors` | restore the `src/`-only walk |
| A consumer command is not a finding | one document holding `./scripts/setup.sh`, an `npm run` script, a `git diff` on a missing path under a root, a placeholder script and a missing argument after an existing script expects no finding | judge every path token of a command |

## Task Breakdown
- [ ] **Commands**: red tests for both command rows, then the runner rule with its scope comment. — **AC**: `bun test scripts/lib/cited-paths.test.ts` passes, and the consumer-command test fails under its mutation.
- [ ] **Reverse form**: red test, the match, then the two rewordings and the build. — **AC**: `bun run scripts/verify.ts` reports `V-LINK-01` ok on the tree.
- [ ] **Links**: red test through `findLinkErrors`, export `livingDocs`, wire it. — **AC**: `bun test scripts/verify.links.test.ts` passes and `scripts/checks/links.check.ts` stays within its line budget of 218.

## Execution Strategy & Stop Conditions
- If the command rule reports a finding on the tree that is a correct consumer command, stop and narrow the rule; do not add an exemption entry to make it pass.
- If the reverse rule reports more than the two known sentences on the rebased tree, stop and read each one; if any is correct prose, stop and report it instead of rewording a series of documents.
- If `findLinkErrors` on the tree reports a link that resolves in a forge view, halt and report it.
