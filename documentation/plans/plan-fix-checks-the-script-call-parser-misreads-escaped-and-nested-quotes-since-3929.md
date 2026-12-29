---
type: plan
summary: "The script-call parser reads a lone escaped quote, a quote written inside single quotes and a backtick in a code block as the shell text means them, in linear time"
status: archived
outcome: implemented
review_trigger: "on issue-close #3976"
created: 2026-12-29
last_updated: 2026-12-29
issue: "#3976"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3976

## Objective
The parser of the script-call check gives no false report, and hides no wrong flag, for the four shapes of the issue.

## Root cause
`nestingLevels` in `scripts/lib/script-usage-parse.ts` pairs each quote with the next equal one.
- An escaped quote in `$(...)` looks for its partner past the `)` that ends the text it is in.
- `'\''` and `'"'"'` are read as three marks that close and reopen the single-quoted text.
- The backtick rule of inline spans also applies in a code block, where a backtick ends nothing.
- Each mark copies and filters all later marks, and each call reads its text to the end of the line.

## Touch-Paths
- `scripts/lib/script-usage-parse.ts`
- `scripts/lib/script-usage-parse.test.ts`

## Documentation Impact
None: the check's rule and its messages stay the same.

## Approach
Two earlier versions kept a flat list of marks. The first added pairing rules, the second counted the backslashes of each quote. Each review round found new wrong readings in them, so the reader now works as a shell does, one quoting layer at a time:
- `readCommands` reads a text from left to right. It takes a quoted word out, drops its quotes and one layer of backslashes, and reads the result again as a command. That is what `bash -c`, `ssh` and a JSON reader do. A `$(...)` is read as it stands.
- A call keeps only the text of its own command. What is nested deeper is blanked there and read on its own.
- `closerFinder` finds the end of a nested text. It remembers its answers and stops after a fixed number of steps, so a line of marks that never close costs bounded time.
- A double-quoted text is a JSON or YAML string only when a key, a comma or a bracket stands before it, a separator stands after it, and its value closes every `$(` it opens. Otherwise its quotes are shell quotes.
- Markdown lines are not always whole commands. A quote can be an apostrophe (`don't`, `<the owner's file>`), and the first quote of a line can end a text that opened on an earlier line. `quotesOf` tries both readings on the rest of the line and keeps the one that leaves no quote open.
- A quoted text ends before the mark of a list or a sentence (`"...",`, `'...']`, `"...".`), and a `"$(` that never closes on its line is read to the end of the line.
- Outside a code block a backtick ends the inline span, except around the value of `--cwd`. Inside a code block it is a command substitution.

Two limits are accepted. A line with several lone apostrophes can pair the wrong two. Calls nested deeper than 50 layers are not read.

## Acceptance Criteria
- #3976.1: the examples of the issue give no report, and an unknown flag added to them is reported - test: `scripts/lib/script-usage-parse.test.ts::nested calls keep their own flags inside %s` and `::%s hides no flag, in a code block or inline`
- #3976.2: no call on a tracked markdown line changes - test: a comparison of `extractScriptCalls` before and after on every tracked `.md` and `.mdc` file, in the pull request text
- #3976.3: 8000 calls on one line are read in well under a second - test: `scripts/lib/script-usage-parse.test.ts::thousands of calls on one line are read in linear time`

## Task Breakdown
- [ ] **T1 Failing tests** - **AC**: the new values and wrappers of the table fail on the base commit.
- [ ] **T2 Layer by layer reader** - **AC**: #3976.1 and #3976.2.
- [ ] **T3 Time** - **AC**: #3976.3.

## Rollback
Revert the pull request. The check then reports these shapes wrongly again; no tracked file holds one today.

## Sprint Contract
Done when CI is green on the head and an independent review found no open blocker.
