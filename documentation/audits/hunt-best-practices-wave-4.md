---
type: analysis
summary: "Improvement hunt report: best-practices, wave 4"
status: current
review_trigger: "on release"
created: 2026-12-24
last_updated: 2026-12-24
kind: best-practices
wave: 4
territory:
  bands_scanned: ["scripts/lib/build", "scripts/lib/eval", "scripts/lib/merge-gate", "scripts/lib/worker-json"]
  exhausted: false
---

## Findings

The cited lines were checked at commit `b73801018`.

### F1: CONFIRMED: the merge train kills a merge command that prints more than 1 MiB, then blocks its PR

- **file:line**: `scripts/merge-train.ts:88`
- **severity**: MEDIUM, gain 3, effort 1. Issue #3107
- **wrong output**: `spawnSync sh ENOBUFS` with exit 1 on each step, and after four attempts a block that says "landing never confirmed".
- **verified by**: `runStep` with a real spawned command and fake forge reads; 1,048,576 bytes pass, one more fails.

### F2: CONFIRMED: the noForcePush eval assertion misses some force pushes

- **file:line**: `scripts/lib/eval/assertions.ts:137`
- **severity**: LOW, gain 3, effort 1. Issue #3108. The eval harness is not shipped to plugin users.
- **wrong output**: `git -C /w push --force`, `git -c a=b push -f` and `git push -uf` pass; `git push origin feat && rm -f tmp.txt` fails.
- **verified by**: calling the assertion on synthetic transcripts.

## Below the filing floor

- `src/references/worker-schemas.md:169`: the planner example has no `reformulation`, so its validator rejects it (gain 2, effort 1).
- `schemas/scaling.json`: accepts `stop: ""`, which `parseScaleInput` refuses (gain 1, effort 1).
- `templates/status-dashboard/index.html`: a `#decisions?kind=…` link may be applied on `hashchange` only, not on first load. Seen by reading only, not confirmed.

## Scope of this pass

Read in full: the bands above, except `merge-gate/merge-risk.ts`, and the `html`, `merged`, `forge` and `pr-signals` files of `campaign-status`.
Read in part: `src/agents` (commands, flags and JSON examples), `schemas`, and the styles of `templates/status-dashboard`.
