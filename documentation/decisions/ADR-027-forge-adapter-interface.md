---
type: adr
summary: "Forge adapter interface and config schema v2 (github, gitea, gitlab) — normalized TypeScript contract for issue/PR/label/CI/auth operations, JSON normalization across gh/gt/glab CLIs, explicit host-mismatch guard (parent #676 epic child 1/5; implementation in #679–#682); Gitea CLI amended to gt as a REST transport — see § Post-acceptance amendments"
status: accepted
review_trigger: "on forge adapter implementation (#679+)"
created: 2026-08-29
last_updated: 2026-12-11
related:
  - documentation/decisions/ADR-005-pr-merge-gate-dependency-ordering.md
  - src/references/forge-sync.md
  - src/references/config-template.md
---

# ADR-027 — Forge Adapter Interface and Config Schema v2

## Status

Accepted — 2026-08-29.

## Context

Blackhole's campaign machinery shells out to the GitHub CLI (`gh`) exclusively. The
`config-template.md` schema pins `"forge": "github"` as the only supported v1 value. Repositories
hosted on Gitea or GitLab cannot use the native queue/ledger/forge-sync loop — a `gh` session
authenticated to github.com against a Gitea-origin remote silently targets the wrong host/API
(reported in #676).

Measured blast radius at routing time:

| Surface | Count |
|---------|-------|
| `gh` call sites in `src/references/` | 73 across 20 files |
| `gh` call sites in `scripts/` | 6 across 5 files (`forge.ts`, `doctor.ts`, `ci-diagnosis.ts`, etc.) |

Child issues #679–#682 implement the adapter; **this ADR defines the contract only** — no runtime
code ships here.

## Decision

Introduce a **forge adapter** — a thin, backend-specific module per forge (`github`, `gitea`,
`gitlab`) that exposes a normalized TypeScript interface. All campaign `gh` call sites route
through the adapter in #679; Gitea (`gt`) and GitLab (`glab`) backends plug into the same seam
in #680/#681.

### Config schema v2

The `forge` field in `.blackhole/config.json` accepts:

```json
"forge": "github" | "gitea" | "gitlab"
```

| Value | CLI | Notes |
|-------|-----|-------|
| `github` | `gh` | Default; behavior-preserving for existing campaigns |
| `gitea` | `gt` | Self-hosted Gitea instances |
| `gitlab` | `glab` | GitLab.com or self-managed |

**Resolution order** (detection child #682 implements; specified here):

1. Explicit `config.json` `forge` value — **always wins** when set to a valid enum member.
2. Otherwise, infer from `git remote get-url origin` host patterns (see Detection table below).
3. If inference fails or is ambiguous → bootstrap **fails loudly** with a user-visible error;
   never default silently to `github` on a non-GitHub origin.

**Mismatch guard**: when both explicit `forge` and detected origin disagree (e.g.
`forge: "github"` but origin is `git.dev.example.lan/...`), bootstrap **must refuse** with an
error naming both values — this is the #676 failure mode the adapter layer must prevent.

### Detection table (origin URL → forge type)

| Pattern | Forge |
|---------|-------|
| `github.com`, `github.enterprise` | `github` |
| Host/path conventions for Gitea (`/gitea/`, known Gitea host list in config optional future) | `gitea` |
| `gitlab.com`, `gitlab.` subdomain patterns | `gitlab` |

Exact heuristics are implementation detail of #682; the **contract** is: detection is
best-effort from origin, explicit config overrides, mismatch is fatal.

### Adapter interface

Module location (implementation child #679): `scripts/lib/forge-adapter/` with
`index.ts` re-exporting `createForgeAdapter(config): ForgeAdapter`.

```typescript
/** Supported forge backends */
export type ForgeType = 'github' | 'gitea' | 'gitlab';

/** Normalized issue record — adapter contract, not any one CLI's raw JSON */
export interface ForgeIssue {
  number: number;
  title: string;
  body: string;
  labels: Array<{ name: string }>;
  milestone: { title: string } | null;
  state: 'OPEN' | 'CLOSED';
}

/** Normalized pull/merge request */
export interface ForgePr {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  mergedAt: string | null;
}

export interface ForgeCheck {
  name: string;
  status: 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED';
  conclusion: 'SUCCESS' | 'FAILURE' | 'NEUTRAL' | 'CANCELLED' | 'SKIPPED' | 'ACTION_REQUIRED' | null;
}

export interface ForgeAuthStatus {
  ok: boolean;
  forge: ForgeType;
  host: string | null;
  detail?: string;
}

export interface IssueListFilter {
  state?: 'open' | 'closed' | 'all';
  labels?: string[];
  milestone?: string;
  limit?: number;
}

export interface IssueCreateParams {
  title: string;
  body: string;
  labels?: string[];
}

export interface IssueEditParams {
  title?: string;
  body?: string;
}

export interface PrCreateParams {
  title: string;
  body: string;
  head: string;
  base: string;
}

export interface ForgeAdapter {
  readonly forge: ForgeType;

  /** Step 1 equivalent in forge-sync.md — must verify CLI + auth + host alignment */
  authStatus(): Promise<ForgeAuthStatus>;

  issueList(filter: IssueListFilter): Promise<ForgeIssue[]>;
  issueCreate(params: IssueCreateParams): Promise<ForgeIssue>;
  issueEdit(number: number, params: IssueEditParams): Promise<void>;
  issueComment(number: number, body: string): Promise<void>;

  prList(filter?: { state?: 'open' | 'closed' | 'all'; limit?: number }): Promise<ForgePr[]>;
  prView(number: number): Promise<ForgePr>;
  prCreate(params: PrCreateParams): Promise<ForgePr>;
  prComment(number: number, body: string): Promise<void>;

  labelAdd(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void>;
  labelRemove(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void>;

  /** CI/check rollup for merge-gate.md § 3 polling */
  prChecks(number: number): Promise<ForgeCheck[]>;
}
```

### JSON normalization strategy

Each backend CLI exposes JSON output (`gh --json`, `gt api` REST v1, `glab --output json`), but field
names and nesting differ. **Normalization happens inside the adapter** — callers never branch on
forge type.

| Capability | GitHub (`gh`) | Gitea (`gt`) | GitLab (`glab`) |
|------------|---------------|---------------|-----------------|
| PR vocabulary | `pr` | `pull` / `pull request` | `merge_request` → mapped to `ForgePr` |
| Issue list | `gh issue list --json` | `GET repos/{owner}/{repo}/issues` via `gt api` (paged on `X-Total-Count`) | `glab issue list --output json` |
| CI status | `gh pr checks` | combined commit status of the PR head, via `gt api` | `glab ci status` / pipeline |
| Auth | `gh auth status` | `gt auth status --json` | `glab auth status` |

The adapter maps each backend's response into the normalized types above. Fields absent on a
backend return sensible defaults (`null`, empty array) and document limitations in backend-specific
unit tests — callers must not assume GitHub-only fields leak through.

### Auth and host resolution

`authStatus()` **must** verify:

1. The backend CLI binary is on `PATH`.
2. The CLI reports an authenticated session.
3. The authenticated host matches the repository's `origin` remote host (or `config.repo` when
   set).

A `gh` session to github.com **must not** satisfy `authStatus()` when `forge` is `gitea` or
`gitlab`, even if `gh` happens to be installed. Each backend probes only its own CLI.

On failure, return `{ ok: false, forge, host, detail }` — forge-sync Step 1 fails fast with the
`detail` string; no silent fallback to another backend.

### Call-site routing (#679 scope)

After #679 lands, **no direct `gh` invocation** remains outside `scripts/lib/forge-adapter/`
backends and their tests. A CI check (`scripts/checks/forge-adapter-routing.check.ts`, child
#679) greps for bare `gh` in `src/references/` (generated copies) and `scripts/` excluding the
adapter directory.

Reference markdown in `src/references/` continues to document operations conceptually; generated
build output may retain `gh` in prose examples until a follow-up docs pass — runtime code and
`scripts/` are the enforcement surface.

## Consequences

### Positive

- Single seam for multi-forge support; Gitea/GitLab children add backends without touching 79
  call sites again.
- Normalized types make campaign logic forge-agnostic.
- Explicit mismatch guard prevents the #676 silent-wrong-host failure mode.

### Negative / risks

- Three CLIs to test and maintain; parity gaps surface as adapter bugs, not caller bugs.
- Reference markdown still mentions `gh` until a dedicated docs sweep — acceptable; runtime is
  gated.

### Follow-up children (already filed)

| Issue | Scope |
|-------|-------|
| #679 | GitHub adapter + call-site routing |
| #680 | Gitea backend (`tea` at the time, `gt` since #1519) |
| #681 | GitLab (`glab`) backend |
| #682 | Detection, doctor.ts, setup docs |

## Alternatives considered

| Option | Rejected because |
|--------|------------------|
| `gh` compatibility shim for Gitea/GitLab | Does not exist; `gh` has no meaningful cross-forge mode |
| Single universal CLI wrapper script | Loses typed contract; harder to test per-backend edge cases |
| Implement all backends in one PR | Exceeds one reviewable unit; #676 split already accepted |

## Post-acceptance amendments

- **2026-11-30 — Gitea CLI is `gt`, used as a REST transport (#1519, ADR-066).** The archived
  `tea` CLI was replaced by Gitea's `gt` 2.0 as the only spawn site of the Gitea backend
  (`scripts/lib/forge-adapter/gt-cli.ts`). Every Gitea read and write goes through `gt api`
  against the REST v1 endpoints with the JSON body on stdin; the backend and capability tables
  above show the amended cells. A per-process identity gate refuses Graphite's unrelated `gt`.
  The adapter contract in this ADR is unchanged. See ADR-066 for the decision and its rejected
  alternatives.
- **2026-12-11 — The `gh` spawn site gains a non-blocking twin with a 6-slot semaphore (#2233).**
  `scripts/lib/forge-adapter/cli.ts` stays the only file that spawns `gh`, but it now holds two
  spawn paths: `runGh` (`spawnSync`, for synchronous call chains) and `runGhAsync`
  (`child_process.spawn`, awaited). Async calls queue behind an in-process FIFO semaphore capped at
  `DEFAULT_GH_CONCURRENCY` (6, `setGhConcurrencyLimit` for tests), released on close, spawn error,
  timeout and buffer overflow, so a `Promise.all` fan-out overlaps on the event loop without an
  unbounded process burst. Every `GitHubForgeAdapter` method that returns a `Promise` goes through
  the async path; the `ForgeAdapter` contract is unchanged. Still blocking by decision: the
  `NativeDependencyChannel` and `BodyChannel` contracts (`dependencies.ts`, shared with the Gitea
  and GitLab adapters and synchronous by signature), `listNativeStacks`, `changePrBase`,
  `updatePrBranch` and `listPrs` (called from the synchronous `stack-repair.ts`, `merge-train.ts`
  and `owner-gate.ts` chains). V-FORGE-01 (`scripts/checks/forge-adapter-routing.check.ts`) now
  matches `spawn(` as well as `spawnSync(` of a forge CLI, so the single-spawn-site rule covers
  both paths.
