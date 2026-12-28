export type CheckSeverity = 'BLOCK' | 'WARN';
export type CheckStatus = 'pass' | 'fail' | 'skip';

export type DoctorCheck = {
  id: string;
  severity: CheckSeverity;
  ok: boolean;
  status?: CheckStatus;
  detail?: string;
};

const CHECKOUT_ONLY_CHECK_IDS = ['D-VERIFY-01', 'D-AGENTS-01'] as const;

export function resolveCheckStatus(check: DoctorCheck): CheckStatus {
  return check.status ?? (check.ok ? 'pass' : 'fail');
}

export function exitCodeFromChecks(checks: DoctorCheck[]): number {
  const blockFailed = checks.some((c) => c.severity === 'BLOCK' && resolveCheckStatus(c) === 'fail');
  return blockFailed ? 1 : 0;
}

export function formatCheckLine(check: DoctorCheck): string {
  const status = resolveCheckStatus(check);
  const displayIcon =
    status === 'skip'
      ? '-'
      : status === 'pass'
        ? '✓'
        : check.severity === 'WARN'
          ? '⚠'
          : '✗';
  return `  ${displayIcon} ${check.id}${check.detail ? ` — ${check.detail}` : ''}`;
}

export function formatDoctorSummary(checks: DoctorCheck[]): string {
  let blockPassed = 0;
  let blockFailed = 0;
  let warnCount = 0;
  let skippedCount = 0;

  for (const check of checks) {
    const status = resolveCheckStatus(check);
    if (status === 'skip') {
      skippedCount++;
    } else if (check.severity === 'BLOCK') {
      if (status === 'pass') blockPassed++;
      else blockFailed++;
    } else if (status === 'fail') {
      warnCount++;
    }
  }

  return `${blockPassed} BLOCK passed, ${blockFailed} BLOCK failed, ${warnCount} WARN, ${skippedCount} skipped`;
}

/** One printed line naming the checkout-only checks `runDoctorChecks` skipped, or null when none were. */
export function checkoutSkipNote(inCheckout: boolean): string | null {
  return inCheckout ? null : `  - ${CHECKOUT_ONLY_CHECK_IDS.join(', ')} — skipped (not a blackhole checkout)`;
}
