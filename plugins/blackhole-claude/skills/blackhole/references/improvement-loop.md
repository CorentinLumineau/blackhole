# Improvement Loop: measured, verified changes to one KPI

An improvement loop drives one number. A repo declares the number in a manifest, records every
attempt in a ledger, and CI re-measures each improvement a pull request claims. With no
`.blackhole/loops/` directory and no ledger, nothing here applies and the verifier passes.

Both directories are repo content, not campaign state, so they must be tracked. A repo that ignores
`.blackhole/*` adds `!.blackhole/loops/` and `!.blackhole/metrics/`.

## Manifest: `.blackhole/loops/<id>.json`

| Field | Required | Meaning |
|-------|----------|---------|
| `id` | yes | Equals the file name; lower-case letters, digits and dashes |
| `metric_cmd` | yes | Command run at the repo root that prints the envelope below |
| `setup_cmd` | no | Prepares a clean worktree first, such as a dependency install |
| `direction` | yes | `lower` or `higher`: which way is better |
| `min_delta` | yes | Smallest gain worth keeping: a number above 0, or a percentage of `before` such as `"5%"` |
| `runs` | yes | Odd number of measurements per side; the median counts. `1` for an exact count, `3` or more for a timing |
| `guard_cmds` | yes | Commands that must exit 0 on the head; may be `[]` |
| `guard_metrics` | yes | Ids of other loops that must not regress; may be `[]` |
| `metric_paths` | yes | Globs, from the repo root, of the files that implement `metric_cmd` and `guard_cmds`; `[]` when none lives in this repo |
| `max_budget` | yes | `{ attempts, minutes }` for one iteration; `minutes` is also the time limit of each command |
| `initiative` | yes | `{ id, milestone }` the kept changes are batched into |
| `scope_version` | yes | Integer; bump it when a threshold or the measured scope changes |

`metric_cmd` prints one JSON object on stdout and nothing else:

```json
{ "metric_id": "lint-debt", "commit_sha": "<full sha of HEAD>", "method_version": "1", "value": 42 }
```

Bump `method_version` when the way of measuring changes. Two values with different versions are
never compared.

## Ledger: `.blackhole/metrics/<id>.jsonl`

One line per attempt, kept or discarded. Append only: a changed, removed or reordered line fails.

| Field | Meaning |
|-------|---------|
| `date` | ISO 8601 |
| `loop` | The manifest `id` |
| `commit`, `base` | The measured commit and the one it was compared with |
| `before`, `after`, `delta` | The two values, and `after - before` |
| `verdict` | `kept` or `discarded` |
| `command_hash` | SHA-256 hex of the `metric_cmd` string |
| `method_version`, `scope_version` | As in the envelope and the manifest |
| `initiative`, `milestone` | Where the change is batched |
| `pr` | Pull request number, or `null` |

A pull request that adds `kept` lines repeats each one in its body:

```markdown
| metric | before | after | delta | verdict |
|--------|--------|-------|-------|---------|
| lint-debt | 42 | 37 | -5 | kept |
```

## Verifier

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/improvement-loop-verify.ts --base <sha> --head <sha> [--repo-root <dir>] [--body-file <file>]
```

It prints one JSON result and exits 0 when every claim holds or none is made, 1 when one does not,
and 2 on a usage or git error. A claim is a `kept` line the pull request adds. In order:

1. Every manifest on the head is valid, every ledger only gained lines, and the `kept` lines and the
   body rows match one to one (skipped without `--body-file`).
2. Each claim is checked against the manifest **on the base commit**, so a pull request cannot set
   the terms it is judged by. A new loop therefore lands in one pull request and claims in a later one.
3. The diff trips no rule of the table below.
4. The merge-base and the head are measured in clean worktrees. The gain reaches `min_delta` and
   reproduces the claim, no guard metric regresses, and every guard command exits 0.

What must reproduce is the gain: the two values themselves may have moved with the target branch. A
timing may fall short of its claim by up to `min_delta`, an exact count (`runs: 1`) by nothing.

| Diff rule | Refused when the pull request claims an improvement |
|-----------|------------------------------------------------------|
| `test-removed`, `test-skipped`, `assertion-removed` | A test file is deleted, a test is skipped or focused, or the test files together lose assertions |
| `suppression-added` | A new `@ts-ignore`, `eslint-disable`, `noqa`, `nolint`, `v8 ignore` or similar |
| `strictness-lowered`, `rule-severity-lowered` | A tsconfig strictness flag or a lint rule is weakened |
| `floor-lowered`, `baseline-raised` | A coverage or mutation floor drops, or a baseline accepts more debt |
| `scope-narrowed` | An ignore file grows, or an exclude list in a type, lint or coverage config changes |
| `measure-changed` | A loop manifest changes, or a file in the `metric_paths` of the loop or of a guard metric |

Ship such a change in its own pull request, without a claim. The rules read text only, so the
reviewer still judges what they cannot see.

## CI

The verifier uses no model and no network of its own. It executes the head's code, as any test job
does: run it on `pull_request` with a full-history checkout, a read-only token and no secrets. When the
verifier lives in the repo it judges, run the base commit's copy, so a pull request cannot edit it. Write
the body to a file from an environment variable, never by interpolating it into a shell command.
<!-- GENERATED by scripts/build.ts from src/references/improvement-loop.md — do not hand-edit -->
