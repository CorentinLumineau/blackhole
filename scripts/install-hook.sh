#!/usr/bin/env bash
# Install git pre-commit hook to run build and stage compiled outputs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# A copy without a repository of its own would resolve to the repository around it and overwrite that one's hook.
if ! [[ "$(git -C "$ROOT" rev-parse --show-toplevel)" -ef "$ROOT" ]]; then
  echo "install-hook: refused: $ROOT is not the top level of a git repository" >&2
  exit 1
fi
COMMON_HOOKS="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)/hooks"
HOOK="$COMMON_HOOKS/pre-commit"

if git -C "$ROOT" config --get core.hooksPath >/dev/null; then
  RESOLVED_HOOKS="$(git -C "$ROOT" rev-parse --path-format=absolute --git-path hooks 2>/dev/null || true)"
  if ! [[ "$RESOLVED_HOOKS" -ef "$COMMON_HOOKS" || ( -n "$RESOLVED_HOOKS" && "${RESOLVED_HOOKS%/}" == "${COMMON_HOOKS%/}" ) ]]; then
    echo "install-hook: refused: core.hooksPath is set to another directory, so git would ignore $HOOK" >&2
    exit 1
  fi
fi

mkdir -p "$COMMON_HOOKS"

cat > "$HOOK" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail

if ! command -v bun >/dev/null 2>&1; then
  echo "pre-commit: bun not found; skipping blackhole build"
  exit 0
fi

cd "$(git rev-parse --show-toplevel)"

# Refuse partial commits that use a temporary index (e.g. `git commit -- <file>` sets
# GIT_INDEX_FILE to `<git-dir>/next-index-<pid>.lock`). Staging build outputs into a
# temporary index leaves the real index out of sync (`MM`). `git commit -a` and
# `git commit -i -- <file>` use `<git-dir>/index.lock`, which git commits to `<git-dir>/index`.
REAL_INDEX="$(git rev-parse --path-format=absolute --git-dir)/index"
if [ -n "${GIT_INDEX_FILE:-}" ]; then
  INDEX_ABS="$GIT_INDEX_FILE"
  case "$INDEX_ABS" in
    /*) ;;
    *) INDEX_ABS="$PWD/$INDEX_ABS" ;;
  esac
  if ! [ "$INDEX_ABS" -ef "$REAL_INDEX" ] \
     && ! [ "$INDEX_ABS" -ef "${REAL_INDEX}.lock" ] \
     && [ "$INDEX_ABS" != "$REAL_INDEX" ] \
     && [ "$INDEX_ABS" != "${REAL_INDEX}.lock" ]; then
    echo "pre-commit: refused: partial commit uses a temporary index ($GIT_INDEX_FILE); stage files with 'git add' and run 'git commit' without path arguments" >&2
    exit 1
  fi
fi

# Refuse when build inputs have unstaged or untracked changes, so build output generated
# from unstaged edits is never staged and committed without the source change.
BUILD_INPUTS=(
  src/
  scripts/
  templates/
  ':(exclude)templates/status-dashboard/index.html'
  vendor/
  schemas/
  workflows/
  ':(exclude)workflows/campaign-chains.js'
  .github/rules/
  package.json
)
UNSTAGED_INPUTS="$(
  {
    git diff --name-only -- "${BUILD_INPUTS[@]}"
    git ls-files -o --exclude-standard -- "${BUILD_INPUTS[@]}"
  } | sort -u
)"
if [ -n "$UNSTAGED_INPUTS" ]; then
  echo "pre-commit: refused: unstaged changes in build inputs would be compiled into committed outputs:" >&2
  while IFS= read -r f; do
    [ -n "$f" ] && printf '  %s\n' "$f" >&2
  done <<< "$UNSTAGED_INPUTS"
  echo "Stage or stash these files before committing." >&2
  exit 1
fi

bun run build

# Read generated paths from scripts/lib/build/paths.ts (single source of truth),
# plus templates/status-dashboard/index.html (syncStatusDashboardTemplate in scripts/build.ts).
GENERATED_LIST="$(
  bun -e "import { GENERATED_BUILD_PATHS } from './scripts/lib/build/paths.ts'; for (const p of GENERATED_BUILD_PATHS) console.log(p);"
)"
BUILD_PATHS=()
while IFS= read -r p; do
  [ -n "$p" ] && BUILD_PATHS+=("$p")
done <<< "$GENERATED_LIST"
BUILD_PATHS+=("templates/status-dashboard/index.html")

tracked_paths=()
disk_paths=()
for p in "${BUILD_PATHS[@]}"; do
  if [ -n "$(git ls-files -- "$p")" ]; then
    tracked_paths+=("$p")
  fi
  if [ -e "$p" ] || [ -L "$p" ]; then
    disk_paths+=("$p")
  fi
done

# Stage updates/deletions of tracked generated files (works even when a user's
# core.excludesFile ignores e.g. `.claude/`), then stage new non-ignored files.
if (( ${#tracked_paths[@]} > 0 )); then
  git add -u -- "${tracked_paths[@]}"
fi

if (( ${#disk_paths[@]} > 0 )); then
  untracked=()
  while IFS= read -r -d '' f; do
    untracked+=("$f")
  done < <(git ls-files -o --exclude-standard -z -- "${disk_paths[@]}")
  if (( ${#untracked[@]} > 0 )); then
    git add -- "${untracked[@]}"
  fi
fi
EOF

chmod +x "$HOOK"
echo "Installed pre-commit hook at $HOOK"
