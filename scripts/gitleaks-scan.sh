#!/bin/sh
# Secret scan of a PR's own range with a pinned, checksum-verified gitleaks.
# Usage: gitleaks-scan.sh <base-sha> <head-sha>
# Exit: 0 scanned and clean, 1 finding or allowlist file in range, 2 no merge-base / bad usage, 3 checksum mismatch,
# 4 git could not read every patch. Any other code is a tool that failed. Only 0 means that gitleaks read every changed line.
# Outside the scan: commit messages, UTF-16 text, and the paths the default ruleset of gitleaks allows (lockfiles, images, `.bin`).
set -eu
# Replace refs and grafts change what git log shows, not what is pushed. The graft path must not exist: git warns about any file there.
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null/none

VERSION=8.28.0
[ $# -eq 2 ] || { echo "usage: $0 <base-sha> <head-sha>" >&2; exit 2; }
BASE=$(git merge-base "$1" "$2" 2>/dev/null || true)
[ -n "$BASE" ] || { echo "no merge-base for $1 and $2" >&2; exit 2; }

RANGE="$BASE..$2"

# Runs "$@" on the commits of the range, with the options that make git print what each kind of commit changes. A merge shows
# only what differs from git's own merge of its parents, not what it brings in; git has no such view for three or more parents.
for_each_kind() {
  "$@" --no-merges --root --no-relative --no-renames
  [ -z "$(git rev-list -n 1 --min-parents=2 --max-parents=2 "$RANGE")" ] || "$@" --min-parents=2 --max-parents=2 --remerge-diff --no-relative --no-renames
  [ -z "$(git rev-list -n 1 --min-parents=3 "$RANGE")" ] || "$@" --min-parents=3 --diff-merges=separate --no-relative --no-renames
}

# Allowlist files the scanner would read from the PR tree. Any commit in the range touching one fails,
# so an add-then-remove across commits is caught too.
refuse_allowlist() {
  FILES=$(git log --name-only --format= "$@" "$RANGE") || exit 4
  if printf '%s\n' "$FILES" | grep -qE '(^|/)\.gitleaks(ignore|\.toml)$'; then
    echo "refused: the range adds or modifies .gitleaksignore or .gitleaks.toml" >&2
    exit 1
  fi
}
for_each_kind refuse_allowlist

# Pinned per platform: GitHub-hosted Linux and the Mac mini pool (macOS ARM64). Checksums are from
# gitleaks_${VERSION}_checksums.txt.
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    PLATFORM=linux_x64
    SHA256=a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb ;;
  Darwin-arm64)
    PLATFORM=darwin_arm64
    SHA256=d942f3ad147250c9edbaab3fed9e482f98d3b59ba10ae97b8d75647e3ade492c ;;
  *) echo "unsupported platform: $(uname -s)-$(uname -m)" >&2; exit 2 ;;
esac
ARCHIVE="gitleaks_${VERSION}_${PLATFORM}.tar.gz"
URL="https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${ARCHIVE}"

DIR=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/gitleaks.XXXXXX")
trap 'rm -rf "$DIR"' EXIT
curl -fsSL -o "$DIR/$ARCHIVE" "$URL"
if command -v sha256sum >/dev/null 2>&1; then SUM=$(sha256sum "$DIR/$ARCHIVE"); else SUM=$(shasum -a 256 "$DIR/$ARCHIVE"); fi
[ "${SUM%% *}" = "$SHA256" ] || { echo "gitleaks checksum mismatch: got ${SUM%% *} want $SHA256 ($PLATFORM, $(uname -sm))" >&2; exit 3; }
tar -xzf "$DIR/$ARCHIVE" -C "$DIR" gitleaks

# Ruleset, ignore file and inline allow comments never come from the PR tree.
printf '[extend]\nuseDefault = true\n' > "$DIR/config.toml"
mkdir "$DIR/noignore"

# gitleaks scans the patches git prints, so a line git leaves out is never scanned: a colored one, a binary or `-diff` file,
# the input of a textconv or external diff command, the content of a renamed file. When git prints an error, gitleaks drops its findings and exits 0; so
# git first reads every patch without it. Both run in the git directory: gitleaks honors a .gitleaksignore, committed or not, in the
# directory it scans, and git reads .gitattributes from the work tree.
REPO=$(git rev-parse --absolute-git-dir)
scan() {
  LOG="--pretty=medium --no-color --text --no-textconv --no-ext-diff $* $RANGE"
  if ! git -C "$REPO" log -p -U0 $LOG >/dev/null 2>"$DIR/git-errors" || [ -s "$DIR/git-errors" ]; then
    echo "git could not read every patch, so nothing was verified:" >&2
    cat "$DIR/git-errors" >&2
    exit 4
  fi
  "$DIR/gitleaks" git --redact --no-banner --ignore-gitleaks-allow \
    --config "$DIR/config.toml" --gitleaks-ignore-path "$DIR/noignore" \
    --log-opts="$LOG" "$REPO"
}
for_each_kind scan
