---
type: analysis
summary: "Improvement hunt report: quickwins, wave 6"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: quickwins
wave: 6
territory:
  bands_scanned: ["scripts/lib/build", "scripts/lib/eval", "scripts/lib/e2e"]
  exhausted: true
---

## Findings

Each row was checked in the code again. One reaches the priority floor of 30: issue #3193.

| Location | Summary | Gain | Effort | Priority |
|---|---|---:|---:|---:|
| `scripts/lib/e2e/fake-forge.ts:616` | The sandbox origin has no `refs/pull/N/head` and `pulls/N/files` returns `[]` unless `prFiles` is seeded, so `stack-check` reports two conflicting open PRs as no overlap. With the refs added by hand it exits 1 | 4 | 2 | 36 |
| `scripts/lib/e2e/fake-forge.ts:638` | The REST merge route accepts an already merged, closed or draft pull request; the porcelain `pr merge` refuses a merged one | 3 | 2 | 27 |
| `scripts/lib/build/paths.ts:37` | `CLAUDE_DISTRIBUTION_VCODES` is used by `scripts/build.test.ts` only | 2 | 1 | 20 |
| `scripts/lib/eval/assertions.ts:92` | `resultNotContains` does not normalise JSON key spacing, `resultContains` does; no committed fixture uses a key needle | 2 | 1 | 20 |
| `scripts/lib/e2e/live/commands.ts:313` | Re-export of `LIVE_ISOLATION_FLAGS` has no importer | 2 | 1 | 20 |
| `scripts/lib/e2e/live/stream.ts:58` | `findOutsideWrites` compares unresolved paths, so a symlinked run directory reads as outside; not run on macOS | 2 | 1 | 20 |
| `scripts/lib/eval/assertions.ts:151` | The force-push check misses a `+refspec` or `-uf` inside `bash -c '...'` | 2 | 2 | 18 |
| `scripts/lib/eval/sandbox.ts:319` | The scratch path is the temp root, replaced before the CLI temp pattern, so a numeric user id would survive in `effects.json`; no committed fixture holds one | 2 | 2 | 18 |

Files `scripts/lib/e2e/coverage*.ts` were left out: an open pull request holds them.
