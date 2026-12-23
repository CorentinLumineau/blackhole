# GENERATED, do not edit: change the source and regenerate.
# Source: CorentinLumineau/monorepo tools/antigravity-dispatch/tests/agent_claim_core_cases.py
# Regenerate from that checkout: python3 tools/antigravity-dispatch/agent_claim_sync.py generate <this checkout>
# Source-SHA256: 118e5e9fc513fc517c9b9217b150a25de9c15ad0b8f02be645461570b950448a
"""Link-parsing cases both copies of the shared claim core must pass."""

# (body, repo, issues closed)
CLOSES_CASES = (
    ("Closes #12", None, [12]),
    ("close #1 closed #2", None, [1, 2]),
    ("Fix #3\nfixes #4\nfixed #5", None, [3, 4, 5]),
    ("RESOLVES #6, resolve #7, Resolved #8", None, [6, 7, 8]),
    ("Closes #9 and also closes #9", None, [9]),
    ("Closes owner/repo#10", None, [10]),
    ("Closes owner/repo#10", "Owner/Repo", [10]),
    ("Closes owner/other#10 and closes #11", "owner/repo", [11]),
    ("Ferme #13", None, []),
    ("Part of #14, refs #15, see #16", None, []),
    ("Discloses #17", None, []),
    ("Closes: #18", None, []),
    ("Closes#19", None, []),
    ("", None, []),
)

# (head ref, issue, branch names the issue)
BRANCH_CASES = (
    ("blackhole/issue-12", 12, True),
    ("claude/12-slug", 12, True),
    ("claude/slug-12", 12, True),
    ("claude/issue-123", 12, False),
    ("claude/issue-112", 12, False),
    ("claude/v12", 12, False),
    ("claude/12abc", 12, False),
    ("cursor/slug-7971d5a6", 7971, False),
    ("cursor/slug-1b4e28ba-8022-11d2-883f-0016d3cca427", 8022, False),
    ("cursor/issue-8022-1b4e28ba-8022-11d2-883f-0016d3cca427", 8022, True),
)
