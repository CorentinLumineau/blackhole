#!/usr/bin/env bash
# PR lint: mechanical checks that used to be review prose (chef-review
# V-GIT-01, V-STACK-01, V-STACK-02, V-MIGRATE-01). Needs: gh, jq, bun, a full-history checkout, GH_TOKEN, REPO, PR_NUMBER.
# Optional: READY_LABEL (closing issues must carry it), READY_CLAIM_PREFIX (a label starting with it
# also counts as ready, e.g. the campaign claim label 'in-progress:'), MIGRATION_PATHS (regex),
# NEON_SECRETS_PRESENT ("true"/"false"), REVIEW_TRACE_FAIL_FROM (YYYY-MM-DD, UTC), REVIEW_TRACE_TODAY (test override).
set -euo pipefail
fail=0
err() { echo "::error::$*"; fail=1; }
warn() { echo "::warning::$*"; }
REVIEW_PENDING_LABEL=review:pending

run_tmp=$(mktemp -d)
trap 'rm -rf "$run_tmp"' EXIT
issue_cache_dir="$run_tmp/issues"
mkdir -p "$issue_cache_dir"

fetch_issue_json() {
  local n="$1"
  local cache_file="$issue_cache_dir/$n.json"
  if [ ! -f "$cache_file" ]; then
    local tmp_file="$cache_file.tmp"
    if ! gh api "repos/$REPO/issues/$n" >"$tmp_file"; then
      rm -f "$tmp_file"
      return 1
    fi
    mv "$tmp_file" "$cache_file"
  fi
}

pr=$(gh api "repos/$REPO/pulls/$PR_NUMBER")
body=$(jq -r '.body // ""' <<<"$pr")
base=$(jq -r '.base.ref' <<<"$pr")
default_branch=$(gh api "repos/$REPO" -q .default_branch)

# All changed files, paginated (REST, 100 per page, up to GitHub's 3000-file cap).
file_rows=$(gh api --paginate "repos/$REPO/pulls/$PR_NUMBER/files?per_page=100" -q '.[] | "\(.status)\t\(.filename)"')
files=$(cut -f2- <<<"$file_rows")

# Issues the body closes. GitHub resolves a closing keyword only on a PR targeting the default
# branch, so a stacked PR has none and links with 'Part of #N'. Guard against preceding hyphens
# and word chars (portable POSIX ERE) so `issue-close #N` or `pre-closes #N` is not counted.
closing_issues=""
if [ "$base" = "$default_branch" ]; then
  closing_issues=$(grep -oiE '(^|[^A-Za-z0-9_-])(close[sd]?|fix(es|ed)?|resolve[sd]?):? +#[0-9]+' <<<"$body" | grep -oE '[0-9]+$' | sort -un | paste -sd' ' - || true)
fi

# V-GIT-01: an English closing keyword GitHub resolves, or a reference marker to an OPEN issue.
closing=$(wc -w <<<"$closing_issues" | tr -d ' ')
if [ "$closing" -gt 0 ]; then
  if [ -n "${READY_LABEL:-}" ]; then
    not_ready=""
    for n in $closing_issues; do
      fetch_issue_json "$n"
      labels=$(jq -r '[.labels[]?.name] | join("\n")' "$issue_cache_dir/$n.json")
      grep -qxF "$READY_LABEL" <<<"$labels" && continue
      [ -n "${READY_CLAIM_PREFIX:-}" ] && awk -v p="$READY_CLAIM_PREFIX" 'index($0, p) == 1 { found = 1 } END { exit !found }' <<<"$labels" && continue
      not_ready="$not_ready #$n"
    done
    accepted="'$READY_LABEL' label"
    [ -z "${READY_CLAIM_PREFIX:-}" ] || accepted="$accepted or a '${READY_CLAIM_PREFIX}*' claim label"
    [ -z "$not_ready" ] || err "V-GIT-01: closing issue(s)$not_ready lack the $accepted."
  fi
else
  ref=$(grep -oiE '(part of|related to|follows|follow-up to) +#[0-9]+' <<<"$body" | grep -oE '[0-9]+' | head -n1 || true)
  if [ -z "$ref" ]; then
    err "V-GIT-01: no issue link. Use 'Closes #N' (English; 'Ferme #N' is not resolved by GitHub) or 'Part of #N' / 'Related to #N' for an open issue."
  else
    state=$(gh issue view "$ref" -R "$REPO" --json state -q .state 2>/dev/null || echo MISSING)
    [ "$state" = "OPEN" ] || err "V-GIT-01: 'Part of/Related to #$ref' must point to an OPEN issue (got $state)."
  fi
fi
# V-GIT-01: a group PR closes exactly the issues its commits name (one commit per issue). Only a
# body closing two or more issues is a group PR; every other PR skips the commit read.
if [ "$closing" -gt 1 ]; then
  commits_file="$run_tmp/commits"
  gh api --paginate "repos/$REPO/pulls/$PR_NUMBER/commits?per_page=100" -q '.[].commit.message' >"$commits_file"
  if ! mismatch=$(bun run scripts/lib/group-closes.ts --closes "$closing_issues" --commits-file "$commits_file" 2>&1); then
    err "V-GIT-01: $mismatch"
  fi
fi
# Weak references never count as a link (chef-review: WARN for the reviewer).
if grep -qiE '\brefs? +#[0-9]+' <<<"$body"; then warn "V-GIT-01: 'Refs #N' is not an issue link; use Closes/Part of."; fi
if [ "$closing" -eq 0 ] && sed -E 's/(closes|fixes|resolves|part of|related to|follows|follow-up to|refs?) +#[0-9]+//Ig' <<<"$body" | grep -qE '(^|[[:space:](])#[0-9]+'; then
  warn "V-GIT-01: bare or parenthetical '#N' found; it is not an issue link."
fi

# Golden: a PR that changes a scenario golden names each changed scenario id and why (ADR-053 D1).
golden_tmp="$run_tmp/golden"
mkdir -p "$golden_tmp"
printf '%s\n' "$files" >"$golden_tmp/files"
printf '%s\n' "$body" >"$golden_tmp/body"
if ! golden_missing=$(bun run scripts/lib/e2e/golden.ts --files-file "$golden_tmp/files" --body-file "$golden_tmp/body" 2>&1); then
  while IFS= read -r l; do [ -z "$l" ] || err "Golden: $l"; done <<<"$golden_missing"
fi

# Review trace: a PR adds the review document of an issue it links, or its body says why not. Release and dependency PRs
# are exempt by branch name, not by a bot author: coding agents open PRs as bots too. The document is promoted only once the review is done and CI is green
# (gate-modules/11-promote-review-artifact.md), so a PR that still waits for its review ('review:pending', which the lane claim puts on it)
# only gets a warning: a failing check would hold back the push that adds the document. Any other PR fails from REVIEW_TRACE_FAIL_FROM
# (YYYY-MM-DD, default 2026-12-30, UTC; REVIEW_TRACE_TODAY overrides the date, for tests) and is warned before it. The run for 'opened' only warns:
# the lane claim adds the label with GITHUB_TOKEN right after, which fires no 'labeled' run (PR_EVENT_ACTION is the event's action).
review_fail_from=${REVIEW_TRACE_FAIL_FROM:-}
[[ $review_fail_from =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || review_fail_from=2026-12-30
if ! jq -r '.head.ref // ""' <<<"$pr" | grep -qE '^(renovate|dependabot)/|(^|/)release[-/]v?[0-9]'; then
  review_tmp="$run_tmp/review"
  mkdir -p "$review_tmp"
  # A deleted document is no trace.
  awk '!/^removed\t/ { sub(/^[^\t]*\t/, ""); print }' <<<"$file_rows" >"$review_tmp/files"
  printf '%s\n' "$body" >"$review_tmp/body"
  : >"$review_tmp/issues"
  for n in ${closing_issues:-${ref:-}}; do
    if fetch_issue_json "$n" 2>/dev/null && title=$(jq -er '.title | select(type == "string" and length > 0)' "$issue_cache_dir/$n.json" 2>/dev/null); then
      printf '%s\t%s\n' "$n" "$title" >>"$review_tmp/issues"
    else
      warn "Review trace: could not read the title of #$n, so its review document was not looked for."
    fi
  done
  if ! untraced=$(bun run scripts/lib/review-trace.ts --files-file "$review_tmp/files" --body-file "$review_tmp/body" --issues-file "$review_tmp/issues" 2>&1); then
    if jq -r '.labels[]?.name' <<<"$pr" | grep -qxF "$REVIEW_PENDING_LABEL"; then
      warn "Review trace: $untraced. Waiting for the review ('$REVIEW_PENDING_LABEL'): this fails once the label is taken off, which is done after the document is pushed."
    elif [ "${PR_EVENT_ACTION:-}" = opened ] || [[ "${REVIEW_TRACE_TODAY:-$(date -u +%F)}" < "$review_fail_from" ]]; then
      warn "Review trace: $untraced. This fails from $review_fail_from, once the PR is past its review."
    else
      err "Review trace: $untraced"
    fi
  fi
fi

# Hook-verdict: a PR that changes the sensitive-filename patterns or the hook corpus replays the corpus at the
# base and at head; a changed verdict needs a 'Hook-verdict: <record-id> <old>-><new> - <reason>' body line (ADR-053 D4).
if grep -qE '^(templates/hooks/pretooluse/patterns/file-patterns\.json|e2e/hook-corpus/)' <<<"$files"; then
  hook_body="$run_tmp/hook_body"
  printf '%s\n' "$body" >"$hook_body"
  if ! hook_out=$(bun run scripts/e2e-hook-replay.ts --base-ref "origin/$base" --pr-body-file "$hook_body" 2>&1); then
    while IFS= read -r l; do [ -z "$l" ] || err "Hook-verdict: $l"; done <<<"$hook_out"
  fi
fi

# V-STACK-01: base must be the default branch, or the head of a still-open PR (a live stack).
if [ "$base" != "$default_branch" ]; then
  open_parent=$(gh api "repos/$REPO/pulls?state=open&head=${REPO%%/*}:$base&per_page=1" -q 'length')
  [ "$open_parent" -gt 0 ] || err "V-STACK-01: base '$base' is not $default_branch and no open PR has it as head. Retarget to $default_branch."
fi

# V-STACK-02: a PR that overlaps another open PR must be stacked on it (exit 1 refuse, 3 could not check).
if ! bun run scripts/stack-check.ts --pr "$PR_NUMBER" --repo-slug "$REPO" --repo-root "$PWD"; then
  err "V-STACK-02: stack-check refused or could not run for PR #$PR_NUMBER (output above)."
fi

# V-MIGRATE-01: a migration PR needs the deploy secrets present (presence only, never values).
if [ -n "${MIGRATION_PATHS:-}" ] && grep -qE "$MIGRATION_PATHS" <<<"$files"; then
  [ "${NEON_SECRETS_PRESENT:-false}" = "true" ] || err "V-MIGRATE-01: migration changed but NEON_API_KEY / NEON_PROJECT_ID / NEON_PROD_BRANCH_ID are not all set as repo secrets."
fi

# V-E2E-01: the e2e coverage baseline may only shrink. A 404 on the base ref (only true for the PR that
# adds the baseline) means no comparison; any other failure, or an empty body, is an error.
# The base side is read at the commit this checkout forked from, not the base branch's live tip: a checkout
# that predates a shrink on the base branch (a re-run reuses the event's merge commit) would otherwise be
# blamed for entries it never added. Without a remote-tracking base branch it falls back to the branch name.
if ! baseline_ref=$(git merge-base HEAD "origin/$base" 2>/dev/null); then
  warn "V-E2E-01: no merge-base with origin/$base; reading the base baseline at the branch tip"
  baseline_ref=$base
fi
if base_out=$(gh api -H "Accept: application/vnd.github.raw+json" "repos/$REPO/contents/e2e/coverage-baseline.json?ref=$baseline_ref" 2>&1); then
  if [ -z "$base_out" ]; then
    err "V-E2E-01: could not read the base baseline: empty response"
  else
    base_baseline="$run_tmp/base_baseline"
    printf '%s' "$base_out" >"$base_baseline"
    if ! grown=$(bun run scripts/e2e-inventory.ts --baseline-growth "$base_baseline" 2>&1); then err "V-E2E-01: $grown"; fi
  fi
elif ! grep -q 'HTTP 404' <<<"$base_out"; then
  err "V-E2E-01: could not read the base baseline: $base_out"
fi

# A baseline or exemption list that this PR adds must start empty.
if ! seeded=$(bun run scripts/lib/baseline-launch.ts --base "$baseline_ref" 2>&1); then
  while IFS= read -r l; do [ -z "$l" ] || err "Baseline: $l"; done <<<"${seeded:-baseline-launch.ts failed without a message}"
fi

[ "$fail" -eq 0 ] && echo "pr-lint: OK"
exit "$fail"
