#!/bin/sh
# Opts this clone, with every worktree of it, in to .githooks. Writes one local config key, or nothing.
# Exit: 0 set or already set, 1 refused.
set -eu
die() { echo "setup-git-hooks: refused, nothing changed: $*" >&2; exit 1; }
top=$(git rev-parse --show-toplevel) || die "run this inside a work tree"
[ -x "$top/.githooks/pre-push" ] || die "no executable .githooks/pre-push in $top"
rc=0
current=$(git config --get core.hooksPath) || rc=$?
case $rc in
  0) [ "$current" = .githooks ] || die "core.hooksPath is already set: $(git config --show-scope --show-origin --get core.hooksPath)"
     echo "core.hooksPath is already .githooks"
     exit 0 ;;
  1) ;;
  *) die "git config failed (exit $rc)" ;;
esac
# Not `--git-path hooks`, which follows core.hooksPath.
for hook in "$(git rev-parse --path-format=absolute --git-common-dir)"/hooks/*; do
  case $hook in *.sample) continue ;; esac
  if [ -f "$hook" ] && [ -x "$hook" ]; then die "$hook is active and would stop running"; fi
done
git config --local core.hooksPath .githooks
echo "core.hooksPath set to .githooks for this clone and all its worktrees. Undo: git config --local --unset core.hooksPath"
echo "Git runs whatever .githooks/ the checked-out branch holds, and a checkout without .githooks/pre-push pushes UNCHECKED."
