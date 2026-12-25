---
type: plan
summary: "An opt-in pre-push hook scans the pushed commits for secrets and runs the typecheck"
status: archived
outcome: implemented
review_trigger: "on issue-close #3209"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3209"
track: standard
supersedes_adr: null
---

# Plan - Issue #3209

## Objective
A person who opts in with one command cannot push a commit that holds a secret, or a checked-out commit that fails the typecheck, without choosing to skip the hook.

Constraints: nothing is enabled without the command. The hook and its docs name no repository, no user and no single package manager. The owner's issue names `core.hooksPath` = `.githooks`, so the setup uses it. The existing two-argument form of the scanner keeps its range and its exit codes, because CI requires it. The hook starts from the scanner that #3216 hardened, which exits 0 only when git read every patch.

### Behaviour of the hook
| Situation | Result |
|---|---|
| a deletion; no commit the remote lacks; new commits that change no file (a claim commit) | passes, no message |
| a pushed ref that is not a commit (a tag on a blob) | refused |
| the branches of the remote cannot be read or fetched, or an `insteadOf` rule reads the push URL from another place | refused; no message holds the URL, which can hold a password |
| a secret in any new commit, an allowlist file in one, or a scan that could not run | refused; the text says which of finding or not run |
| no `scripts/gitleaks-scan.sh` | `secret scan NOT RUN`, passes |
| `HEAD` is a new pushed commit and its typecheck fails | refused |
| another new commit is pushed | `typecheck NOT RUN` for that ref, passes |
| changed or untracked files, no `typecheck` script, no lockfile, no package manager on `PATH`, no installed dependencies | `typecheck NOT RUN` with the reason, passes |

- **New commits**: the pushed tips without what `git ls-remote --heads <push URL>` lists. Branch tips this clone lacks are fetched by sha, without writing a ref. The scanner gets the tips that are new and, as exclusions, only the published parents of the new commits. All tips go to one scan.
- **Four gaps the last review of #3216 named**, closed here for both forms: a file whose name ends with a backslash, which gitleaks skips without a word, exits 4; gitleaks scans an empty directory, so a `.gitleaksignore` in the git directory is not honored either; a relative `diff.orderFile` does not refuse a clean range; the header names a file that a merge moves out of an allowed path.
- **Typecheck**: the script has to be a string under the key `typecheck` in `package.json`. The lockfile names the package manager: `bun.lock` or `bun.lockb`, `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`, in this order.

## Touch-Paths
- `.githooks/pre-push` (new)
- `scripts/setup-git-hooks.sh` (new)
- `scripts/gitleaks-scan.sh`
- `scripts/install-hook.sh`
- `.gitattributes`
- `scripts/pre-push-hook.test.ts` (new)
- `scripts/setup-git-hooks.test.ts` (new)
- `scripts/gitleaks-scan.test.ts`
- `scripts/gitattributes-generated.test.ts`
- `scripts/lib/test-fixtures.ts`
- `README.md`
- plus the three copies of `scripts/gitleaks-scan.sh` that `bun run build` writes: `.cursor/scripts`, `plugins/blackhole-claude/scripts`, `plugins/blackhole/scripts`

Not touched: `.github/workflows/verify.yml` and `scripts/lib/merge-gate/merge-risk.ts` (whether a change of a hook must run on macOS, and whether it is a merge risk, are owner choices named in the pull request).

## Documentation Impact
- `README.md`: a section beside the pre-commit hook: how to opt in and out, what is checked, that NOT RUN means unchecked, what it needs (git 2.36, a platform the scanner supports, network), and its limits. One limit comes first: git runs every hook in the `.githooks/` of the branch that is checked out. The others: a checkout without `.githooks/` and a push from inside `.git` are unchecked; commit and tag messages, UTF-16 text and the paths gitleaks allows by default are not scanned; campaign pushes run the hook; the pre-commit hook of `scripts/install-hook.sh` and this one exclude each other; a hooks path set by a branch-dependent include is overridden.
- Header of `scripts/gitleaks-scan.sh`: the new form and the exit codes.

## Critical Files
- `scripts/gitleaks-scan.sh`: the pinned scanner, a required CI gate.
- `scripts/install-hook.sh`: writes the pre-commit hook to the default hooks directory, which git ignores once another one is set.
- `.gitattributes`: its rule for shell files goes by the extension, and a hook has none.

## Codebase Conventions
- Shell scripts are POSIX `sh` with `set -eu` where nothing needs bash.
- Specs of shell scripts run the real file against temporary repositories (`withTempDir`, `withTempGitRepo`, `withLinkedWorktree`, `runGit`, `cleanGitEnv` in `scripts/lib/test-fixtures.ts`) and skip on Windows as `scripts/gitleaks-scan.test.ts` does.
- `scripts/checks/test-hygiene.check.ts` forbids `Bun.sleep`, a `/tmp/` literal and a temporary directory without cleanup.

## Database/API Schema Changes
None.

## Threat Model
| Threat | Description | Severity | Status |
|---|---|---|---|
| Spoofing | The push goes to another repository than the remote-tracking refs describe, so commits count as published that are not | High | Mitigated: published is only what the push URL itself lists, and a push URL that an `insteadOf` rule reads from another place is refused; specs for a push URL, a changed URL and such a rule |
| Tampering | A git setting, an attribute, a textconv, a replace ref or a merge commit hides lines from the scanner | High | Mitigated: #3216 for both forms; the hook ignores replace refs and grafts for its own lists too; specs for root commit, merge edit and replace ref |
| Tampering | The setup switches off a hook the person already has | High | Mitigated: it refuses on any other `core.hooksPath` at any scope and on an active hook in the common hooks directory, and writes nothing |
| Repudiation | A check that did not run looks like a pass | Medium | Mitigated: each skipped check prints NOT RUN with its reason; the scanner's "could not run" refuses the push with its own text |
| Information Disclosure | The scan output shows the secret | Medium | Mitigated: the scanner already runs with `--redact` |
| Denial of Service | No network, an old git or an unsupported platform refuses every push | Medium | Accepted Risk: a scan that did not happen is no pass; the README names the needs, and the person can turn the hook off |
| Elevation of Privilege | A checked-out branch of somebody else brings its own `.githooks/` and git runs it | Medium: nothing runs before a person opts in, the setup says so when they do, and the README says not to opt in on a clone where branches of others are checked out | Accepted Risk: this is how `core.hooksPath` with a path in the tree works, and the owner's issue names that path. Decision of 2026-12-25 in the campaign record; the pull request keeps it on the list for the owner |

## Dependency Blast-Radius
| Consumer | Class | Note | Verification |
|---|---|---|---|
| `.github/workflows/secret-scan.yml` and `scripts/push-recovered.ts` (two-argument form) | TRANSPARENT | same range and exit codes; only the four gaps give another result | executed: the cases of #3216 and of the four gaps with the real gitleaks |
| `scripts/install-hook.sh` with `core.hooksPath` set | BREAKING, wanted | exit 1 and no file when it names another directory; before, it reported a hook that git ignores | reasoned: a spec |
| claim pushes on an opted-in clone (`scripts/lib/claim-ref.ts` reads the output of `git push --porcelain`) | TRANSPARENT | the hook writes only to stderr; a claim commit with an empty tree is not scanned | reasoned: a spec reads stdout of a `--porcelain` push |
| worker and recovery pushes on an opted-in clone (`scripts/lib/recovered-push.ts`) | CHANGED, accepted | a second scan; unfinished work that fails the typecheck is refused as `push-failed` and stays local; the 120 s limit of `scripts/lib/git-network.ts` covers the checks too. The README says so | reasoned |
| a clone that did not opt in | TRANSPARENT | git does not read `.githooks/` | reasoned: git's own rule |

## Root cause
Not a bug fix. The choice that matters:

- **Chosen**: the scanner gets a second form, `--revs <revision>...`, and the hook passes exactly the commits the remote does not have. The scan covers a secret that a later commit deletes, and does not report old findings of an already published branch.
- **Chosen**: ask the remote what it has. **Rejected**: the remote-tracking refs. After `git remote set-url` they describe the old repository, and the whole history would go out unscanned.
- **Rejected**: the hook works out one base commit and calls the two-argument form. With several remotes or a merge there is no single base, so it scans too much or too little.
- **Rejected**: copy the hook to `.git/hooks`. It would run no file of a checked-out branch and would cover old branches, so it is the safer place. The owner's issue names `core.hooksPath`, so this stays a question for the owner, named in the pull request.

## Task Breakdown
- [ ] **Specs**: the hook against a real `git push` to a bare remote, the setup in each state, the new form of the scanner. — **AC**: secret detected, typecheck failure and clean push each have a case; the refused push leaves the remote ref unchanged.
- [ ] **Scripts**: the hook, the setup, the scanner form, the refusal of `install-hook.sh`, the line-ending rule. — **AC**: the specs pass with `sh`; `git ls-files -s .githooks/pre-push` shows mode 100755.
- [ ] **Docs**: the README section and the scanner header. — **AC**: opt-in, opt-out, needs and limits are there, and no repository or user is named.

## Execution Strategy & Stop Conditions
- If the two-argument form changes its result for any case of its present spec, stop.
- If a spec needs the network, change the spec: it stubs `curl` and the scanner binary.

## Sprint Contract
- A push with a secret in any new commit is refused, and the remote is unchanged.
- A push of the checked-out commit with a failing typecheck is refused.
- The setup is idempotent and never replaces or switches off what is there.
- Nothing runs without the opt-in.

## Plan Critic Results
| Lens | Severity | Finding | Resolution |
|---|---|---|---|
| implementation-readiness | blocker | The scan passes when git prints an error, because gitleaks then drops its findings | Fixed for both forms in #3216, which merges first |
| implementation-readiness | blocker | textconv stays on, so converted text is scanned | Fixed in #3216 |
| implementation-readiness | major | After `git remote set-url` the tracking refs count unpublished commits as published | The hook asks the push URL; a spec covers it |
| implementation-readiness | major | A merge with more than two parents is not scanned | Fixed in #3216 |
| implementation-readiness | nit | One download and scan for each ref | One scan for all tips |
| implementation-readiness | nit | Exit 1 of the scanner is not always a finding | The text says the scan did not pass and points to its output |
| implementation-readiness | nit | An uncommitted `.gitleaksignore` and a push from inside `.git` are silent gaps | The first is fixed in #3216; the second is named in the README |
| implementation-readiness | nit | A branch-dependent include that sets a hooks path is overridden | Named in the README |
| comprehension | major | Campaign pushes are not transparent | Own row in the blast radius, named in the README and the pull request |
| comprehension | major | The plan does not say how the hook behaves | The behaviour table above |
| reuse | nit | `withLinkedWorktree` and `runGit` are missing in the conventions | Added |
| comprehension | nit | The copies of the scanner do not come from `targets.ts` | The three paths are named |
