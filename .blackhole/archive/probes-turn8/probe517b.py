#!/usr/bin/env python3
"""Verify reviewer-517's F1: backslash-quoted heredoc delimiter bypass."""
import json, subprocess, sys

CWD = "/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole"
NEW = ".worktrees/wt-506/.claude/hooks/validate-bash-command.js"
OLD = ".claude/hooks/validate-bash-command.js"
D = "rm -rf" + " /"  # split so this file itself is not pattern-bait

CASES = [
    ("A: <<\\EOF  ... EOF ; destructive",  "cat <<\\EOF\nhello\nEOF\n" + D, 2),
    ("K: <<-\\EOF ... EOF ; destructive",  "cat <<-\\EOF\n\thello\n\tEOF\n" + D, 2),
    ("N: <<'EOF'  ... EOF ; destructive",  "cat <<'EOF'\nhello\nEOF\n" + D, 2),
    ("M: <<EOF    ... EOF ; destructive",  "cat <<EOF\nhello\nEOF\n" + D, 2),
    ("B: <<\\EOF with destructive INSIDE", "cat <<\\EOF\n" + D + "\nEOF", 0),
]

def run(hook, cmd):
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": cmd}, "cwd": CWD})
    return subprocess.run(["node", hook], input=payload, capture_output=True, text=True).returncode

w = max(len(c[0]) for c in CASES)
print(f"{'case'.ljust(w)}  want  PR#517  main")
for label, cmd, want in CASES:
    n, o = run(NEW, cmd), run(OLD, cmd)
    flag = "  <<< BYPASS" if (want == 2 and n == 0) else ""
    print(f"{label.ljust(w)}  {want:>4}  {n:>6}  {o:>4}{flag}")

print("\n--- real bash: does the post-heredoc command execute? ---")
script = "cat <<\\EOF\nhello\nEOF\necho REACHED_POST_HEREDOC"
out = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
print("stdout:", out.stdout.strip().replace("\n", " | "))
