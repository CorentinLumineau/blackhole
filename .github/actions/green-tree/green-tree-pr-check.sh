#!/usr/bin/env bash
# Fallback green-tree check for post-merge push runs when actions/cache misses across refs.
# Looks up a trusted merged PR whose merge_commit_sha matches HEAD_SHA, verifies its head
# commit has the exact same git tree as HEAD_TREE, and checks whether the latest completed
# non-cancelled github-actions check-run named CHECK_NAME succeeded.
#
# The check-run must belong to a workflow run of the same workflow file as the caller
# (WORKFLOW_REF, i.e. github.workflow_ref): check names are not unique across workflows, so a
# same-named job in another workflow must never validate the skip. The binding goes
# check-run.check_suite.id -> workflow run (check_suite_id) -> workflow run path.
#
# Inputs (env): GH_TOKEN, REPO, HEAD_SHA, HEAD_TREE, CHECK_NAME, WORKFLOW_REF, optional GITHUB_OUTPUT.
# Fail-safe: any error or missing input (including a missing gh or jq, e.g. on the self-hosted
# macmini runner) logs to stderr, writes hit=false, and exits 0, so the caller runs the full job.
# An API answer reaches jq through a pipe, never a here-string: Git Bash writes a here-string before
# it starts the reader, so one just over the pipe buffer can fail to return.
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

for var in GH_TOKEN REPO HEAD_SHA HEAD_TREE CHECK_NAME WORKFLOW_REF; do
  if [ -z "${!var:-}" ]; then
    fail_safe "missing required env var $var"
  fi
done

command -v gh >/dev/null 2>&1 || fail_safe "gh CLI not found"
command -v jq >/dev/null 2>&1 || fail_safe "jq not found"

# github.workflow_ref is "<owner>/<repo>/.github/workflows/<file>@<ref>"; keep only the path.
case "$WORKFLOW_REF" in
  "$REPO/.github/workflows/"?*@?*) ;;
  *) fail_safe "WORKFLOW_REF '$WORKFLOW_REF' is not a workflow of $REPO" ;;
esac
workflow_path=${WORKFLOW_REF#"$REPO/"}
workflow_path=${workflow_path%%@*}

# Paginated: a merge commit is normally associated with one PR, but never trust a page cap to
# have included the matching one.
if ! pulls_raw=$(gh api --paginate "repos/$REPO/commits/$HEAD_SHA/pulls?per_page=100" --jq '.[]' 2>/dev/null); then
  fail_safe "failed to query pulls for $HEAD_SHA"
fi

if ! candidates=$(printf '%s\n' "$pulls_raw" | jq -s -r --arg repo "$REPO" --arg sha "$HEAD_SHA" '
  if all(.[]; type == "object") then . else error("expected PR objects") end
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
' 2>/dev/null); then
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

  if ! raw_wf_runs=$(gh api --paginate "repos/$REPO/actions/runs?head_sha=$pr_head_sha&per_page=100" --jq '.workflow_runs[]' 2>/dev/null); then
    printf 'green-tree: failed to query workflow runs for PR #%s (%s)\n' "$pr_number" "$pr_head_sha" >&2
    continue
  fi

  if ! suite_ids=$(printf '%s\n' "$raw_wf_runs" | jq -s -c --arg repo "$REPO" --arg path "$workflow_path" '
    map(select(
      type == "object"
      and (.path? == $path)
      and (.repository.full_name? == $repo)
      and (.check_suite_id? != null)
    ) | .check_suite_id)
  ' 2>/dev/null); then
    printf 'green-tree: malformed workflow runs response for PR #%s (%s)\n' "$pr_number" "$pr_head_sha" >&2
    continue
  fi
  suite_ids=${suite_ids//$'\r'/}

  if [ -z "$suite_ids" ] || [ "$suite_ids" = "[]" ]; then
    printf "green-tree: no '%s' workflow run for PR #%s (%s)\n" "$workflow_path" "$pr_number" "$pr_head_sha" >&2
    continue
  fi

  if ! raw_runs=$(gh api --paginate "repos/$REPO/commits/$pr_head_sha/check-runs?per_page=100" --jq '.check_runs[]' 2>/dev/null); then
    printf 'green-tree: failed to query check-runs for PR #%s (%s)\n' "$pr_number" "$pr_head_sha" >&2
    continue
  fi

  if ! latest_conclusion=$(printf '%s\n' "$raw_runs" | jq -s -r --arg check_name "$CHECK_NAME" --argjson suites "$suite_ids" '
    map(select(
      type == "object"
      and (.app.slug? == "github-actions")
      and ((.check_suite.id? // null) as $sid | $sid != null and any($suites[]; . == $sid))
      and (.name? == $check_name)
      and (.status? == "completed")
      and (.conclusion? != "cancelled")
    ))
    | sort_by([(.completed_at // ""), (.id // 0)])
    | last
    | .conclusion // empty
  ' 2>/dev/null); then
    printf 'green-tree: malformed check-runs response for PR #%s (%s)\n' "$pr_number" "$pr_head_sha" >&2
    continue
  fi
  latest_conclusion=${latest_conclusion//$'\r'/}

  if [ "$latest_conclusion" = "success" ]; then
    printf "green-tree: hit via PR #%s (%s) check '%s' of %s for tree %s\n" "$pr_number" "$pr_head_sha" "$CHECK_NAME" "$workflow_path" "$HEAD_TREE" >&2
    emit true
    exit 0
  fi
done <<<"$candidates"

emit false
exit 0
