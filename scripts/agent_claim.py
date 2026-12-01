#!/usr/bin/env python3
"""Shared work-claim helpers for every agent lane.

Keep in sync with CorentinLumineau/monorepo tools/antigravity-dispatch/agent_claim.py.

Canonical rule: tools/bots/skills/work-state-machine/SKILL.md
Machine-checked lane table: contributor-contract.json

Commands:
  enforce --repo OWNER/REPO --pr N [--apply]
  claim   --repo OWNER/REPO --issue N --lane LANE
  release --repo OWNER/REPO --issue N --lane LANE
  eligible --repo OWNER/REPO --issue N --lane LANE
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from typing import Any, Callable, Optional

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
    r"(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)?#(\d+)"
)
IN_PROGRESS_RE = re.compile(r"^in-progress:(.+)$")


def lane_of_branch(ref: str) -> Optional[str]:
    for prefix, lane in LANE_PREFIXES:
        if ref.startswith(prefix):
            return lane
    return None


def is_exempt_branch(ref: str) -> bool:
    return any(ref.startswith(p) for p in EXEMPT_PREFIXES)


def closes_issues(body: str) -> list[int]:
    seen: list[int] = []
    for match in CLOSES_RE.finditer(body or ""):
        n = int(match.group(1))
        if n not in seen:
            seen.append(n)
    return seen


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


class GhError(RuntimeError):
    pass


Runner = Callable[..., str]


class Gh:
    def __init__(self, runner: Optional[Runner] = None) -> None:
        self._runner = runner or self._run

    @staticmethod
    def _run(args: list[str], stdin: Optional[str] = None) -> str:
        proc = subprocess.run(args, check=False, capture_output=True, text=True, input=stdin)
        if proc.returncode != 0:
            raise GhError(proc.stderr.strip() or proc.stdout.strip() or f"command failed: {args}")
        return proc.stdout

    def api(self, path: str, method: str = "GET", fields: Optional[dict[str, Any]] = None) -> Any:
        args = ["gh", "api", path]
        if method != "GET":
            args.extend(["-X", method])
        stdin = None
        if fields is not None:
            args.extend(["--input", "-"])
            stdin = json.dumps(fields)
        raw = self._runner(args, stdin)
        return json.loads(raw) if raw.strip() else {}

    def labels_of_issue(self, repo: str, issue: int) -> list[str]:
        data = self.api(f"repos/{repo}/issues/{issue}")
        return [l["name"] for l in data.get("labels", [])]

    def label_exists(self, repo: str, name: str) -> bool:
        try:
            self.api(f"repos/{repo}/labels/{quote_label(name)}")
            return True
        except GhError as exc:
            if "404" in str(exc):
                return False
            raise

    def add_label(self, repo: str, number: int, name: str) -> None:
        self.api(
            f"repos/{repo}/issues/{number}/labels",
            method="POST",
            fields={"labels": [name]},
        )

    def remove_label(self, repo: str, number: int, name: str) -> None:
        try:
            self.api(f"repos/{repo}/issues/{number}/labels/{quote_label(name)}", method="DELETE")
        except GhError as exc:
            if "404" in str(exc):
                return
            raise

    def open_prs(self, repo: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        page = 1
        while True:
            batch = self.api(f"repos/{repo}/pulls?state=open&per_page=100&page={page}")
            if not isinstance(batch, list):
                break
            items.extend(batch)
            if len(batch) < 100:
                break
            page += 1
        return items

    def pr(self, repo: str, number: int) -> dict[str, Any]:
        return self.api(f"repos/{repo}/pulls/{number}")


def quote_label(name: str) -> str:
    return name.replace(":", "%3A")


def prs_linking_issue(prs: list[dict[str, Any]], issue: int) -> list[int]:
    linked: list[int] = []
    token = re.compile(rf"(?:^|[^0-9]){issue}(?:[^0-9]|$)")
    for pr in prs:
        body = pr.get("body") or ""
        head = (pr.get("head") or {}).get("ref") or pr.get("headRefName") or ""
        if issue in closes_issues(body) or token.search(head):
            n = int(pr["number"])
            if n not in linked:
                linked.append(n)
    return linked


def eligible(gh: Gh, repo: str, issue: int, lane: str) -> tuple[bool, str]:
    labels = gh.labels_of_issue(repo, issue)
    foreign = foreign_claims(labels, lane)
    if foreign:
        return False, f"issue #{issue} already has {', '.join(foreign)}"
    linked = prs_linking_issue(gh.open_prs(repo), issue)
    if linked and claim_label(lane) not in labels:
        return False, f"issue #{issue} already has open PR(s) {', '.join('#' + str(n) for n in linked)}"
    return True, "ok"


def cmd_eligible(gh: Gh, repo: str, issue: int, lane: str) -> int:
    ok, reason = eligible(gh, repo, issue, lane)
    print(reason)
    return 0 if ok else 1


def cmd_claim(gh: Gh, repo: str, issue: int, lane: str) -> int:
    ok, reason = eligible(gh, repo, issue, lane)
    if not ok:
        print(reason, file=sys.stderr)
        return 1
    label = claim_label(lane)
    gh.add_label(repo, issue, label)
    print(f"claimed #{issue} with {label} (ready kept)")
    return 0


def cmd_release(gh: Gh, repo: str, issue: int, lane: str) -> int:
    label = claim_label(lane)
    gh.remove_label(repo, issue, label)
    print(f"released #{issue} ({label} removed, ready kept)")
    return 0


def cmd_enforce(gh: Gh, repo: str, pr_number: int, apply: bool) -> int:
    pr = gh.pr(repo, pr_number)
    ref = (pr.get("head") or {}).get("ref") or ""
    body = pr.get("body") or ""
    if is_exempt_branch(ref):
        print(f"skip: exempt branch {ref}")
        return 0
    lane = lane_of_branch(ref)
    if lane is None:
        print(f"skip: not an agent-lane branch ({ref})")
        return 0
    issues = closes_issues(body)
    if not issues:
        print(f"error: lane PR #{pr_number} ({ref}) has no English Closes #N in its body", file=sys.stderr)
        return 1
    print(f"lane={lane} pr=#{pr_number} closes={', '.join('#' + str(n) for n in issues)}")
    if not apply:
        return 0
    exit_code = 0
    for issue in issues:
        labels = gh.labels_of_issue(repo, issue)
        foreign = foreign_claims(labels, lane)
        if foreign:
            print(f"error: issue #{issue} already has {', '.join(foreign)}", file=sys.stderr)
            exit_code = 1
            continue
        label = claim_label(lane)
        if label not in labels:
            gh.add_label(repo, issue, label)
            print(f"added {label} to #{issue} (ready kept)")
        else:
            print(f"{label} already on #{issue}")
    if gh.label_exists(repo, "review:pending"):
        try:
            gh.add_label(repo, pr_number, "review:pending")
            print(f"added review:pending to PR #{pr_number}")
        except GhError as exc:
            print(f"error: could not add review:pending to PR #{pr_number}: {exc}", file=sys.stderr)
            exit_code = 1
    return exit_code


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="agent-claim")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("enforce", "claim", "release", "eligible"):
        s = sub.add_parser(name)
        s.add_argument("--repo", required=True)
        if name == "enforce":
            s.add_argument("--pr", type=int, required=True)
            s.add_argument("--apply", action="store_true")
        else:
            s.add_argument("--issue", type=int, required=True)
            s.add_argument("--lane", required=True, choices=KNOWN_LANES)
    return p


def main(argv: Optional[list[str]] = None, gh: Optional[Gh] = None) -> int:
    args = build_parser().parse_args(argv)
    client = gh or Gh()
    if args.cmd == "enforce":
        return cmd_enforce(client, args.repo, args.pr, args.apply)
    if args.cmd == "claim":
        return cmd_claim(client, args.repo, args.issue, args.lane)
    if args.cmd == "release":
        return cmd_release(client, args.repo, args.issue, args.lane)
    if args.cmd == "eligible":
        return cmd_eligible(client, args.repo, args.issue, args.lane)
    return 2


if __name__ == "__main__":
    sys.exit(main())
