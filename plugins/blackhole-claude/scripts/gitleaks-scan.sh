#!/bin/sh
# Secret scan with a pinned, checksum-verified gitleaks.
# Usage: gitleaks-scan.sh <base-sha> <head-sha>     a PR's own range
#        gitleaks-scan.sh --revs <revision>...      the commits `git log <revision>...` lists, such as `<tip> --not <old>...`
# Exit: 0 scanned and clean, 1 finding or allowlist file in range, 2 no merge-base / bad usage, 3 checksum mismatch,
# 4 git could not read every patch. Any other code is a tool that failed. Only 0 means that gitleaks read every changed line.
# Outside the scan: commit messages, UTF-16 text, and the paths the default ruleset of gitleaks allows (lockfiles, images, `.bin`),
# also when a merge moves such a file to another path.
set -eu
# Replace refs and grafts change what git log shows, not what is pushed. The graft path must not exist: git warns about any file there.
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null/none

VERSION=8.28.0
if [ "${1:-}" = --revs ] && [ $# -ge 2 ]; then
  shift
  RANGE=$*
else
  [ $# -eq 2 ] || { echo "usage: $0 <base-sha> <head-sha> | --revs <revision>..." >&2; exit 2; }
  BASE=$(git merge-base "$1" "$2" 2>/dev/null || true)
  [ -n "$BASE" ] || { echo "no merge-base for $1 and $2" >&2; exit 2; }
  RANGE="$BASE..$2"
fi

# Runs "$@" on the commits of the range, with the options that make git print what each kind of commit changes. A merge shows
# only what differs from git's own merge of its parents, not what it brings in; git has no such view for three or more parents.
# RANGE stays unquoted: it can hold several arguments.
for_each_kind() {
  TWO=$(git rev-list -n 1 --min-parents=2 --max-parents=2 $RANGE) || exit 4
  MORE=$(git rev-list -n 1 --min-parents=3 $RANGE) || exit 4
  set -- "$@" --no-relative --no-renames --no-show-signature -O/dev/null
  "$@" --no-merges --root
  [ -z "$TWO" ] || "$@" --min-parents=2 --max-parents=2 --remerge-diff
  [ -z "$MORE" ] || "$@" --min-parents=3 --diff-merges=separate
}

# Allowlist files the scanner would read from the PR tree. Any commit in the range touching one fails,
# so an add-then-remove across commits is caught too. gitleaks skips a file whose name ends with a backslash, without a word.
check_names() {
  FILES=$(git log --name-only --format= "$@" $RANGE) || exit 4
  if printf '%s\n' "$FILES" | grep -qE '(^|/)\.gitleaks(ignore|\.toml)$|^"(.*/)?\.gitleaks(ignore|\.toml)"$'; then
    echo "refused: the range adds or modifies .gitleaksignore or .gitleaks.toml" >&2
    exit 1
  fi
  if printf '%s\n' "$FILES" | grep -q '\\\\"$'; then
    echo "a file name ends with a backslash, and gitleaks cannot read such a file:" >&2
    printf '%s\n' "$FILES" | grep '\\\\"$' >&2
    exit 4
  fi
}
for_each_kind check_names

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
# the input of a textconv or external diff command, the content of a renamed file. It also skips the paths its ruleset allows, so
# git must print them as they are. Both run in an empty directory: gitleaks honors a .gitleaksignore, committed or not, in the
# directory it scans, and git reads .gitattributes from the work tree.
GIT_DIR=$(git rev-parse --absolute-git-dir)
export GIT_DIR

# gitleaks also exits 0 when its git failed halfway. It calls this one, which leaves the file `read` only after a read without an error.
mkdir "$DIR/bin"
cat > "$DIR/bin/git" <<'EOF'
#!/bin/sh
case " $* " in *' log -p '*) ;; *) exec "$REAL_GIT" "$@" ;; esac
"$REAL_GIT" "$@" 2>"$SCAN_DIR/git-errors" && [ ! -s "$SCAN_DIR/git-errors" ] && : > "$SCAN_DIR/read"
EOF
chmod +x "$DIR/bin/git"
REAL_GIT=$(command -v git)

scan() {
  rm -f "$DIR/read"; : > "$DIR/git-errors"
  rc=0
  REAL_GIT="$REAL_GIT" SCAN_DIR="$DIR" PATH="$DIR/bin:$PATH" "$DIR/gitleaks" git --redact --no-banner --ignore-gitleaks-allow \
    --config "$DIR/config.toml" --gitleaks-ignore-path "$DIR/noignore" \
    --log-opts="--pretty=medium --no-color --src-prefix=a/ --dst-prefix=b/ --text --no-textconv --no-ext-diff $* $RANGE" \
    "$DIR/noignore" || rc=$?
  if [ ! -e "$DIR/read" ]; then
    echo "git could not read every patch, so nothing was verified:" >&2
    cat "$DIR/git-errors" >&2
    exit 4
  fi
  [ "$rc" -eq 0 ] || exit "$rc"
}
for_each_kind scan
