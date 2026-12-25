---
type: analysis
summary: "Improvement hunt report: perf, wave 1"
status: current
review_trigger: "on release"
created: 2026-12-25
last_updated: 2026-12-25
kind: perf
wave: 1
territory:
  bands_scanned: ["scripts/checks/**", "scripts/lib/**"]
  exhausted: false
---

# Hunt Wave Note — perf wave 1

## Findings

### 1. `scripts/lib/state-branch.ts:1152` — N+1 git cat-file blob subprocess spawn per state file in pullState and takeRemoteChanges (CONFIRMED)

- **Score**: gain=8, effort=3, priority=64, severity=HIGH
- **Rationale**: `pullState` (line 1152) and `takeRemoteChanges` (line 899) call `blobContent` inside `.map()` over every file in `.blackhole/`, spawning one `git cat-file blob` process per file. In the same module, `hashFiles` (line 922) already batches writes through `git hash-object -w --stdin-paths` specifically to avoid paying ~3 ms per file per turn, yet blob reads remain unbatched.
- **Fix direction**: Add a `readBlobs(repoRoot, specs)` helper backed by a single `spawnSync("git", ["cat-file", "--batch"], { input: ... })` call that parses `<oid> <type> <size>\n<bytes>\n` framing, and use it in `pullState` and `takeRemoteChanges`; verify with `bun test scripts/lib/state-branch.test.ts`.

### 2. `scripts/lib/merged-branch-cleanup.ts:222` — N+1 git ls-remote network round-trip per merged branch inside sweepMergedBranches loop (CONFIRMED)

- **Score**: gain=8, effort=3, priority=64, severity=HIGH
- **Rationale**: `sweepMergedBranches` invokes `cleanupRemoteBranch` inside `for (const { branch, sha } of candidates)` (line 340), issuing a separate blocking network `git ls-remote --heads <remote> refs/heads/<branch>` call for every merged branch, while also linearly scanning `openPrs` and `closedPrs` four times per branch (lines 221, 319, 331, 333).
- **Fix direction**: Pre-index `openPrs` (by `headRefName` and `baseRefName` sets/maps) and latest merged `closedPrs` by `headRefName` before the loop, and batch all eligible remote head checks into a single `git ls-remote --heads <remote> refs/heads/<b1> ...` invocation parsed into a `Map<string, string>`; verify with `bun test scripts/lib/merged-branch-cleanup.test.ts`.

### 3. `scripts/checks/vcode-citation.check.ts:130` — Repeated uncached fs.readFileSync, expandIncludes, and heading parsing per V-code row in scanVcodeCitations (CONFIRMED)

- **Score**: gain=7, effort=2, priority=63, severity=HIGH
- **Rationale**: `scanVcodeCitations` re-reads and re-expands `filePath` (and `resolveSection` re-splits lines and recomputes `markdownHeadings`) on every V-code table row without memoization. Against the live `blackhole-vcodes.md` (149 rows, 154 segments across 54 unique files), `src/agents/reviewer.md` alone is cited 77 times and includes 19 audit modules via `{{INCLUDE:references/audits/*}}`, causing ~1,540 redundant file reads, 77 directory walks, and 77 full heading parses for one file on every `bun run verify`.
- **Fix direction**: Memoize expanded file contents (and parsed `{ lines, headings }` for `resolveSection`) in a `Map<string, ...>` keyed by `filePath` inside `scanVcodeCitations`; verify with `bun test scripts/verify.vcode-citation.test.ts`.

### 4. `scripts/lib/backlog-hygiene.ts:254` — Nested O(I * M) loop in closeCandidates compiles RegExp and re-parses every merged PR body/branch per open issue (CONFIRMED)

- **Score**: gain=7, effort=3, priority=56, severity=HIGH
- **Rationale**: For every open issue x every merged PR, `closeCandidates` calls `prLinksIssue(p, issue.number)` (which re-runs `closedIssues(p.body)`, `matchAll(SOFT_LINK)`, and compiles `new RegExp` for `branchNamesIssue` on `p.headRefName` per pair) plus concatenates `${p.title}\n${p.body ?? ""}` and tests `issueRefRe`.
- **Fix direction**: Pre-index `mergedPrs` once in an `O(M)` pass into a `Map<number, Array<{ number: number; title: string }>>` by extracting closing keywords, soft-link numbers, `#(\d+)` mentions in title/body, and whole-number branch tokens once per PR, then look up `relatedByIssue.get(issue.number) ?? []` in `O(1)`; verify with `bun test scripts/lib/backlog-hygiene.test.ts`.

### 5. `scripts/lib/doc-lifecycle-apply.ts:37` — Unbounded closed-issue pagination loop in confirmClosedIssues with no max-page cap (CONFIRMED)

- **Score**: gain=6, effort=2, priority=54, severity=MEDIUM
- **Rationale**: `confirmClosedIssues` pages `GET repos/${repo}/issues?state=closed&per_page=${perPage}&page=${page}` until `pending.size === 0` or a short page is returned, with no `maxPages` cap (unlike `gitlab.ts`'s `MAX_PAGES = 50`, `owner-approval.ts`'s `EVENT_PAGES_MAX = 10`, and `github.ts`'s `BLOCKER_MAX_PAGES`).
- **Fix direction**: Add an optional `maxPages = MAX_CLOSED_ISSUE_PAGES` (e.g. `50`) parameter to `confirmClosedIssues` and stop paging once `page > maxPages` so unconfirmed issues degrade cleanly without scanning unbounded history; verify with `bun test scripts/lib/doc-lifecycle-apply.test.ts`.

### 6. `scripts/lib/forge-adapter/github.ts:283` — Unbounded pagination in GitHubAdapter.issueComments (limit: Infinity) backed by uncapped listPagedAsync (CONFIRMED)

- **Score**: gain=6, effort=2, priority=54, severity=MEDIUM
- **Rationale**: `GitHubAdapter.issueComments` passes `limit = Infinity` into `listPagedAsync` (`scripts/lib/forge-adapter/github-rest.ts:449-458`), which loops `for (let page = 1; out.length < limit; page++)` with no maximum page cap — unlike `listPrFilesAsync` (`PR_FILES_MAX_PAGES = 30`), `listCommitPagesAsync` (`CHECK_PAGES_MAX`), and `gitlab.ts`'s `readAllRows` (`MAX_PAGES = 50`).
- **Fix direction**: Add an optional `maxPages` cap (defaulting to a bounded constant such as `50`, matching `gitlab.ts`'s `MAX_PAGES`) to `listPagedAsync` / `listPaged` and throw a clear cap error on overrun; verify with `bun test scripts/lib/forge-adapter/github-rest.test.ts` and `bun test scripts/lib/forge-adapter/github.test.ts`.

### 7. `scripts/lib/campaign-status/collect.ts:198` — Full-table scan of ledger.routing_decisions via latestRoute inside loop over every queue issue in readDocCarry (CONFIRMED)

- **Score**: gain=6, effort=3, priority=48, severity=MEDIUM
- **Rationale**: `readDocCarry` iterates over every issue in `queue.issues` and calls `latestRoute(ledger, queue, n)`, which (`scripts/lib/route-artifacts.ts:34-40`) linearly scans the entire `ledger.routing_decisions` array and parses `Date.parse(row.created_at)` on every call — an `O(I * R)` full-table scan executed on every status refresh.
- **Fix direction**: Pre-index `ledger.routing_decisions` once in an `O(R)` pass into a `Map<number, RouteFlags>` (tracking the latest timestamp/id per `issue_ref`, e.g. via a `latestRoutesByIssue` helper in `route-artifacts.ts`) and perform `O(1)` map lookup with fallback to `q?.route ?? null` inside `readDocCarry`; verify with `bun test scripts/lib/campaign-status/doc-carry.test.ts`.

### 8. `scripts/checks/adr-supersession.check.ts:114` — Identical new RegExp(PHRASE_SCAN_SOURCE, 'gi') compiled on every line across all repo markdown files (CONFIRMED)

- **Score**: gain=5, effort=2, priority=45, severity=MEDIUM
- **Rationale**: `extractPhraseScanCitations` constructs a fresh `new RegExp(PHRASE_SCAN_SOURCE, 'gi')` from the same constant source string inside the per-line `for` loop. On the live repo, `collectPhraseScanViolations` scans 1,069 markdown files totaling 96,023 lines, compiling the exact same regular expression 96,023 times per `bun run verify`.
- **Fix direction**: Compile `const PHRASE_SCAN_RE = new RegExp(PHRASE_SCAN_SOURCE, 'gi')` once at module scope and reset `PHRASE_SCAN_RE.lastIndex = 0` before each line (matching `links.check.ts:21,30`); verify with `bun test scripts/verify.adr-supersession.test.ts`.
