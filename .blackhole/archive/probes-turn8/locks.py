#!/usr/bin/env python3
"""Compute the current touch-path exclusion map from queue state.

The stale-lock error this prevents: exclusion lists were hand-written into worker
prompts from memory. When PR #528 merged, its facts.ts lock should have lifted
immediately -- instead the next two workers were dispatched with it still listed,
and one blocked on a lock that no longer existed.

Locks are DERIVABLE: a file is locked iff some in-flight issue declares it.
Never hand-maintain them again.
"""
import json
import sys

q = json.load(open(".blackhole/queue.json"))
I = q["issues"]

DEFAULT_GLOBS = {"src/**", "scripts/**", "fixtures/**"}

owners = {}          # path -> [issue, ...]
inflight = {}
for k, v in I.items():
    if v["status"] != "in-flight":
        continue
    paths = [p for p in (v.get("touch_paths") or []) if p not in DEFAULT_GLOBS]
    inflight[k] = paths
    for p in paths:
        owners.setdefault(p, []).append(k)

print("IN-FLIGHT (%d):" % len(inflight))
for k in sorted(inflight, key=int):
    paths = inflight[k] or ["(no specific paths declared)"]
    print("  #%-5s %s" % (k, ", ".join(paths)))

conflicts = {p: o for p, o in owners.items() if len(o) > 1}
print("\nCONFLICTS: %s" % (
    "none" if not conflicts
    else "\n" + "\n".join("  %s <- %s" % (p, ", ".join("#" + x for x in o))
                          for p, o in sorted(conflicts.items()))))

if len(sys.argv) > 1:
    target = sys.argv[1]
    excl = sorted(p for p, o in owners.items() if target not in o)
    print("\nEXCLUSIONS for #%s (%d paths, computed not remembered):" % (target, len(excl)))
    for p in excl:
        print("  %-55s (held by %s)" % (p, ", ".join("#" + x for x in owners[p])))
