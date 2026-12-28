#!/usr/bin/env bash
# Consumer-repo wrapper for ADR-021 D3 review promotion (issue #687).
# Invoke from a consumer worktree; resolves the vendored blackhole plugin root.
set -euo pipefail

CALLER_PWD="$PWD"

PLUGIN_ROOT="${BLACKHOLE_PLUGIN_ROOT:-}"
if [[ -z "${PLUGIN_ROOT}" ]]; then
  if [[ -d vendor/blackhole ]]; then
    PLUGIN_ROOT="$(cd vendor/blackhole && pwd)"
  elif [[ -d node_modules/blackhole ]]; then
    PLUGIN_ROOT="$(cd node_modules/blackhole && pwd)"
  else
    echo "blackhole-promote-review: set BLACKHOLE_PLUGIN_ROOT or vendor/blackhole" >&2
    exit 2
  fi
fi

# Rebase relative paths against CALLER_PWD before bun run --cwd shifts cwd into PLUGIN_ROOT.
resolve_path() {
  local value="$1"
  case "${value}" in
    ""|/*|[A-Za-z]:[/\\]*|'\\'*)
      printf '%s' "${value}"
      ;;
    *)
      printf '%s/%s' "${CALLER_PWD%/}" "${value}"
      ;;
  esac
}

ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --)
      ARGS+=("$@")
      break
      ;;
    --ledger|--out-dir)
      ARGS+=("$1")
      if [[ $# -ge 2 && "$2" != --* ]]; then
        ARGS+=("$(resolve_path "$2")")
        shift 2
      else
        shift
      fi
      ;;
    --ledger=*)
      ARGS+=("--ledger" "$(resolve_path "${1#--ledger=}")")
      shift
      ;;
    --out-dir=*)
      ARGS+=("--out-dir" "$(resolve_path "${1#--out-dir=}")")
      shift
      ;;
    *)
      ARGS+=("$1")
      shift
      ;;
  esac
done

if [[ ${#ARGS[@]} -gt 0 ]]; then
  exec bun run --cwd "${PLUGIN_ROOT}" scripts/promote-review-artifact.ts "${ARGS[@]}"
else
  exec bun run --cwd "${PLUGIN_ROOT}" scripts/promote-review-artifact.ts
fi
