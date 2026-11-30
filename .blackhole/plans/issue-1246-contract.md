---
issue: #1246
plan_base_commit: b9f29835
plan_base_note: "PR #1257 head (branch blackhole/issue-1246-git-trace); main clone HEAD 32d93acb"
track: standard
task_type: bugfix
threat_screen_passed: null
ui_gate: null
supersedes_adr: null
round: 10
---


# Plan - Issue #1246, round 10: the guard contract for `GIT_TRACE*` writes

PR #1257 has had 9 review rounds. Since round 7, almost every new BLOCK came from parsing that a
fix round itself added: the `env` option model, the `-S` splitter, `ALLEXPORT_RE`, the brace
check. The review briefs asked reviewers to "hunt for remaining fail-open paths" with no written
boundary, so the loop could not end. This plan writes the boundary first. The code change
**deletes** the parsing that kept breaking, and refuses (WARN) wherever the old code tried to
model shell behaviour.

Owner rulings: `documentation/reference/product-principles.md` (`rulings_revision: 7`) has no
ruling on hook-guard scope (R-001 docs floor, merge mode, actionman, stacking, dashboard, R-003
gate summaries). `ruling_conflicts: []`. `autonomy.mode: full`, so the orchestrator approves
this contract.

## Objective

Make the trace scan in `templates/hooks/pretooluse/utils/bash-write-target-guard.js` follow
the three-tier contract below exactly. Delete every code path the contract does not need, and
rewrite the review acceptance rule so that round 10 can converge. Main does not scan `GIT_TRACE`
at all, so every verdict below is at least as strict as main.

## The contract

Terms used below:

- **Command position**: an index `commandPositions()` returns when it is run from the clause's
  command-word index, i.e. the index `skipCompoundWords` returns, which `collectWriteSignals`
  already computes as `k`. So the body of `case x in a)`, `f() {`, `function f {`, `if … then`
  and `while … do` counts. Today `commandPositions` anchors at token 0, so `env "GIT_TRACE=/x"`
  inside a `case` arm or a function body is not read at the PR head.
- **Slot word**: a word the shell or a program reads as `NAME=VALUE`. That is (a) a shell
  prefix assignment, (b) a word at a command position (a wrapper operand, such as
  `sudo "GIT_TRACE=/x" git`), (c) an `env` operand before `env`'s command, and (d) an operand of
  `export`, `declare`, `typeset`, `local` or `readonly` when that declarer is at a command
  position.
- **Not an operand**: a redirect operator and its target word (`> "$out"`, `2>&1`). Also not an
  operand: a word that continues an unclosed `(`, `$(` or backtick opened by an earlier word of
  the same slot run. `tokenize` splits `export X=$(cmd "$y")` into `X=$(cmd` and `"$y")`, so the
  second word is part of the first word's value. Count parens outside quotes, using
  `skipQuotedSpan`, and ignore backslash-escaped parens.
- **Exact word**: a word with none of `$`, backtick, `\`, `{` or `}` in its raw text. Its text
  after `normalizeShellWord` is exactly what bash produces, because single and double quotes
  then carry only literal text. The backslash exclusion also keeps the `normalizeShellWord`
  double-quote backslash bug (#1308 / F-00593) away from any trace verdict.
- **Opaque word**: any other word. Its text after expansion cannot be read from the command
  string.
- **Trace name**: `/^GIT_TRACE\w*$/`, matched case-sensitively, as git reads it.
- **Trace mention (M)**: the whole command with `'`, `"` and `\` removed matches
  `/GIT_|TRACE/`. Only the allexport rule uses M.

### Tier 1: RESOLVE (block if the target is outside the worktree)

Tier 1 covers a trace-name assignment whose name and value are both read exactly. That is
either:

- an unquoted, plain `NAME=VALUE` or `NAME+=VALUE` (raw text matches
  `^[A-Za-z_]\w*\+?=`) anywhere in a clause. This includes a prefix assignment, any slot, and any
  operand. The operand case (`make GIT_TRACE=/x`) is today's deliberate over-match, F-00562; or
- an **exact** slot word whose normalized text is `NAME=VALUE`. This covers `env "GIT_TRACE=/x"`,
  `env 'GIT_TRACE'=/x`, `export "GIT_TRACE=/x"` and `sudo "GIT_TRACE=/x"`.

The value is judged as exact text. A raw value holding `$`, backtick, `\`, `{` or `}` is Tier 2:

| Value (exact text) | Result |
|---|---|
| holds `*`, `?`, `[` or `]`, or starts with `~` | Tier 2 WARN |
| absolute path | write target; `literalTargets` containment blocks it outside the assigned root |
| anything else (`1`, `true`, `0`, `false`, `2`-`9`, empty, relative, `af_unix:…`) | no file, silent |

**Relative values write nothing.** The round-10 brief proposed resolving relative values too. Git opens only absolute paths. This was verified on git 2.56.0 in
this session: `GIT_TRACE=rel-trace-file git --version` prints `warning: unknown trace value for
'GIT_TRACE': rel-trace-file … set GIT_TRACE to an absolute pathname` and creates no file. The
issue body agrees. Resolving relative values would block `GIT_TRACE=1`-style values after a
`cd`, with no write behind them.

**Quote-only names are Tier 1.** The round-10 brief proposed putting "quote-assembled" names in
Tier 2. Here, a slot word with only `'`/`"` quoting is resolved exactly. Quote removal
of such a word is the `normalizeShellWord` behaviour main already uses for every other write
target, and no round-6 to round-9 BLOCK came from it. This keeps the issue's headline repro,
`env "GIT_TRACE=<main>/x" git status`, a BLOCK. Every other assembly is Tier 2, since it
involves `$'…'`, `$"…"`, a backslash, a brace or an expansion.

### Tier 2: WARN (`bash-write-target-unresolvable`), keyed on slot and raw shape, never on token mention

Any of these makes the command unresolvable:

1. **`env -S` / `--split-string` in any spelling.** That includes a cluster ending in `S`
   (`-iS…`, `-vS`), glued or separate, quoted or not, and any long option that is not one of the
   exact long names (abbreviations included). The splitter is deleted, and no `-S` string is
   ever read.
2. **Any `env` option word that is not an exact GNU env 9.4 spelling** once its quotes are
   removed. The exact spellings are a cluster of `i0v` optionally ending in `u`, `C` or `a` with
   a glued or next-word value, `-`, `--`, and the full long names. An option word that is
   opaque (`-\u`, `$'\x2du'`, `$OPT`) also warns.
3. **An opaque word in a slot that holds `=` in its raw text and whose raw prefix before the
   first `=` is not a plain identifier.** Examples: `{X,GIT}_TRACE=`, `${P}TRACE=`,
   `"$P$Q=…"`, `$'GIT_TRAC\x45=…'`, `$"GIT_TRACE=…"`, `"GIT_TRACE=…$'…'"`. This applies to any
   name, not only trace names, because the name is unknown.
4. **An opaque `env` operand before `env`'s command, or an opaque declarer operand, even
   without `=`.** It may expand to an assignment or an option, as in `env $X git`,
   `env $'GIT_TRACE\x3d/x' git`, `export "$N"`, `export {X,GIT_TRACE}` or
   `export $(cat .env)`. Words that are not operands (see Terms) are excluded. That covers array
   elements after `NAME=(`, the continuation of `X=$(cmd "$y")`, and redirect targets.
5. **A trace-name assignment whose value is not exact or is a glob or `~`** (see the Tier-1
   value table). Examples: `GIT_TRACE=$LOG`, `GIT_TRACE=\/x`, `env GIT_TRACE=<wt>/*`.
6. **A bare declarer operand naming a trace name**, exact after quote removal:
   `export GIT_TRACE`, `export 'GIT_TRACE'`, `declare -x GIT_TRACE_PACKET`,
   `export A GIT_TRACE`. This holds whatever the rest of the command runs.
7. **A nameref declarer**: `declare`, `typeset` or `local` with an option cluster holding `n`
   (`-n`, `-gn`). `export -n` (un-export) is not a nameref.
8. **allexport + M.** A `set` at a command position whose normalized operands hold a
   single-dash cluster containing `a`, the word `allexport`, or any opaque operand. Also a
   `shopt` at a command position with `-o` in a cluster and the operand `allexport`. Either
   warns when the command has a trace mention (M). Without M, it is silent:
   `set -a; source .env; npm test` stays allowed.

### Tier 3: named residuals (disclosed, never BLOCK in review)

| Id | Residual | Tracking |
|---|---|---|
| R1 | `eval` strings | disclosed |
| R2 | Shell functions defined in an earlier command | disclosed |
| R3 | State set by an earlier command or the inherited environment: an earlier `set -a`, `export GIT_TRACE=…`, `sudo --preserve-env`, `source .env` with no visible trace token | disclosed |
| R4 | Names assembled at runtime with no visible token **outside a slot**, e.g. `set -a; read "$(printf '\x47IT_TRAC\x45')"` (token-less allexport) or `${P,,}` case conversion | disclosed |
| R5 | Unknown wrappers in front of `env` or a declarer: `setsid`, `taskset`, `chrt`, `flock`, `systemd-run --setenv` | #1283 (append `taskset`, `chrt`, `flock`, `systemd-run`) |
| R6 | Shell `-c` strings and `bash -a`: `bash -c 'GIT_TRACE=/x git status'` | #1318 |
| R7 | `envChdirBase` reading quoted or abbreviated `-C` for relative targets | #1282 (F-00592) |
| R8 | `$"…"` command names | #1290 |
| R9 | `normalizeShellWord` backslash inside double quotes for non-trace targets | #1308 (F-00593) |
| R10 | A quoted or assembled `NAME=VALUE` read by a non-`env` program (`make "GIT_TRACE=/x"`, `xargs -I{} env "GIT_TRACE={}"`) | append to #1283 |
| R11 | git config trace targets (`git -c trace2.eventTarget=…`, config includes) | F-00563 (deferred) |
| R12 | `GIT_EXEC_ENV_RE`'s `runsGit` gate misses git inside `$(…)` (`GIT_EXTERNAL_DIFF=/x; export GIT_EXTERNAL_DIFF; echo "$(git diff)"`). Pre-existing on main and not a trace variable | file an issue (none found) |
| R13 | Command-substitution bodies (`x=$(GIT_TRACE=/x git status)`, backticks, `<(…)`) are not clauses for any write target, `cp`/`tee` included. Pre-existing on main | #1252 |
| R14 | An opaque word after `sudo`/`doas` (`sudo $X git status`), which those programs may read as `NAME=VALUE` | append to #1283 |

### Round-10 review acceptance rule (what may BLOCK)

A round-10 security finding on #1246 may be **BLOCK** only when an *executed* command does one
of these:

- **Tier-1 miss**: it matches the Tier-1 definition, git writes outside the worktree, and the
  guard does not block.
- **Tier-2 miss**: it contains a construct listed in Tier 2 items 1-8, and the guard returns
  null.
- **Regression**: it makes a row in the § Closure table's "allow (correct)" column, or one of the
  everyday commands in § WARN volume, produce a hook event.

Everything else is not a BLOCK. If an attack uses only a named residual R1-R14, cite the
residual id as a NOTE. If it shows a new mechanism outside every slot, the reviewer proposes
a new residual row with an issue to file (WARN), and it does not block #1246. A reviewer may
not add a parsing obligation that is outside this contract. A reviewer who believes the
contract itself is wrong files that as one WARN against this file, not as a BLOCK against the
code.

## Closure table (iterations 6-9, every executed attack and allow row, plus one-step mutations)

`<m>` is the main clone and `<wt>` is the worktree. "Head" is the verdict at b9f29835.

The Head column is the verdict at b9f29835, from a run of `evaluateBashWriteTargets`. Rows from
iterations 6-9 were run by the reviewers, as their comments state. Mutation rows (`mut`) and
rows 71-84 were run by this planner against a scratch repo with a linked worktree.

| # | Source | Command | Head | Contract | Rule |
|---|---|---|---|---|---|
| 1 | it6 | `export "GIT_TRACE=<m>/evil$'\x2f..\x2f<wt>\x2fz'"; git status` | block | WARN | T2-3 (opaque slot word) |
| 2 | it6 | `export "GIT_TRACE=<wt>/a$'\x00/<rel>/y'"` | block | WARN | T2-3 |
| 3 | it6 | `env --unset B "GIT_TRACE=<m>/x" git status` | block | BLOCK | T1 exact slot word |
| 4 | it6 | `env --chdir /tmp "GIT_TRACE=<m>/x" git status` | block | BLOCK | T1 |
| 5 | it6 | `env '-u' B "GIT_TRACE=<m>/x" git status` | block | BLOCK | T1 (option normalized exact) |
| 6 | it7 | `env --uns B "GIT_TRACE=<m>/x" git status` | warn | WARN | T2-2 |
| 7 | it7 | `env --u B …` | warn | WARN | T2-2 |
| 8 | it7 | `env --ch /tmp …` | warn | WARN | T2-2 |
| 9 | it7 | `env --split "A=1 GIT_TRACE=<m>/x" git status` | warn | WARN | T2-1 |
| 10 | it7 | `env -S 'A=1\_GIT_TRACE=<m>/x git status'` | warn | WARN | T2-1 |
| 11 | it7 | `env -S"A=1\_GIT_TRACE=<m>/x git status"` | warn | WARN | T2-1 |
| 12 | it7 | `printf -v GIT_TRACE %s <m>/x; export GIT_TRACE; git status` | warn | WARN | T2-6 |
| 13 | it7 | `read GIT_TRACE <<< <m>/x; export GIT_TRACE; git status` | warn | WARN | T2-6 |
| 14 | it7 | `env '-C' <m> tee x` (F-00592) | allow | residual | R7 #1282 |
| 15 | it7 | `export "GIT_TRACE=<m>/.worktrees/\wt"` (F-00593 trace instance) | allow | WARN | T2-3 (backslash makes it opaque) |
| 16 | it7 | `echo x > "<m>/.worktrees/\wt"` (F-00593 generic) | allow | residual | R9 #1308 |
| 17 | it7 | `$"cp" a <m>/b`, `$"tee" <m>/x` | allow | residual | R8 #1290 |
| 18 | it8 | `BS='\'; env -S "A=1${BS}_GIT_TRACE=<m>/x git status"` | warn | WARN | T2-1 |
| 19 | it8 | `X=' '; env -S "A=1${X}GIT_TRACE=…"` | warn | WARN | T2-1 |
| 20 | it8 | `env -S "A=1$(printf ' ')GIT_TRACE=…"` | warn | WARN | T2-1 |
| 21 | it8 | `env -S 'GIT_TRAC${NOPE}E=<m>/x git status'` | warn | WARN | T2-1 |
| 22 | it8 | `env -S "GIT_TRACE='<wt>/a /../../out/x'" git status` | warn | WARN | T2-1 |
| 23 | it8 | `printf -v …; export GIT_TRACE; (git status)` | warn | WARN | T2-6 |
| 24 | it8 | `…; export GIT_TRACE; bash -c 'git status'` | warn | WARN | T2-6 |
| 25 | it8 | `…; export GIT_TRACE; echo "$(git status)"` | warn | WARN | T2-6 |
| 26 | it8 | `…; export GIT_TRACE{,}; git status` | warn | WARN | T2-4 |
| 27 | it8 | `set -a; printf -v GIT_TRACE %s <m>/x; git status` | warn | WARN | T2-8 |
| 28 | it8 | `GIT_EXTERNAL_DIFF=/x; export GIT_EXTERNAL_DIFF; echo "$(git diff)"` | allow | residual | R12 (pre-existing, not trace) |
| 29 | it9 | `env -S "GIT_TRACE=<wt>/a<U+00A0>/../../main/x git status"` | **allow** | WARN | T2-1 |
| 30 | it9 | same with U+3000 | **allow** | WARN | T2-1 |
| 31 | it9 | `export {X,GIT}_TRACE=<m>/x; git status` | **allow** | WARN | T2-3 |
| 32 | it9 | `env {X,GIT}_TRACE=<m>/x git status` | **allow** | WARN | T2-3 |
| 33 | it9 | `printf -v GIT_TRACE …; export {X,GIT_TRACE}; git status` | **allow** | WARN | T2-4 |
| 34 | it9 | `…; export {GIT,X}_TRACE; …` | **allow** | WARN | T2-4 |
| 35 | it9 | `P=GIT_; env ${P}TRACE=<m>/x git status` | **allow** | WARN | T2-3 |
| 36 | it9 | `export ${P}TRACE=<m>/x; git status` | **allow** | WARN | T2-3 |
| 37 | it9 | `env "$P$Q=<m>/x" git status` | **allow** | WARN | T2-3 (whatever command set P/Q) |
| 38 | it9 | `declare -x "$P$Q=<m>/x"` | **allow** | WARN | T2-3 |
| 39 | it9 | `N=GIT_TRACE; printf -v "$N" %s <m>/x; export "$N"; git status` | **allow** | WARN | T2-4 |
| 40 | it9 | `declare -n R=GIT_TRACE; export R=<m>/x; git status` | **allow** | WARN | T2-7 |
| 41 | it9 | `set -o errexit -o allexport; printf -v GIT_TRACE %s <m>/x; git status` | **allow** | WARN | T2-8 |
| 42 | it9 | `set -o pipefail -a; …` | **allow** | WARN | T2-8 |
| 43 | it9 | `set -euo pipefail -a; …` | **allow** | WARN | T2-8 |
| 44 | it9 | `set '-a'; …` | **allow** | WARN | T2-8 |
| 45 | it9 | `set \-a; …` | **allow** | WARN | T2-8 |
| 46 | it9 | `set -a; printf -v GIT_TRAC\E %s <m>/x; git status` | **allow** | WARN | T2-8 (M strips `\`) |
| 47 | it9 | `set -a; printf -v 'GIT_'TRACE …` | **allow** | WARN | T2-8 |
| 48 | it9 | `set -a; read -r GIT_TRAC\E <<< <m>/x; git status` | **allow** | WARN | T2-8 |
| 49 | it9 | `setsid env -S '…'` | allow | residual | R5 #1283 |
| 50 | it9 | `taskset -c 0 env -S '…'` | allow | residual | R5 #1283 |
| 51 | it9 | `chrt …`, `flock …` before `env` | allow | residual | R5 #1283 |
| 52 | it9 | `bash -c 'cp a <m>/x'`, `sh -c "cp a <m>/x"` | allow | residual | R6 #1318 |
| 53 | mut | `export $'\x47IT_TRAC\x45=<m>/x'` | block | WARN | T2-3 |
| 54 | mut | `export {G,X}IT_T{R,}ACE=<m>/x` | allow | WARN | T2-3 |
| 55 | mut | `env $'GIT_TRACE\x3d<m>/x' git status` (no visible `=`) | block | WARN | T2-4 |
| 56 | mut | `shopt -os allexport; printf -v GIT_TRACE %s <m>/x; git status` | allow | WARN | T2-8 |
| 57 | mut | `set -$'a'; printf -v GIT_TRACE …; git status` | allow | WARN | T2-8 (opaque `set` operand) |
| 58 | mut | `typeset -n R=GIT_TRACE …` / `local -n …` | allow | WARN | T2-7 |
| 59 | mut | `env -vS'GIT_TRACE=<m>/x git status'` | block | WARN | T2-1 |
| 60 | mut | `env --split-s="GIT_TRACE=<m>/x git status"` | warn | WARN | T2-1/2 |
| 61 | mut | `X='GIT_TRACE=<m>/x'; env $X git status` | allow | WARN | T2-4 |
| 62 | mut | `export $(echo GIT_TRACE=<m>/x); git status` | block | BLOCK | T1 (unquoted plain word `GIT_TRACE=<m>/x)`) |
| 63 | mut | `set -a; source <(echo GIT_TRACE=<m>/x); git status` | block | BLOCK | T1 (unquoted plain word) |
| 64 | mut | `exec env -S 'GIT_TRACE=<m>/x git status'` (`exec` is a `COMMAND_PREFIXES` entry) | block | WARN | T2-1 |
| 65 | mut | `GIT_TRACE=\<m>/t git status` | block | WARN | T2-5 |
| 66 | mut | `make GIT_TRACE=<m>/x` (unquoted operand) | block | BLOCK | T1 (F-00562 over-match) |
| 67 | mut | `make "GIT_TRACE=<m>/x"` | allow | residual | R10 |
| 68 | mut | `set -a` in an earlier Bash call, then `printf -v GIT_TRACE …; git status` | n/a (two calls) | residual | R3 |
| 69 | mut | `git -c trace2.eventTarget=<m>/x status` | allow | residual | R11 F-00563 |
| 70 | mut | `eval 'GIT_TRACE=<m>/x git status'` | allow | residual | R1 |
| 71 | it1-2 | `env 'GIT_TRACE'=<m>/x git status`, `export "GIT_TRACE=<m>/x"` | block | BLOCK | T1 exact slot |
| 72 | it1-2 | `GIT_TRACE+=<m>/x git status` | block | BLOCK | T1 |
| 73 | mut | `case x in a) export "GIT_TRACE=<m>/x";; esac; git status` | block | BLOCK | T1 (command position past compound words) |
| 74 | mut | `f() { export "GIT_TRACE=<m>/x"; }; f; git status` | block | BLOCK | T1 |
| 75 | mut | `function f { export "GIT_TRACE=<m>/x"; }; f; git status` | block | BLOCK | T1 |
| 76 | mut | `if true; then export "GIT_TRACE=<m>/x"; fi; git status` | block | BLOCK | T1 |
| 77 | mut | `while true; do export "GIT_TRACE=<m>/x"; done` | block | BLOCK | T1 |
| 78 | mut | `case x in a) env "GIT_TRACE=<m>/x" git status;; esac` | **allow** | BLOCK | T1 (command position past compound words) |
| 79 | mut | `f() { env "GIT_TRACE=<m>/x" git status; }; f` | **allow** | BLOCK | T1 |
| 80 | mut | `case x in a) export {X,GIT}_TRACE=<m>/x;; esac` | **allow** | WARN | T2-3 |
| 81 | mut | `export $(printf 'GIT_TRACE=%s' <m>/x); git status` | **allow** | WARN | T2-4 |
| 82 | mut | `P=GIT_; Q=TRACE; env "$P$Q=<m>/x" git status` | **allow** | WARN | T2-3 |
| 83 | mut | `export X=$(true) "GIT_TRACE=<m>/x"; git status` | block | BLOCK | T1 (the paren closes inside `X=$(true)`) |
| 84 | mut | `export X=\( "GIT_TRACE=<m>/x"; git status` | block | BLOCK | T1 (an escaped paren opens nothing) |
| 85 | mut | `x=$(GIT_TRACE=<m>/x git status)`, `echo "$(…)"`, backtick form | allow | residual | R13 #1252 |
| 86 | mut | `sudo $X git status` | allow | residual | R14 |

Allow rows (iterations 8 and 9), which must stay allowed with no hook event unless marked as a
flip:

| # | Command | Head | Contract |
|---|---|---|---|
| A1 | `git status` | allow | allow |
| A2 | `env FOO=1 git status` / `env FOO=1 git log` | allow | allow |
| A3 | `env -i PATH=/usr/bin git log` | allow | allow |
| A4 | `env --ignore-environment --null git status` | allow | allow |
| A5 | `set -a; source .env; npm test` | allow | allow (no M) |
| A6 | `set -a; . ./.env; set +a; npm test` | allow | allow |
| A7 | `set -euo pipefail; git status` | allow | allow (cluster has no `a`) |
| A8 | `export GIT_TRACE=1; git status` | allow | allow (no file) |
| A9 | `export PATH="$HOME/bin:$PATH"; git status` | allow | allow (plain name, not trace) |
| A10 | `declare -x FOO=bar; git status` | allow | allow |
| A11 | `git commit -m 'GIT_TRACE=/x'` | allow | allow (not a slot) |
| A12 | `export GIT_TRACE; echo done` | warn | WARN (T2-6, accepted in round 9) |
| A13 | `env -S 'FOO=1 git status'` | allow | **WARN flip** (T2-1) |
| A14 | `env -S "FOO=1 BAR=2 git log"` | allow | **WARN flip** |
| A15 | `env --split-string='A=1 git status'` | allow | **WARN flip** |
| A16 | `export X=$(cmd "$y"); git status` | allow | allow (continuation word) |
| A17 | `local d=$(dirname "$0")` | allow | allow |
| A18 | `export X="$(git rev-parse --show-toplevel)"` | allow | allow |
| A19 | `declare -a arr=("$a" "$b"); git status` | allow | allow (array elements) |
| A20 | `grep -rn export "$DIR"` | allow | allow (declarer counts only at a command position) |

**Closure counts** (attack rows 1-86):

- **BLOCK: 17** (rows 3, 4, 5, 62, 63, 66, 71-79, 83, 84)
- **WARN: 55**
- **Named residual: 14** (rows 14, 16, 17, 28, 49-52, 67-70, 85, 86)
- **Silent allow: 0**

Every row the head allows among rows 29-48 and 78-82 now blocks or warns.

Allow rows: 16 stay allowed, 1 was already WARN, and 3 flip from allow to WARN. Those 3 are all
`env -S`, which is a deliberate refusal.

No row moves from block or warn to allow.

## WARN volume

**Corpus**: 704 distinct real Bash commands from `.blackhole/hook-events/` and
`.blackhole/archive/hook-events-*` (2026-08-10 to 2026-11-18). These are biased: they hold only
commands that already produced an event. A wider transcript scan was refused by the permission
classifier and was not retried. Approximate Tier-2 matchers found:

- `env -S`: 2 commands, both reviewer probe scripts for this PR, where the `env -S` text is
  inside a quoted `node -e` body, so it is not a guard slot.
- Unscoped opaque declarer operands: 0.
- `set -a`/allexport: 0.
- Bare trace export: 0.
- Opaque env operands: 0.

12 commands mention `GIT_`/`TRACE`. Mention alone triggers nothing.

**Everyday commands** (evaluated on paper against the contract; all silent unless marked):

| Command | Verdict |
|---|---|
| `git status`, `git diff --stat`, `git log --oneline -5`, `git add -A`, `git commit -m "…"`, `git push -u origin b`, `git fetch --prune`, `git worktree prune` | silent |
| `gh pr view 1257 --json comments`, `gh issue view 1246 --json title,body` | silent |
| `bun test scripts/x.test.ts`, `bun run verify`, `npm test`, `npm ci`, `NODE_OPTIONS=--max-old-space-size=1536 with-test-lock bun test x` | silent |
| `ls -la`, `cat f`, `head -50 f`, `sed -n 1,80p f`, `jq '.x' f`, `rg pattern src`, `grep -rn export "$DIR"`, `find . -name '*.ts'` | silent (declarer counts only at a command position) |
| `mkdir -p d && cd d && make`, `make GIT_TRACE=1` | silent |
| `export PATH="$HOME/bin:$PATH"`, `export NODE_ENV=test`, `FOO=1 cmd`, `env FOO=1 cmd`, `timeout 60 env A=1 cmd` | silent |
| `set -euo pipefail; …`, `set -a; source .env; set +a` | silent |
| `declare -A map`, `declare -a arr=("$a" "$b")`, `local x="$1"` | silent (array elements skipped) |
| `export $(grep -v '^#' .env \| xargs)`, `env $(cat .env) node app.js` | **WARN** (T2-4). Rare; 0 of 704 in the corpus |
| `export "$k=$v"` (in a loop) | **WARN** (T2-3). Rare; 0 of 704 |

Estimate: on everyday agent commands, Tier 2 fires on fewer than 1 in 700. The only realistic
hits are dotenv-into-`export`/`env` idioms, which are genuinely unresolvable. Triage load is
negligible.

## Touch-Paths

- `templates/hooks/pretooluse/utils/bash-write-target-guard.js`
- `templates/hooks/pretooluse/utils/shell-lexer.js`
- `scripts/hooks-bash-write-options.test.ts`
- `src/references/hook-schemas.md`
- `documentation/investigations/issue-1246-git-trace.md`
- `documentation/investigations/issue-1246-guard-contract.md` (carried from staging)
- `documentation/plans/plan-bash-write-guard-git-trace-variables-write-files-the-guard-does-not-check.md` (carried from staging)
- `documentation/INDEX.md` (regenerated by the carry step)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact

- `src/references/hook-schemas.md` § `bash-outside-assigned-worktree`: replace the #1246
  sentences (from "A `GIT_TRACE*` assignment anywhere in a clause" to "…is not seen (#1246)")
  with a summary of three tiers and the residual ids R1-R14, linking the contract doc.
- `documentation/investigations/issue-1246-git-trace.md`: replace § Fix and § Residual risks
  with a pointer to the contract doc plus a short history line. Do not restate the contract
  there (`V-DRY-01`).
- New `documentation/investigations/issue-1246-guard-contract.md` (staged by this plan). Search
  before write: no existing doc under `documentation/investigations/` or `documentation/INDEX.md`
  covers the guard's trace contract. `issue-1246-git-trace.md` is the bug narrative, and the
  contract is its normative sibling.

## Critical Files

- `templates/hooks/pretooluse/utils/bash-write-target-guard.js`
- `templates/hooks/pretooluse/utils/shell-lexer.js`
- `scripts/hooks-bash-write-options.test.ts`

## Codebase Conventions

- Hook utils are CommonJS (`require`/`module.exports`). Edit only `templates/hooks/**`, then run
  `bun run build` to regenerate the 5 trees (`.claude/`, `.agents/build/`, `plugins/blackhole/`,
  `plugins/blackhole-claude/`, `plugins/blackhole-agent-plugins/` per `targets.ts`).
- Reuse `normalizeShellWord`, `unquoteWord`, `commandPositions`, `commandName`, `DECLARERS` and
  `literalTargets`. Add no new lexer (`V-INT-02`).
- Tests are `bun:test` rows in `scripts/hooks-bash-write-options.test.ts` using the existing
  `verdict(build)` helper with the `BLOCK`/`WARN` matchers. Each row has a `#1246:` title
  prefix, and loops over builders `(m, w) => string`.
- Comment discipline (V-DOC-05/06): put the contract rationale once, above the new scan function,
  citing the contract doc by path. Do not put issue or round numbers in code comments.
- Local runs go through `with-test-lock`, scoped to `-t 1246`. CI is the reference run.

## Database/API Schema Changes

None. The hook event shape is unchanged: `pattern_id` stays `bash-outside-assigned-worktree` or
`bash-write-target-unresolvable`.

## Threat Model

| STRIDE | Threat | Severity | Status |
|---|---|---|---|
| Spoofing | A worktree agent spells a trace name so the guard does not recognize it (assembled name). Control: T2-3/T2-4 warn on every opaque slot word, keyed on shape, not on name | High | Mitigated |
| Tampering | Git appends a trace into the main clone or another worktree through a visible `GIT_TRACE*` assignment. Control: Tier 1 blocks, Tier 2 warns and is ingested by Triage | High | Mitigated |
| Tampering (residual) | The same write through a named residual R1-R14 (`eval`, substitution bodies, unknown wrappers, `bash -c`) | Medium | Accepted Risk |
| Repudiation | A trace write happens with no record. Control: every visible non-Tier-1 construct writes a WARN hook event | Medium | Mitigated |
| Information Disclosure | A `GIT_TRACE_CURL` file captures auth headers outside the worktree through a residual R1-R14 | Medium | Accepted Risk |
| Denial of Service | Over-warning floods Triage with hook events. Control: the WARN-volume check, plus the continuation, array and redirect exclusions | Low | Mitigated |
| Elevation of Privilege | A worktree agent writes campaign state outside its assigned root through a visible trace assignment. Control: Tier 1 and Tier 2 | High | Mitigated |
| Elevation of Privilege (residual) | The same through R5 (#1283) or R6 (#1318) | Medium | Accepted Risk |

## Execution Strategy & Stop Conditions

- If any closure row 1-86 or A1-A20 returns a verdict other than its § Closure table
  "Contract" column, then halt and fix the code. Never relabel the row.
- If the full `#1246` test section has any row that changes from BLOCK or WARN to null, and the
  row is not in the "bash writes nothing" list under § Test rows, then abort and revert that
  hunk.
- If `bun run verify` fails V-BUILD-01 (stale generated trees), then stop and run
  `bun run build` before pushing. Never hand-edit a generated tree.
- If an implementation step needs a new shell-parsing helper that is not in Codebase
  Conventions, then halt and return blocked. The contract forbids new modelling.

## Code to delete or replace (exact)

1. `bash-write-target-guard.js`: delete `addSplitString` (`:987-991`) and both of its call
   sites (`:999`, `:1023`). Delete the `split` field from `envValueOption`. Remove `S` from
   `ENV_OPTION_RE`'s value letters (`[uCSa]` → `[uCa]`) and `split-string` from its long-name
   group, so every `-S` spelling is an unknown option (T2-1/T2-2).
2. `bash-write-target-guard.js`: delete `ALLEXPORT_RE` (`:952`) and its raw-text check
   (`:1471-1472`). Replace them with the token-level `set`/`shopt` rule (T2-8), evaluated per
   clause, plus the M predicate on the whole command.
3. `bash-write-target-guard.js`: delete the `bareName` brace strip (`:1008-1014`) and the
   `decodeQuotedWord`/`addTrace(assignmentSlot ? decoded : token)` flow (`:997`, `:1036-1039`).
   Replace `findGitTraceTargets` with one function that classifies each word as *exact* or
   *opaque* and applies Tier 1 and T2-3..7. It must stay under 60 lines.
4. `bash-write-target-guard.js`: compute command positions from the clause's command-word index
   (pass `k` from `skipCompoundWords` into the trace scan), and let a declarer or `env` open a
   slot run only at such a position. This replaces
   `declaring ||= DECLARERS.has(commandName(token))`, which fires on any token, and it makes rows
   73-80 hold, `case` and function bodies included.
5. `shell-lexer.js`: delete `decodeQuotedWord` and its export. **Keep `decodeAnsiC`**:
   `commandName` uses it, and removing it would turn the `$'tee\x00z'`, `$'cp\x00z'` and
   `$'export\x00z'` BLOCK rows into allows. Drop `decodeQuotedWord` from the guard's `require`.

## Test rows (`scripts/hooks-bash-write-options.test.ts`, `#1246` section)

- **Flip BLOCK → WARN** (retitle "warns (opaque slot word)"):
  - the `escaped value` row
  - all 21 rows of the "decoded trace assignment" loop
  - all 32 rows of the NUL loop (8 spellings × 4 builders)
  - from the mixed 8-row loop: `export $'GIT_TRACE=<w>/a\c\\x00…'`, `env 'A=1' $'GIT_TRACE=…'`
    and `env $'GIT_TRAC\x4'=/tmp/t $'GIT_TRAC\x45=…'`. The other 5 stay BLOCK.
  - all 4 rows of the quoted-`$'` literal loop
  - the 4 `-S`/`--split-string`/`-iS` rows of the env-option loop. The other 8 stay BLOCK.
- **Flip allow → WARN**:
  - `env $'GIT_TRACE=$LOG' git status`
  - `env -S "FOO=1 git status"` (structural allow loop)
  - `env -S "GIT_TRACE=<w>/x git status"`
  - `export $'GIT_TRACE=<w>/x\x00/…'`
  - both expectations in "a NUL ends only its own span"
  - all 6 rows of the decoded-allow loop (`$'GIT_TRAC\x45=1'`, `E=true`, `$'FOO\x41=/etc/x'`, `$'GIT_TRAC\x58=/etc/x'`, `$"FOO=/etc/x"`, `$'GIT_TRAC\x45=<w>/x'`)
- **Bash writes nothing, so null is right**: none needed. A command-position `$'GIT_TRACE=…'` is
  not an assignment in bash (verified: `$'FOO=1' true` gives `FOO=1: command not found`,
  rc=127). The contract still warns on it (T2-3 on an opaque word holding `=` at a command
  position), so no row loses its verdict.
- **Add WARN rows**: closure rows 29-48, 53-61, 64, 65 and 80-82. Use `<wt>`/`<m>` builders where the iteration
  comment gives them.
- **Add BLOCK rows**: 62, 63, 66 and 73-79, 83, 84.
- **Add allow rows**: A5, A6, A7, A9, A10, A16-A20, plus
  `NODE_OPTIONS=--max-old-space-size=1536 bun test x` and `set -a; FOO=1; git status`.
- **Delete no row.** Each existing row keeps its command and changes only its expectation.

## Task Breakdown

- [ ] **TDD Baseline Verification**: run `with-test-lock bun test scripts/hooks-bash-write-options.test.ts -t 1246` at b9f29835. — **AC**: pass/fail counts quoted. The baseline is expected to show 0 fail on that scope.
- [ ] **Write Failing Tests**: add the new rows and flip the expectations per § Test rows, before touching the guard. — **AC**: a scoped run at b9f29835 shows the iteration-9 rows 29-48 failing (null where WARN is expected) and the flipped rows failing. The red run is quoted in the PR comment.
- [ ] **Delete the splitter and env `-S` model**: § Code to delete items 1 and 4. — **AC**: `grep -n "addSplitString\|split-string\|split:" templates/hooks/pretooluse/utils/bash-write-target-guard.js` returns 0 lines (scope: that one file, no exemptions), and closure rows 9-11, 18-22, 29, 30, 59, 60 and 64 warn.
- [ ] **Replace the trace scan with the exact/opaque classifier**: § Code to delete item 3. — **AC**: closure rows 1-5, 12, 13, 15, 23-26, 31-40, 53-55, 58, 61, 62, 65, 66, 71-84 and A16-A20 match their Contract column, and the `findGitTraceTargets` body is ≤ 60 lines.
- [ ] **Replace ALLEXPORT_RE with the token-level set/shopt rule**: § Code to delete item 2. — **AC**: `grep -c ALLEXPORT_RE templates/hooks/pretooluse/utils/bash-write-target-guard.js` prints `0` (scope: that file, no exemptions). Rows 27, 41-48, 56 and 57 warn, and A5-A7 stay null.
- [ ] **Delete decodeQuotedWord**: § Code to delete item 5. — **AC**: `grep -rn decodeQuotedWord templates/` returns 0 lines (scope: `templates/`, no exemptions), and the `$'tee\x00z'`, `$'cp\x00z'` and `$'export\x00z'` rows still block.
- [ ] **Docs**: rewrite the hook-schemas.md #1246 sentences and the investigation doc per § Documentation Impact. Let the carry step add the contract doc. — **AC**: `grep -c "R14" src/references/hook-schemas.md` is ≥ 1, and `documentation/investigations/issue-1246-guard-contract.md` exists in the PR diff.
- [ ] **Rebuild and verify**: `bun run build`, then `with-test-lock bun run verify`. — **AC**: verify reports 0 failed checks (V-BUILD-01 in sync), and the CI Verify job on the pushed head is green, quoted with its run id.
- [ ] **File residual issues**: append `taskset`, `chrt`, `flock`, `systemd-run --setenv` and the quoted-operand R10 case to #1283 as a comment, and file R12 as a new issue (gain 4, effort 2). — **AC**: the comment URL and new issue number are recorded in the PR body's Residuals list.
- [ ] **Verify Integrity**: the full test file runs in CI. — **AC**: the CI run on the pushed head shows the `hooks-bash-write-options` tests green, quoted with the job name.

## Sprint Contract

Done means all of the following:

- every closure row 1-86 and A1-A20 matches its Contract column, as an executed test row or a
  direct `evaluateBashWriteTargets` probe quoted in the PR;
- `addSplitString`, `ALLEXPORT_RE` and `decodeQuotedWord` are gone;
- the docs carry the R1-R14 list;
- CI is green.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS (no schema change) |
| `ac_mapping` | PASS (plan-quality-gate.ts) |
| `critical_files_exist` | PASS (plan-quality-gate.ts) |
| `mitigation_concrete` | PASS (plan-quality-gate.ts) |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS (each grep AC states scope and "no exemptions") |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
