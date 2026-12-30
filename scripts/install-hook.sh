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
bun run build

# Keep aligned with GENERATED_BUILD_PATHS (scripts/lib/build/paths.ts) plus
# templates/status-dashboard/index.html (syncStatusDashboardTemplate in scripts/build.ts).
BUILD_PATHS=(
  agents/
  rules/
  skills/
  references/
  .cursor/
  .claude/agents/
  .claude/rules/
  .claude/skills/blackhole/
  .claude/skills/shadcn/
  .claude/hooks/
  .claude/workflows/
  .claude-plugin/
  plugins/blackhole/
  plugins/blackhole-claude/
  .agents/build/
  .gemini-plugin/
  SKILL.md
  workflows/campaign-chains.js
  templates/status-dashboard/index.html
)

for d in src/skills/*/; do
  [ -d "$d" ] || continue
  d="${d%/}"
  BUILD_PATHS+=(".claude/skills/${d##*/}/")
done

existing=()
for p in "${BUILD_PATHS[@]}"; do
  if [ -e "$p" ] || [ -L "$p" ]; then
    existing+=("$p")
  else
    tracked="$(git ls-files -- "$p")"
    if [ -n "$tracked" ]; then
      existing+=("$p")
    fi
  fi
done

if (( ${#existing[@]} > 0 )); then
  git add -A -- "${existing[@]}"
fi
EOF

chmod +x "$HOOK"
echo "Installed pre-commit hook at $HOOK"
