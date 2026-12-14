#!/usr/bin/env bash
# Fallback green-tree check for post-merge push runs when actions/cache misses across refs.
# Looks up a trusted merged PR whose merge_commit_sha matches HEAD_SHA, verifies its head
# commit has the exact same git tree as HEAD_TREE, and checks whether the latest completed
# non-cancelled github-actions check-run named CHECK_NAME succeeded.
#
# Inputs (env): GH_TOKEN, REPO, HEAD_SHA, HEAD_TREE, CHECK_NAME, optional GITHUB_OUTPUT.
# Fail-safe: any error or missing input logs to stderr, writes hit=false, and exits 0.
set -uo pipefail

emit() {
  local val="$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'hit=%s\n' "$val" >> "$GITHUB_OUTPUT"
  fi
  printf 'hit=%s\n' "$val"
}

fail_safe() {
  printf 'green-tree: %s; falling back to miss\n' "$1" >&2
  emit false
  exit 0
}

for var in GH_TOKEN REPO HEAD_SHA HEAD_TREE CHECK_NAME; do
  if [ -z "${!var:-}" ]; then
    fail_safe "missing required env var $var"
  fi
done

command -v gh >/dev/null 2>&1 || fail_safe "gh CLI not found"
command -v jq >/dev/null 2>&1 || fail_safe "jq not found"

if ! pulls_json=$(gh api "repos/$REPO/commits/$HEAD_SHA/pulls?per_page=10" 2>/dev/null); then
  fail_safe "failed to query pulls for $HEAD_SHA"
fi

if ! candidates=$(jq -r --arg repo "$REPO" --arg sha "$HEAD_SHA" '
  if type != "array" then error("expected JSON array") else . end
  | map(select(
      .merged_at != null
      and .merge_commit_sha == $sha
      and (.head.repo.full_name? == $repo)
      and (.base.repo.full_name? == $repo)
      and (.number? != null)
      and ((.head.sha? // "") != "")
    ))
  | .[]
  | "\(.number)\t\(.head.sha)"
' <<<"$pulls_json" 2>/dev/null); then
  fail_safe "malformed pulls response for $HEAD_SHA"
fi
candidates=${candidates//$'\r'/}

if [ -z "$candidates" ]; then
  printf 'green-tree: no trusted merged PR matched commit %s\n' "$HEAD_SHA" >&2
  emit false
  exit 0
fi

while IFS=$'\t' read -r pr_number pr_head_sha; do
  [ -n "$pr_number" ] && [ -n "$pr_head_sha" ] || continue

  if ! pr_tree=$(gh api "repos/$REPO/git/commits/$pr_head_sha" --jq '.tree.sha // empty' 2>/dev/null); then
    printf 'green-tree: failed to fetch git commit %s for PR #%s\n' "$pr_head_sha" "$pr_number" >&2
    continue
  fi
  pr_tree=${pr_tree//$'\r'/}

  if [ -z "$pr_tree" ] || [ "$pr_tree" != "$HEAD_TREE" ]; then
    printf 'green-tree: PR #%s (%s) tree %s != HEAD tree %s\n' "$pr_number" "$pr_head_sha" "${pr_tree:-<empty>}" "$HEAD_TREE" >&2
    continue
  fi

  if ! raw_runs=$(gh api --paginate "repos/$REPO/commits/$pr_head_sha/check-runs?per_page=100" --jq '.check_runs[]' 2>/dev/null); then
    printf 'green-tree: failed to query check-runs for PR #%s (%s)\n' "$pr_number" "$pr_head_sha" >&2
    continue
  fi

  if ! latest_conclusion=$(jq -s -r --arg check_name "$CHECK_NAME" '
    map(select(
      type == "object"
      and (.app.slug? == "github-actions")
      and (.name? == $check_name)
      and (.status? == "completed")
      and (.conclusion? != "cancelled")
    ))
    | sort_by([(.completed_at // ""), (.id // 0)])
    | last
    | .conclusion // empty
  ' <<<"$raw_runs" 2>/dev/null); then
    printf 'green-tree: malformed check-runs response for PR #%s (%s)\n' "$pr_number" "$pr_head_sha" >&2
    continue
  fi
  latest_conclusion=${latest_conclusion//$'\r'/}

  if [ "$latest_conclusion" = "success" ]; then
    printf "green-tree: hit via PR #%s (%s) check '%s' for tree %s\n" "$pr_number" "$pr_head_sha" "$CHECK_NAME" "$HEAD_TREE" >&2
    emit true
    exit 0
  fi
done <<<"$candidates"

emit false
exit 0
