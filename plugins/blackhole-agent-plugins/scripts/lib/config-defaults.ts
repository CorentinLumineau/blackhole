// SSOT for the campaign behaviours that were once optional `config.json` keys and now have one fixed
// value for every consumer. A key that still sits in a legacy `config.json` is never read: it is listed
// in `src/references/retired-config-keys.json` and ignored, never rejected. `config-template.md`
// § Retired config keys names each one and points here.
//
// Not hardcoded, because no single value fits every consumer: the docs-governance master switch (an
// absent block is off, so a governed tree is opt-in) and the usage-budget master switch (pacing
// campaigns turn it on). Both stay documented config rows.

/** Forge reconcile runs automatically at bootstrap and every turn; the queue is never kept offline. */
export const FORGE_AUTO_SYNC = true;

/** Router-agent routing (ADR-004) is always on for an issue that carries a route. */
export const ADAPTIVE_ROUTING = true;

/** Confidence a route flag must reach to be trusted; below it the flag resolves to its cautious default. One value for every flag. */
export const ROUTER_CONFIDENCE_THRESHOLD = 70;

/** Backlog hygiene always runs, and closes gated candidates itself. */
export const BACKLOG_HYGIENE = { enabled: true, closeMode: 'auto' } as const;

/** Forge requests one hygiene run may spend on state-label repair (claim, phase, park), counted by `executeStateLabelPlan`; the rest waits for the next run. */
export const STATE_LABEL_WRITE_CAP = 30;

/** Days after which a stored Pareto score is stale and re-scored; the `--max-age-days` CLI flag overrides it per run. */
export const PARETO_MAX_AGE_DAYS = 7;

/** Per-spawn model comes from the role, track and route tier matrix (`model-routing.md`). */
export const WORKER_MODEL_POLICY = 'cost-optimized';

/** Per-spawn reasoning effort is folded into the resolved task tier (`model-routing.md`). */
export const WORKER_EFFORT_POLICY = 'cost-optimized';

/** A route that needs analysis dispatches the investigator analyze sub-mode autonomously. */
export const ANALYZE_ROUTING = true;

/** A route that needs brainstorming never dispatches autonomously: terminal-closure pin (ADR-010 D3). */
export const BRAINSTORM_ROUTING = false;

/** Companion-file audit and scaffold run whenever docs governance is on. */
export const DOCS_COMPANION_FILES = true;

/** Router `docs_impact` flag is computed whenever docs governance is on. */
export const DOCS_IMPACT_ROUTING = true;

/** Search-before-write, canonical naming and the staging carry run whenever docs governance is on. */
export const DOCS_WRITE_GOVERNANCE = true;

/** Docs-governance V-code severities are the table defaults; there is no per-campaign override. */
export const DOCS_SEVERITY_OVERRIDES: Readonly<Record<string, never>> = Object.freeze({});

/** Composite confidence a route or design decision must reach to proceed alone (`confidence-gates.md`). */
export const CONFIDENCE_THRESHOLD = 80;

/** Categorical triggers that always ask the owner, whatever the confidence score (`confidence-gates.md`). */
export const NEVER_BYPASS: readonly string[] = Object.freeze(['destructive', 'credentials', 'epic-go-no-go']);

/** Percentage margin the winning design must hold over the runner-up under every scorer to promote autonomously. */
export const DESIGN_DOMINANCE_DELTA = 30;

/** Phase-5 loops between hunt waves under `kaizen.trigger: every-n-loops`. */
export const KAIZEN_LOOP_INTERVAL = 5;
