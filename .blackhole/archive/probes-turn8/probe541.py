#!/usr/bin/env python3
"""Verify PR #541's two BLOCK bypasses are closed, end to end."""
import json, os, subprocess, sys, tempfile, shutil

HOOK = sys.argv[1]
S = tempfile.mkdtemp(prefix="wtguard-")


def sh(cmd, cwd):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, shell=True)


main = os.path.join(S, "main")
os.makedirs(main)
sh("git init -q . && git config user.email t@t && git config user.name t", main)
sh("echo x > a.txt && git add -A && git commit -qm init", main)
# a bare 'remote' so a branch can be pushed and be genuinely clean
bare = os.path.join(S, "bare.git")
sh("git init -q --bare %s" % bare, main)
sh("git remote add origin %s" % bare, main)

# clean worktree: pushed, nothing outstanding
sh("git worktree add -q --no-track %s/wt-clean -b clean HEAD" % S, main)
sh("git push -q origin clean:clean", main)
# dirty worktree: has a commit that exists nowhere else
sh("git worktree add -q --no-track %s/wt-dirty -b dirty HEAD" % S, main)
sh("echo y > b.txt && git add -A && git commit -qm unpushed", os.path.join(S, "wt-dirty"))

CASES = [
    ("baseline bare form, unpushed",      "git worktree remove %s/wt-dirty" % S, 2),
    ("BLOCK1: -C + --force, unpushed",    "git -C %s worktree remove --force %s/wt-dirty" % (main, S), 2),
    ("BLOCK1: --no-pager, unpushed",      "git --no-pager worktree remove %s/wt-dirty" % S, 2),
    ("BLOCK1: -c k=v, unpushed",          "git -c core.pager=cat worktree remove %s/wt-dirty" % S, 2),
    ("BLOCK2: chained, 2nd unpushed",     "git worktree remove %s/wt-clean && git worktree remove %s/wt-dirty" % (S, S), 2),
    ("allow: -C on a clean worktree",     "git -C %s worktree remove %s/wt-clean" % (main, S), 0),
]

w = max(len(c[0]) for c in CASES)
print(f"{'case'.ljust(w)}  want  got  result")
fails = 0
for label, cmd, want in CASES:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": cmd}, "cwd": main})
    rc = subprocess.run(["node", HOOK], input=payload, capture_output=True, text=True).returncode
    ok = rc == want
    fails += 0 if ok else 1
    print(f"{label.ljust(w)}  {want:>4}  {rc:>3}  {'pass' if ok else '*** FAIL ***'}")

print("\n%d/%d passed" % (len(CASES) - fails, len(CASES)))
shutil.rmtree(S, ignore_errors=True)
sys.exit(1 if fails else 0)
