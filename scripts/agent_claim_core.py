# GENERATED, do not edit: change the source and regenerate.
# Source: CorentinLumineau/monorepo tools/antigravity-dispatch/agent_claim_core.py
# Regenerate from that checkout: python3 tools/antigravity-dispatch/agent_claim_sync.py generate <this checkout>
# Source-SHA256: 1c9c693bd94a8fb5ae4e7be73cdbebed30b7af7a4d2f6173ef8e9cc680cbf019
"""Shared core of the work-claim helpers: lane names, issue-link parsing, claim labels.

Standard library only: every copy of agent_claim.py needs this file beside it.
"""
from __future__ import annotations

import re
from typing import Optional

LANE_PREFIXES: tuple[tuple[str, str], ...] = (
    ("cursor/", "cursor"),
    ("claude/", "claude"),
    ("blackhole/", "claude"),
    ("antigravity/", "antigravity"),
    ("grokbot/", "grokbot"),
)
EXEMPT_PREFIXES = ("renovate/", "dependabot/")
KNOWN_LANES = ("claude", "cursor", "antigravity", "grokbot")
CLOSES_RE = re.compile(
    r"(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#(\d+)"
)
IN_PROGRESS_RE = re.compile(r"^in-progress:(.+)$")
# Canonical UUIDs in tool-generated branch names: an all-decimal segment (`-8022-`) is not an issue number.
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)


def lane_of_branch(ref: str) -> Optional[str]:
    for prefix, lane in LANE_PREFIXES:
        if ref.startswith(prefix):
            return lane
    return None


def is_exempt_branch(ref: str) -> bool:
    return any(ref.startswith(p) for p in EXEMPT_PREFIXES)


def closes_issues(body: str, repo: Optional[str] = None) -> list[int]:
    """Issues the body closes; with `repo`, a `owner/other#N` reference to another repo is skipped."""
    seen: list[int] = []
    for match in CLOSES_RE.finditer(body or ""):
        if repo and match.group(1) and match.group(1).lower() != repo.lower():
            continue
        n = int(match.group(2))
        if n not in seen:
            seen.append(n)
    return seen


def branch_names_issue(ref: str, issue: int) -> bool:
    """Whether the branch name carries the issue number as a token of its own."""
    # Letters are boundaries too: tool-generated branches end in hex ids (`…-7971d5a6…`).
    token = re.compile(rf"(?:^|[^0-9A-Za-z]){issue}(?:[^0-9A-Za-z]|$)")
    return token.search(UUID_RE.sub("", ref)) is not None


def claim_label(lane: str) -> str:
    return f"in-progress:{lane}"


def foreign_claims(labels: list[str], lane: str) -> list[str]:
    own = claim_label(lane)
    out: list[str] = []
    for name in labels:
        m = IN_PROGRESS_RE.match(name)
        if m and name != own:
            out.append(name)
    return out
