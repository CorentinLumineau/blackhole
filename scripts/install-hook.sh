#!/usr/bin/env bash
# Install git pre-commit hook to run build and stage compiled outputs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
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

bun run build
git add -A agents/ rules/ skills/ references/ .cursor/ .claude/ .claude-plugin/ SKILL.md marketplace.json .agents/rules/ .agents/agents/ .agents/skills/blackhole/ .gemini-plugin/ 2>/dev/null || true
EOF

chmod +x "$HOOK"
echo "Installed pre-commit hook at $HOOK"
