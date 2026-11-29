---
type: design
status: proposed
issue: 1628
created: 2026-11-29
base: 9ddde441daacb5ad01a0c65adc3cafa8a97e1f86
---

# Design: issue #1628, version bumps owned by each repo's release model in every campaign

## 1. Problem and owner intent

The issue as filed: `V-PLUGIN-01` (BLOCK) makes every diff that touches `templates/hooks/**` bump
`package.json` in the same diff. Parallel hook PRs therefore always conflict on the version line,
and on 2026-11-26 that forced re-bump rounds on #1505, #1508, #1582, #1592, #1608 and #1624. Two
merged PRs both shipped 0.36.10. The proposal is to move the bump to the release cut (ADR-063 M5,
"the pipeline is the bumper").

Owner statements, quoted:

- On the issue (2026-11-26): "Depends on #1622."
- Relayed with this run (2026-11-29): "more globally, it should be about all campaign, not only
  this one, that's weird how you miss it, maybe blackhole plugin should be better aware"

How I read the second statement: the version-bump behaviour must be designed for every campaign
blackhole runs, in every consumer repo, and not only for blackhole's own repo. The plugin should
know each repo's version model and stop assuming one. The evidence below shows the narrow framing
did miss this. Three shipped playbook surfaces assume "a PR bumps `package.json`" in every
campaign, and only one of them is `V-PLUGIN-01`.

Agreement status: there is no recorded owner answer to ADR-063 question 8 ("Retire the per-PR
bump", `documentation/decisions/ADR-063-zero-token-automatic-release-pipeline.md:453-454`), which
is this exact decision. ADR-030 mechanism 1 is amended "only if the owner answers question 8"
(ADR-063:35-36).

## 2. Constraints from the repo

### 2.1 Version-bump assumptions shipped to every campaign

`grep -rn -i "bump.*version|version.*bump|package.json.*version" src/agents src/references` finds
exactly four surfaces. All four are built into every consumer's plugin:

| # | Surface | What it does in any campaign | Right for blackhole's repo? | Right for a consumer? |
|---|---------|------------------------------|-----------------------------|-----------------------|
| 1 | `src/references/merge-conflict-protocol.md:176-178` (Hot files) | On a `package.json` conflict, sets `version` to `max(target, child)`, "bumped above the target's". So the agent **writes** a version bump | Yes, while per-PR bumping lasts | No. In a repo whose release cut bumps, the campaign writes a version nobody asked for (ADR-063:282 row 3 already flags this) |
| 2 | `src/references/merge-risk.md:35` and `scripts/lib/merge-gate/merge-risk.ts:184-188,238-240` | Any non-test `package.json` patch that changes `version` puts the PR in `release-tag`, which means `needs-chef` | No. By this code, every PR that `V-PLUGIN-01` forces to bump is also held for the owner | Depends on the model: routine in a per-PR repo, correctly held in a cut-bumps repo |
| 3 | `src/references/audit-modules/29-plugin-cache-version-bump-audit.md`, `src/agents/reviewer.md:113-115`, `src/references/blackhole-vcodes.md:137` (`V-PLUGIN-01`, BLOCK), trigger `HOOKS_GLOB` at `scripts/lib/audit-module-triggers.ts:33,39` | BLOCKs a hooks diff with no version bump | Today, yes | Not applicable. It is silent only because consumers have no `templates/hooks/` directory (none exists in the monorepo checkout). ADR-063:283 row 4: "vacuous only by path coincidence" |
| 4 | `src/references/blackhole-protocol.md:86-95` (cache refresh path) | Tells the reader to bump `package.json` and rebuild | Describes the old mechanism | Not applicable |

Nothing in config reads a repo's version model. `src/references/config-template.md` has no
`release` key, and ADR-063 slice 6 (the consumer release contract, question 13) has not shipped.

### 2.2 What V-PLUGIN-01 protects and how much it still matters

- Contract: the installed Claude Code plugin cache is keyed by version, not by content (ADR-030
  Context, `documentation/decisions/ADR-030-*.md:10-25`). A hooks change merged with no version
  change ships inert to existing installs.
- Stakes are lower since ADR-065. `templates/hooks/` now holds only the subagentStop fragments
  (`subagent-stop-validate.json`, `subagent-stop-resume.json`) and `pretooluse/patterns/`. A stale
  hook now means stale worker-JSON validation or a stale resume signal. It no longer means an
  inert security veto.
- ADR-065:67-68 retired the plugin-drift signal but kept `V-PLUGIN-01`, `pluginVersionWarning` and
  the Active Constraint (`ARCHITECTURE.md:323`). That makes the per-PR bump the last safeguard
  until the cut replaces it.

### 2.3 Premise check: the "immediate cut" is not live

- The policy exists offline. `scripts/lib/release-policy.ts:37-38` has `IMMEDIATE_PATHS =
  ['templates/hooks/']`, `isImmediate` is at :65-73, and `decideCut` with its immediate branch is
  at :140-153. ADR-063 M2 (line 139) adds that immediate trigger commits must be ancestors of the
  newest green Verify SHA.
- The live cut does not use it. `scripts/release-cadence.ts:7` imports only `evaluateFreshness`.
  It still runs `resolveAnchor` (gh PR listing, :283), `CADENCE_THRESHOLD = 10`
  (`scripts/lib/release-cadence.ts:4`) and `earlyCutVersion` (:293). The runbook calls the policy
  CLI "Not yet wired to the cut" (`documentation/runbooks/release-cadence.md:145`).
- Consequence: if hooks PRs stopped bumping today, a hooks-only merge would wait for 10 merged PRs.
  The only route below the threshold is the early cut, and it fires only when `package.json` is
  above the latest tag (`documentation/runbooks/release-cadence.md:88-91`). That bump is exactly
  what #1628 removes.
- Tracker: #1535 is OPEN. Its 2026-11-26 triage lists slice 1b ("wire the policy into
  release-cadence.ts …, not gated") as remaining. #1622 (slice 2 trigger) is CLOSED. So the
  dependency the owner named is met for trigger reliability, but not for the immediate class.
- The owner kept the threshold at 10 on 2026-11-29 (#1675 declined). The batch path is therefore
  not an acceptable stand-in for the immediate path.

### 2.4 Other constraints

- ADR-063 M11: "The plugin never cuts, enforces or assumes a release model in a consumer repo; it
  reads that repo's declared conventions." Surfaces 1-3 above break this rule today.
- `release-cadence.yml` is a gated surface. This design changes no workflow file.
- `merge-risk.ts` is part of the merge gate. The implementer must check the contributor contract to
  see whether editing it needs `owner-approved`. This design does not assume either way.
- ADR-063 question 6 is still open: should the immediate class cover all of `templates/hooks/**` or
  only `fix(hooks)`? If it narrows to `fix(hooks)`, a hooks refactor ships inert until a batch,
  and the "one cut" guarantee below fails.
- `CADENCE_THRESHOLD` has two homes (`release-cadence.ts:4`, re-exported at
  `release-policy.ts:14`). Slice 1b collapses them. This design adds no third home.

## 3. Options

### Option A: narrow retirement in blackhole's repo only (the issue as filed)

After question 8 is answered yes and slice 1b lands: retire audit 29 and the `V-PLUGIN-01` row,
and update ARCHITECTURE.md:323, blackhole-protocol.md:86-95, the runbook and the ADR-030, ADR-063
and ADR-065 amendments.

- Consequences, positive: the smallest diff (about 10 files plus build). Conflicts and duplicate
  versions end in this repo.
- Consequences, negative: every consumer campaign keeps the hot-file rule that writes a version
  bump (surface 1) and the blanket hold (surface 2). Blackhole's own docs would then say "the cut
  bumps" while the shipped conflict rule tells every campaign to bump. The owner's 2026-11-29
  message rejects this framing directly.

### Option B: each repo declares its version model; every campaign obeys it (recommended)

Add one config key, the first piece of the ADR-063 slice 6 `release` block:

`release.version_bump`: `"per-pr"` or `"at-cut"`. When the key is absent, the plugin never writes a
version bump (see question 2).

All four surfaces read it, through one resolver and no second parser:

| Surface | `per-pr` | `at-cut` (and absent) |
|---------|----------|-----------------------|
| Hot-file conflict rule | today's `max(target, child)`, bumped | keep the target's `version`; never write a bump |
| `merge-risk` `release-tag` version trigger | a version change is routine and not held | a version change in a PR is held (`needs-chef`): only the cut may bump |
| Audit 29 / `V-PLUGIN-01` | BLOCK, only in the plugin-source repo (identity check, ADR-063 row 4) | not run; the module is retired once no repo declares `per-pr` with hooks |
| Protocol refresh text | per-PR bump path | "the next immediate cut bumps; then `/plugin update`" |

Delivery in two slices. The model switch, not the code, carries the risk:

- **B1, any time after concept approval.** Add the key, the resolver and the four reads. Blackhole's
  own `.blackhole/config.json` declares `per-pr`, so nothing changes in this repo. Consumer
  campaigns stop writing version bumps at once (the monorepo has no `templates/hooks/` and its cut
  bumps). Nothing here depends on question 8 or slice 1b.
- **B2, after question 8 is answered yes, slice 1b is merged, and one real immediate cut on a
  hooks-only merge has been observed.** Flip blackhole's config to `at-cut`. Retire audit 29 (drop
  its stub at `src/agents/reviewer.md:113-115`), mark the `V-PLUGIN-01` row retired (existing
  ledger rows stay valid, as with the ADR-065 precedent for `V-HOOK-01..03`), and narrow
  `AUDIT_TRIGGER_GLOBS` to module 30 only. Add one check: `IMMEDIATE_PATHS` must cover `HOOKS_GLOB`
  (one exported constant, V-INT-02), so the cache guarantee becomes a tested invariant rather than
  a reviewer gate. Update ARCHITECTURE.md:323, the runbook early-cut sentence (the early cut stays
  valid for a manual bump, M5 max rule) and the ADR amendments.

Replacement contract (the "one cut" guarantee): *a change to `templates/hooks/**` that is merged
to `main` ships under a new version in the first cut whose green Verify SHA contains it. That cut
is immediate, ignoring threshold, age and cooldown, so the window is one Verify run (4-9 min,
ADR-063 Context 2) plus one release-cadence run. A cut that is refused or half-done leaves a
tracking issue (M8).*

- Consequences, positive: M11 actually holds in every campaign. The single bumper removes the
  version-line conflict wherever the repo's cut bumps. The forced `needs-chef` hold on hooks PRs in
  this repo goes away. The B2 flip is a one-line config change, so rollback is one line too.
- Consequences, negative: about 2x the effort of A (a config key with its registration tests, plus
  four reads). After B2, a short window exists in which `main` holds new hooks under the old
  version. Project-scope installs still do not refresh on their own (ADR-063 question 12,
  unchanged, out of scope).
- Risks: a cut that is refused or fails stretches the window. Mitigation: M8 tracking issue, plus
  B2 waits for one observed cut. A consumer that bumps per PR but declares nothing loses its
  conflict-time bump. Mitigation: that repo's own gate catches the missing bump, and launch-gate
  discovery (slice 6) later fills the key.

### Option C: keep the per-PR bump and remove its conflict mechanically

The merge step recomputes the bump at merge time (`version = max(target) + patch`), serialized
through `scripts/merge-pr.sh` or the stack merger, so parallel hooks PRs never fight over the
line.

- **Strongest case for C:** the cache window is zero, because a hooks change never reaches `main`
  without a new version. It works today, with no wait for slice 1b and no gated workflow
  dependency. It needs no owner answer to question 8 and does not amend ADR-030. "Re-bump rounds"
  is the cost the owner asked to remove, and C removes it with no new release-path risk.
- Why I dismiss it: C changes a reviewed branch after review (each recompute is a new head and a
  new CI run). It keeps two bumpers, which contradicts M5's single bumper. Version churn per PR
  stays. Duplicate versions are prevented only if every merge path is serialized. And C does
  nothing for consumer campaigns, which is the owner's 2026-11-29 point.

### Option D: do nothing

Keep `V-PLUGIN-01` as is. Rejected: the cost is measured (6 re-bump rounds in one day, a version
shipped twice), and every consumer campaign keeps writing version bumps against M11.

## 4. Recommendation

[DECISION] **Option B, as B1 then B2.** Confidence: medium-high. B1 is low risk. B2 depends on
slice 1b behaving in a real cut. Reversibility: easy, because the B2 flip is one config value.

Required order: concept approval, then B1; in parallel, question 8 answered and slice 1b merged;
then one observed immediate cut; then B2. Do not land B2, or any retirement of `V-PLUGIN-01`,
before slice 1b. Until then the window in §2.3 has no automatic closure.

Pareto: the issue scored gain=8, effort=6. B raises effort to about 7 and raises gain, because it
removes a wrong behaviour from every consumer campaign, not only one repo's conflict cost.

## 5. Story Impact

Blackhole has no user-story catalog (`documentation/user-stories/` does not exist), so there is no
`US-XX-NN` to edit, retire or add. No monorepo story changes either: no criterion in the monorepo
catalog depends on how the campaign resolves a `package.json` version conflict, and B changes no
app behaviour. PR trailer: `Story: none` (campaign tooling and release process only).

## 6. ADR needed

No new ADR. The decision is ADR-063's open question 8 plus its consumer-impositions rows 2-4
(ADR-063:281-283), under M11. Record it as post-acceptance amendments:

- ADR-063: the answer to question 8, `release.version_bump` as the first key of the question-13
  contract, and the replacement "one cut" guarantee.
- ADR-030: mechanism 1 superseded for repos declaring `at-cut`.
- ADR-065:68: drop `V-PLUGIN-01` and the Active Constraint from the "Kept" list at B2.

If the owner prefers a standalone ADR, the next free number is **ADR-067**:
`documentation/decisions/` stops at ADR-065, ADR-066 is earmarked by
`.blackhole/plans/issue-1392.md:15`, and ADR-062 is an unexplained gap that should not be reused.
Not claimed here. Re-check V-ADR-05 at carry.

## 7. Open questions for the owner (only those that change the work)

1. **Question 8: retire the per-PR bump in blackhole's repo?** Yes means B2 happens after slice 1b.
   No means only B1 lands, blackhole stays `per-pr` and keeps `V-PLUGIN-01`, and the conflict cost
   in this repo stays.
2. **Default for a repo that declares nothing:** "never write a version bump" (recommended,
   matches M11 and ADR-063 row 3), or today's per-PR behaviour until discovery fills the key? This
   decides whether B1 changes consumer campaigns immediately.
3. **Question 6 must stay "all of `templates/hooks/**`" for the immediate class.** If you narrow it
   to `fix(hooks)`, the "one cut" guarantee fails for hook refactors, and B2 would need a
   replacement gate instead of a retirement.

## 8. Concept card

1. The version bump becomes each repo's declared choice (`release.version_bump: per-pr | at-cut`), and every campaign obeys it; today 3 shipped rules make every campaign write or hold bumps.
2. B1 (now): the key plus 4 reads; consumers stop writing bumps and blackhole stays per-pr. B2 (after Q8 yes, slice 1b and one observed immediate cut): blackhole flips to at-cut and V-PLUGIN-01 retires.
3. Needs your answers on Q8 (retire the per-PR bump here) and on the default for undeclared repos; no new ADR, amendments to ADR-063, ADR-030 and ADR-065.
