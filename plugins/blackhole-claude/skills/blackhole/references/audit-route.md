# Audit route

A claimed audit issue (ingested under `audit_scope_labels`, default `audit`; title
`[audit] <skill> <mode> — <repo> (run après N PRs)`) bypasses plan and implement. The orchestrator
tests it with the deterministic predicate before the Plan phase, never by judgment:

```bash
bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/audit-route.ts route --issue-file <issue.json> --config-file <abs .blackhole/config.json>
```

`<issue.json>` is the output of `scripts/issue-text.ts … --json` (`trusted-authors.md`), here and in every step below.
`{"route":"audit"}` sends the issue here; `feature` leaves the normal pipeline untouched. No field
is added to `route{}`: the predicate reads the audit label the ingest already keys on.

## Limits

- **GitHub only**: the runner shells out to `gh pr create --draft` and `gh issue create`, so every
  `scripts/audit-route.ts` subcommand refuses a campaign whose forge is `gitea` or `gitlab`.
- The issue's `repo` must equal the `--repo-dir` checkout's `origin`, and its skill and mode
  match `[A-Za-z0-9_-]+`.
- Re-running a run number after a failure before the draft PR is safe: remediation issues are
  filed before the draft PR, the branch is reset with `checkout -B`, and the run's own directory is
  excluded from the prior-run corpus. A failure after the commit and push (at `gh pr create`) is
  finished by hand: open the draft PR from the pushed branch; a re-run with unchanged report
  content stops at an empty `git commit`.

## Steps

1. **Resolve the target**: `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/audit-route.ts target --issue-file <issue.json> --config-file <config.json>`
   prints skill, mode, dimension and the audited repo. The repo is the issue's own `repo:` body
   line or title, never `config.json` `repo`, so one campaign can audit several repositories. The
   dimension comes from the body's `dimension:` line and must be in the contract.
2. **Audit read-only**: spawn `auditor` against a checkout of the audited repo. It reads code and
   runs read-only probes; it does not fix anything.
3. **Report and findings**: the auditor writes the findings envelope and a report body to the
   scratchpad, then runs `scripts/audit-route.ts run` (flags in that file's header). The runner
   validates the envelope against the contract before any write, writes
   `documentation/audits/<dimension>/run-<N>/report.md` and `findings.json` into the audited repo,
   and opens exactly one DRAFT pull request there with an explicit refspec push.
4. **Remediation issues**: each finding not already known becomes an ordinary issue labelled
   `audit/remediation`, carrying a `<!-- audit-dedup: <key> -->` marker. A finding is dropped,
   never refiled, when its dedup key matches a prior run's `findings.json`, an open
   `audit/remediation` issue, or a ledger row. The return lists every finding as `new`,
   `open-issue`, `prior-run` or `ledger`. Each filed issue carries one
   `Pareto: gain=G effort=E priority=P` body line and the matching `pareto:P*` label. The auditor
   scores each finding's optional `gain` and `effort` (integers 1..10); an unscored finding takes
   effort 5 and gain 9, 7, 5 or 3 for CRITICAL, HIGH, MEDIUM or LOW. A finding whose Priority is
   under the `V-PARETO-03` filing floor (30) files no issue: it stays in `findings.json` and
   returns `below-threshold`.
5. **Stop**: the orchestrator ingests the auditor return (`validate-worker-json.ts`, role
   `auditor`), runs `bun run "${BLACKHOLE_PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:?blackhole plugin root unset, see blackhole#1269}}"/scripts/audit-route.ts ledger --issue-file <issue.json> --config-file <config.json> --return-file <return.json> --findings-file <findings.json>`
   and appends the ledger rows it prints (one per finding filed as a new issue or returned `below-threshold`). It then sets the
   audit issue's queue entry to `status: blocked`, `notes: awaiting-audit-pr #P` (`#P` the draft PR), so no later wave
   audits it again (`blackhole-state.md` § Write protocol). The route never merges the draft PR
   and never marks it ready: the runner has no merge call site and the validator rejects
   `pr.draft: false`.

## Leave-open rule

The audit issue is not closed by the route. The draft PR body says `Closes #N` (`Closes <owner/repo>#N` when the audited repo
differs), so the owner's merge closes it and the next forge sync ends the queue entry. An owner who refuses the report closes
the audit issue; closing only the PR leaves the entry parked. The campaign never reviews, fixes or merges the draft
(`drainStep` holds every audit entry with a PR), and dedups later audits of the same skill, mode and repo by the audit key.

## Boundary with kaizen/hunt and `campaign-audit`

- Kaizen/hunt kinds consume `audit/remediation` issues as ordinary backlog. The hunt's own dedup
  (open `[Kaizen]` issues and ledger rows) is unchanged and does not read the audit dedup marker.
- `campaign-audit` (the F-code audit of campaign hygiene) is unchanged and unrelated: this route
  audits a repository's dimension, not the campaign's own state.
- The route's script never reads or writes `queue.json` or `findings-ledger.json`: the orchestrator
  stays their single writer.
<!-- GENERATED by scripts/build.ts from src/references/audit-route.md — do not hand-edit -->
