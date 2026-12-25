---
type: plan
summary: "The secret scan reads what git log leaves out by default, and refuses a range git could not read"
status: archived
outcome: implemented
review_trigger: "on issue-close #3216"
created: 2026-12-25
last_updated: 2026-12-25
issue: "#3216"
track: quick
supersedes_adr: null
---

# Plan - Issue #3216

## Objective
`scripts/gitleaks-scan.sh` exits 0 only when gitleaks read every changed line of the range. The exit codes for a clean range, a finding, an allowlist file and an unknown base stay as they are.

## Touch-Paths
- `scripts/gitleaks-scan.sh`
- `scripts/gitleaks-scan.test.ts`
- plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
None outside the script: its header is the one place that lists the exit codes. `recovery-protocol.md` names the scan and an open list of reasons; `pushRecovered` already turns every code other than 0 and 1 into `scan-failed`.

Threat screen: the change touches no login or permission, no user data and no endpoint, so it stays on this track. The security review of the pull request covers the scan itself.

## Root cause
gitleaks scans the text of `git log -p`, not the files. What git leaves out of that text is not scanned, and gitleaks still says "no leaks found". It also drops its findings when git prints an error. The script passed a plain range and trusted exit 0.

Three reviews each found one more way to lose a line, so the plan was redone around two rules instead of a list of cases: exit 0 needs proof that every git read ended without an error, and every option that changes the text git prints is fixed on the command line.

- **Chosen**: pass the options that make git print every changed line (`--pretty=medium --no-color --src-prefix=a/ --dst-prefix=b/ --text --no-textconv --no-ext-diff --no-renames --no-show-signature`), read merges in their own passes, show root commits and all directories, and ignore replace refs and grafts.
- **Proof of the read**: gitleaks calls a wrapper around git, which leaves a marker only when git ended with exit 0 and an empty stderr. Without the marker the scan exits 4, whatever gitleaks said. The check for merge commits exits 4 too when git fails.
- **Rejected**: a first read by git alone, before gitleaks reads again. It says nothing about the second read, which can be killed on its own.
- **Rejected**: run git without the settings of the user. `safe.directory` lives there, so git would refuse some clones.
- **Renames**: a rename is read as a new file. Git prints no content for one, so a secret could leave a path that the ruleset allows and stay unseen. Above its limit git also gives up the search for renames and says so on stderr, which would refuse a clean range. The price: a move of a published file that holds a secret is reported.
- **Directory**: git and gitleaks run in the git directory. There a `.gitleaksignore` of the work tree is not read, committed or not, and neither is a `.gitattributes`.
- **Merges**: `--remerge-diff` shows only what differs from git's own merge of two parents, so a merge of the base does not bring the base's history into the scan. Git has no such view for three or more parents; those are compared with each parent, which can only find more.
- **Rejected**: scan the files of the head instead. A secret that was added and removed inside the range is still published.
- **Rejected**: one pass with `--diff-merges=separate` for every merge. Each merge of the base would report what the base already holds.
- **Rejected**: read gitleaks' own output for "ERR" or for the number of commits. The text is not a contract, and the number is right in most of the cases above.

## Task Breakdown
- [ ] **Scanner**: the options, the three kinds of commit, the allowlist check on the same three kinds, the wrapper, exit 4. — **AC**: every case of the issue and of its comment is found or refused with the pinned binary; the four existing results are unchanged.
- [ ] **Specs**: offline, with a stand-in for gitleaks that searches the text git prints for the options it was given. — **AC**: each hidden case has a spec that fails with the old script; no spec opens the network.
