Closes #1070

Part of #1070 (GitHub resolves Closes only on the default base; stacked PR).

Stacked on #1067; retargets to main when #1067 merges.

Root cause: the write-target guard's redirect regex had no `>|` operator, and its cp/mv resolver treated only the last positional as destination, ignoring `-t`/`--target-directory` and never covering `install`/`ln`.
Fix: add `>|` to the redirect regex; parse target-directory options (any position); cover `install` and `ln` as cp-like. Version bumped to 0.23.5 (V-PLUGIN-01).

STRIDE:
- Spoofing: n/a, no identity surface changed.
- Tampering: closes writes outside the assigned worktree via `>|`, `cp -t`, `install`, `ln`.
- Repudiation: denied calls still logged to hook-events.
- Information disclosure: n/a.
- Denial of service: n/a; checks are static string parsing.
- Elevation of privilege: containment bypass closed, so a worker cannot escape its worktree.
