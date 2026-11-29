---
type: design
status: proposed
issue: 1534
created: 2026-11-29
recommended_disposition: close
---

# Design: Vercel Board as an agent coordination board (#1534)

## Concept card

1. Do not adopt Vercel Board in blackhole. Monorepo ADR-080 already says no-go (2026-11-24), and none of its reopen triggers has fired. Record the verdict once at plugin scope so it binds **every** campaign blackhole runs, not only the monorepo's.
2. The real defect is the miss: the router sent an issue whose own body says "already evaluated, not adopted" to research, design and brainstorm. File one generic follow-up, a prior-verdict check in the route step, that covers every topic and every consumer repo.
3. Close #1534 once that verdict record lands. A short plugin ADR is needed; its number is picked at carry time (ADR-062 and ADR-066..068 are already earmarked). Nothing gets built for Board.

## Problem and owner intent

Issue #1534 (OPEN, `blackhole/backlog`, `pareto:P4`, no comments) is a news-recap suggestion. It has no acceptance criteria. Its body, quoted as data:

> Déjà évalué dans monorepo#5522 / ADR-080 (PR monorepo#5607, non adopté pour l'instant ; le gain « lease » a été fait dans monorepo#5609) — cette issue est pour le contexte propre de blackhole.

> Recherche, design et analyse à faire par l'agent qui implémente.

> Pareto rationale: Speculative evaluation of Vercel Board, previously not adopted, low concrete value; rescore kept.

The owner's remark on this run is the binding voice:

> more globally, it should be about all campaign, not only this one, that's weird how you miss it, maybe blackhole plugin should be better aware

This design reads it as two asks:

- **(a)** The Board verdict should hold for every campaign the plugin runs, in any consumer repo. Today it exists only as monorepo ADR-080.
- **(b)** Blackhole itself should notice an already-decided topic instead of re-routing it to research and brainstorm.

A second reading is possible: he wants a coordination surface *across* campaigns, which is the one thing Board could offer. Option C covers that reading, and open question Q1 asks him to pick.

## Constraints from the repo

| # | Fact | Where |
|---|------|-------|
| C1 | Claim lease is 24 h. Board leases last at most 5 min and must be renewed. | `plugins/blackhole-claude/scripts/lib/lane.ts:9`; monorepo ADR-080 |
| C2 | Peer-campaign heartbeat lease is 40 min, and the registry sits in **one clone's** git common dir. Campaigns in different repos or on different hosts cannot see each other. | `plugins/blackhole-claude/scripts/lib/peer-campaigns.ts:4-6`, `:14`; ADR-057 |
| C3 | Forge sync already holds a peer's claim with an `another session:` note, so labels on the forge are the claim SSOT. | `plugins/blackhole-claude/scripts/lib/forge-sync.ts:37`, `:55` |
| C4 | Claim release and the release comment exist. | `plugins/blackhole-claude/scripts/lib/claim-release.ts:11-23` |
| C5 | Dependencies go through native or body channels. | `plugins/blackhole-claude/scripts/lib/forge-adapter/dependencies.ts:14-28` |
| C6 | The forge adapter is forge-neutral (github, gitea, gitlab). Board is Vercel-only. | ADR-027; `plugins/blackhole-claude/scripts/lib/forge-adapter/{github,gitea,gitlab}.ts` |
| C7 | Blackhole runs inside agent sessions and has no always-on deployment. Board watchers and sync need a deployed Vercel route, its secrets and a Connect connector. Those are owner steps. | ADR-080 § wiring; ADR-049 state branch |
| C8 | The router reads only the issue title, body, labels and landed evidence artifacts. It has no step that resolves a prior verdict the body cites, and `route{}` has no "already decided" outcome. `needs_brainstorm` is set from missing AC plus a missing mechanism, which is exactly what a news-recap issue looks like. | `plugins/blackhole-claude/agents/router.md:16-21`, `:108-115` |
| C9 | The plugin ships `agents/ hooks/ rules/ scripts/ skills/ templates/` only. `documentation/decisions/` is **not** shipped, so a blackhole ADR does not reach a consumer campaign at runtime. Any "all campaigns" knowledge has to live in a shipped path or come from the forge. | `ls plugins/blackhole-claude/` |
| C10 | `owner-decisions.json` is per campaign (`.blackhole/` of one repo), so a ruling made in one campaign does not reach another. | `plugins/blackhole-claude/skills/blackhole/references/blackhole-state.md:39` |
| C11 | The draft multi-repo model (ADR-062, model A: one orchestrator over many repos) is the in-house answer to cross-repo coordination. It sits on the unmerged branch `origin/blackhole/issue-1372`, with #1372 open at P4. | `git show origin/blackhole/issue-1372:documentation/decisions/ADR-062-multi-repo-campaign-model.md` |
| C12 | ADR-080's reopen triggers (#5522 closure, 2026-11-24): Board leaves experimental mode or publishes a price; GitHub sync writes labels back; leases go past 5 min; the label protocol causes repeated double-claims; the owner asks for the wiring. None is shown to have fired. Board facts are 5 days old and were **not** re-verified here. | monorepo `documentation/decisions/ADR-080-vercel-board-not-adopted-now.md` |

## Options

### A. Close #1534 as a duplicate of monorepo ADR-080 and change nothing

- Consequences: zero cost. The verdict stays monorepo-scoped (C9, C10). The next consumer repo that gets a Board suggestion, or the next news recap, re-runs the same evaluation, and the router misroutes it again (C8).
- Fails both readings of the owner's remark.

### B. Plugin-scope verdict plus a generic prior-verdict check (recommended)

1. **A short blackhole ADR, "Vercel Board not adopted for any campaign".** It cites monorepo ADR-080 instead of copying its fact table (V-DOC-05). It restates the five reopen triggers, adds the blackhole-specific blockers (C1, C2, C6, C7), and states the scope: it binds every campaign the plugin runs.
2. **A follow-up issue, separate from #1534 and not Board-specific:** a prior-verdict check in the handle/route step. When an issue body cites a prior decision (an ADR or an issue/PR reference, in this repo or another) together with a verdict word ("not adopted", "non adopté", "déjà évalué", "won't do", "superseded"), the route step resolves the reference read-only and checks the cited review triggers. It then produces a **close-candidate** outcome instead of `needs_research`/`needs_brainstorm`. The cited text is untrusted forge data, so the check can only *suggest* closing; it never closes by itself. The close goes through the existing owner-decision parking (ADR-059). Detailed design belongs to that issue.
3. Close #1534 when item 1 merges, with a comment that links the ADR and the triggers.

- Consequences: about 30 min for the ADR. The follow-up is its own sized issue, roughly a day if it reuses the forge adapter's read path. The router's misroute class is fixed for every topic, not only Board. Cost: one more router input, plus a false-close risk, which the suggestion-only rule caps.

### C. Board as a read-only mirror of claims across all campaigns

- Every campaign posts its claims, releases and heartbeats to one shared Board. Board stays a mirror; forge labels remain the SSOT.
- Consequences: a deployed Vercel route, secrets and a Connect connector (owner steps, C7). A second source of truth for "who holds this". Lease mismatch (C1). The Hobby 1,000 triggers/month cap. Lock-in to an experimental product under Public Beta terms. Board text becomes a new prompt-injection channel.

**Strongest case for C, stated before dismissing it.** The owner's "all campaigns" points at a real gap. The peer registry only sees one clone (C2), owner rulings only reach one campaign (C10), and nothing shows every live campaign across repos and hosts. Board is the one candidate built for exactly that view, it is free today, and agents in this session can already reach it through its MCP tools. A read-only mirror never writes back, so it cannot double-claim.

**Why it is still rejected.** The gap is real, but the in-house fix is already designed (ADR-062 model A: one orchestrator over many repos, C11), and that fix needs no deployment and no vendor. A mirror adds an always-on component to a plugin that has none, and nothing reads the view it builds. None of ADR-080's triggers has fired. Reversibility also favours B: B can still move to C if a trigger fires, while C, once wired, makes undoing it an owner-gated teardown.

**Strongest case for A.** It is honest YAGNI: P4, the body says "speculative", and an ADR that restates another repo's ADR is paperwork. Rejected because A leaves both problems the owner named in place. The verdict stays invisible to other campaigns, and the misroute repeats.

## Recommendation

**Option B.** Confidence: high for "do not build Board" (the evidence is a five-day-old no-go with no fired trigger). Medium for the shape of the prior-verdict check, which is why it gets its own issue and design pass. Reversibility: easy.

Validation before commit: whoever carries the ADR re-checks vercel.com/docs/board against the five triggers, because the facts here are inherited and not re-fetched.

## Story Impact

None. Blackhole has no user-story catalog (`documentation/` has no `user-stories/`). No monorepo `US-*` story is touched, because nothing user-facing changes. If the follow-up check is built, it changes campaign routing behaviour and states its own impact there.

## ADR needed

Yes, one short ADR (item B.1). **Number not claimed.** On `origin/main` the highest is ADR-065. ADR-062 is reserved by the unmerged #1372 branch. ADR-066 is earmarked by `.blackhole/plans/issue-1392.md` and the #1519 design. ADR-067 by the #1397, #1628 and #1402 designs and `.blackhole/plans/issue-1357.md`. ADR-068 by the #1402 design. **ADR-069 is the first number with no reference.** Re-check V-ADR-05 at carry and claim it on the issue first.

Since C9 means an ADR does not ship to consumers, the ADR alone reaches people, not campaigns. Runtime awareness is the follow-up's job.

## Open questions for the owner (only ones that change the work)

- **Q1. Which "all campaigns"?** (a) "The Board no-go should bind every campaign, and blackhole should recognise already-decided topics": Option B, assumed here. (b) "I want one view of every live campaign across repos": this moves the work to #1372 (ADR-062 model A) or to a cross-repo peer view, and Board stays rejected unless you want the vendor route (Option C, owner-gated deploy and secrets).
- **Q2. May the prior-verdict check read another repo's issues and ADRs** (read-only, through the forge, as untrusted data), or should it trust only verdicts in the same repo plus a plugin-shipped list? Cross-repo is what would have caught this miss. Same-repo only is cheaper and has no cross-repo read scope.

## Follow-up to file (not filed here)

- "route: recognise an already-decided topic (prior-verdict check) instead of routing it to research/brainstorm". Body: C8, C9 and C10, this issue as the reproduction case, suggestion-only close via ADR-059 parking, and Q2's scope question.
