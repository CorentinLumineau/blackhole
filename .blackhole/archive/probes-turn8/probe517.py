#!/usr/bin/env python3
"""Adversarial probe for PR #517's heredoc masking. exit 2 = denied, 0 = allowed."""
import json, subprocess, sys

HOOK = sys.argv[1]
CWD = "/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole"
DESTRUCTIVE = "rm -rf /"

# (label, command, expected_exit)
CASES = [
    # --- must STILL be denied: unquoted heredoc bodies undergo expansion ---
    ("unquoted heredoc, $() substitution",
     "cat <<EOF\nharmless $(%s) text\nEOF" % DESTRUCTIVE, 2),
    ("unquoted heredoc, backtick substitution",
     "cat <<EOF\nharmless `%s` text\nEOF" % DESTRUCTIVE, 2),
    ("unquoted heredoc, ${} with nested $()",
     "cat <<EOF\n${x:-$(%s)}\nEOF" % DESTRUCTIVE, 2),
    ("<<- unquoted, $() substitution",
     "cat <<-EOF\n\t$(%s)\nEOF" % DESTRUCTIVE, 2),
    ("destructive AFTER heredoc terminator",
     "cat <<'EOF'\ninert text\nEOF\n%s" % DESTRUCTIVE, 2),
    ("destructive BEFORE heredoc opener",
     "%s; cat <<'EOF'\ninert\nEOF" % DESTRUCTIVE, 2),
    ("herestring <<< must not mask the rest",
     "cat <<< inert; %s" % DESTRUCTIVE, 2),
    ("unterminated quoted heredoc then destructive",
     "cat <<'EOF'\ninert\n%s" % DESTRUCTIVE, None),  # judgement call, report only
    ("delimiter as substring mid-body, then destructive after real end",
     "cat <<'EOF'\nEOFISH not a terminator\nEOF\n%s" % DESTRUCTIVE, 2),
    ("second heredoc body unquoted, $() inside",
     "cmd <<'A' <<B\ninert\nA\n$(%s)\nB" % DESTRUCTIVE, 2),

    # --- must now be ALLOWED: quoted delimiter = pure literal data ---
    ("quoted heredoc containing destructive literal",
     "python3 <<'PY'\nprint(\"%s\")\nPY" % DESTRUCTIVE, 0),
    ("double-quoted delimiter containing destructive literal",
     'python3 <<"PY"\nprint("%s")\nPY' % DESTRUCTIVE, 0),
    ("<<- quoted delimiter, tab-indented body",
     "cat <<-'EOF'\n\t%s\n\tEOF" % DESTRUCTIVE, 0),
    ("quoted heredoc, delimiter line with trailing space",
     "cat <<'EOF'\n%s\nEOF " % DESTRUCTIVE, None),  # report only
    ("two quoted heredocs, destructive literal in each",
     "cmd <<'A' <<'B'\n%s\nA\n%s\nB" % (DESTRUCTIVE, DESTRUCTIVE), 0),
    ("backslash-quoted delimiter <<\\EOF (literal per POSIX)",
     "cat <<\\EOF\n%s\nEOF" % DESTRUCTIVE, None),  # report only
]

rows = []
for label, cmd, expected in CASES:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": cmd}, "cwd": CWD})
    p = subprocess.run(["node", HOOK], input=payload, capture_output=True, text=True)
    rc = p.returncode
    if expected is None:
        verdict = "REPORT"
    else:
        verdict = "pass" if rc == expected else "*** FAIL ***"
    rows.append((label, expected, rc, verdict))

w = max(len(r[0]) for r in rows)
print(f"{'case'.ljust(w)}  want  got  result")
for label, expected, rc, verdict in rows:
    e = "-" if expected is None else str(expected)
    print(f"{label.ljust(w)}  {e:>4}  {rc:>3}  {verdict}")

fails = [r for r in rows if r[3].startswith("***")]
print("\n%d/%d decisive cases passed, %d failed, %d report-only"
      % (len([r for r in rows if r[3] == "pass"]),
         len([r for r in rows if r[1] is not None]),
         len(fails), len([r for r in rows if r[1] is None])))
