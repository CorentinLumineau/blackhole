/**
 * True when a touch-path is an ops surface, whose change should stage or patch a runbook: a CI
 * workflow, `.devlocal`, a `scripts/ci-*` file, or an e2e runner.
 */
export function touchPathsHitOpsSurface(touchPaths: string[]): boolean {
  const normalized = touchPaths.map((p) => p.replace(/\\/g, '/'));
  return normalized.some((path) => {
    if (path.includes('.github/workflows')) return true;
    if (path.includes('.devlocal')) return true;
    if (/scripts\/ci-.*\.sh/i.test(path) || path.startsWith('scripts/ci-')) return true;
    if (/e2e/i.test(path) && /runner/i.test(path)) return true;
    return false;
  });
}

export function defaultRunbookTargetForIssue(issueNumber: number, concernSlug: string): string {
  // Search-before-write: prefer patching an existing runbook; callers grep first.
  return `documentation/runbooks/${concernSlug || `issue-${issueNumber}`}.md`;
}
