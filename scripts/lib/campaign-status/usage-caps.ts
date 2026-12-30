import { FIVE_HOUR_DEFAULT_GAP, isPct, WEEKLY_DEFAULT_GAP } from '../usage-budget.ts';
import { resolveBudgetSettings } from './budget.ts';

/** The inputs of the Adjust flow's usage questions; `stopWorkersAt` null leaves the 5-hour lines as they are. */
export type UsageCapsAnswers = { enabled: boolean; stopWorkersAt: number | null; targetAtReset?: number | null };

/** The 5-hour no-spawn line sits this far under the stop line, the gap of the shipped 85/90 defaults. */
const NO_SPAWN_GAP = FIVE_HOUR_DEFAULT_GAP;

/** Reconciles explicit weekly stop lines against an updated `target_at_reset` so valid Adjust answers keep the weekly invariants without deleting lines the owner wrote (ADR-148). */
function reconcileWeekly(currentWeekly: unknown, targetAtReset: number | null, enabled: boolean): unknown {
  if (currentWeekly !== undefined && (typeof currentWeekly !== 'object' || currentWeekly === null || Array.isArray(currentWeekly))) {
    return currentWeekly;
  }
  const weekly: Record<string, unknown> = { ...(currentWeekly as Record<string, unknown> | undefined), target_at_reset: targetAtReset };
  const noNew = weekly.no_new_starts_at;
  const stopAt = weekly.stop_campaign_at;
  const noNewOk = noNew === undefined || isPct(noNew);
  const stopAtOk = stopAt === undefined || isPct(stopAt);
  const bothExplicitInverted = typeof noNew === 'number' && typeof stopAt === 'number' && noNew > stopAt;
  if (!noNewOk || !stopAtOk || bothExplicitInverted) return weekly;
  if (targetAtReset !== null) {
    if (enabled) {
      if (typeof noNew === 'number' && noNew < targetAtReset) weekly.no_new_starts_at = targetAtReset;
      if (typeof stopAt === 'number' && stopAt < targetAtReset) weekly.stop_campaign_at = targetAtReset;
      if (typeof weekly.no_new_starts_at === 'number' && stopAt === undefined && weekly.no_new_starts_at > targetAtReset) {
        weekly.stop_campaign_at = weekly.no_new_starts_at;
      }
    }
  } else if (typeof noNew === 'number' && typeof stopAt === 'number' && noNew === stopAt) {
    // Missing-line rule (ADR-148 § 1): a single explicit line (such as stop_campaign_at: 90 alone)
    // is always valid with its derived partner and is never deleted. When clearing a target leaves
    // two explicitly equal lines, keep stop_campaign_at and open the default weekly gap below it.
    const lowered = stopAt - WEEKLY_DEFAULT_GAP;
    if (lowered > 0) weekly.no_new_starts_at = lowered;
  }
  return weekly;
}

/**
 * The `usage_budget` block after the owner's answers: `current` with `enabled`, the 5-hour pair
 * (`no_spawn_at = stop_workers_at - 5`) and `weekly.target_at_reset` merged in; every other key
 * (coordination, windows, or any legacy key) is kept. `targetAtReset` undefined leaves the target alone, null clears it,
 * reconciling existing weekly stop lines when the updated target would otherwise break the weekly invariants.
 * Throws when the result fails `resolveBudgetSettings`, with the resolver's message.
 */
export function usageCapsPatch(answers: UsageCapsAnswers, current: Record<string, unknown>): Record<string, unknown> {
  const { enabled, stopWorkersAt, targetAtReset } = answers;
  const patch: Record<string, unknown> = { ...current, enabled };
  if (stopWorkersAt !== null) {
    if (!(stopWorkersAt > NO_SPAWN_GAP && stopWorkersAt <= 100)) throw new Error(`usage_budget.five_hour.stop_workers_at must be a number in (${NO_SPAWN_GAP}, 100]`);
    patch.five_hour = { ...(current.five_hour as Record<string, unknown> | undefined), no_spawn_at: stopWorkersAt - NO_SPAWN_GAP, stop_workers_at: stopWorkersAt };
  }
  if (targetAtReset !== undefined) {
    if (targetAtReset !== null && !isPct(targetAtReset)) throw new Error('usage_budget.weekly.target_at_reset must be a number in (0, 100] or null');
    patch.weekly = reconcileWeekly(current.weekly, targetAtReset, enabled);
  }
  const resolved = resolveBudgetSettings({ usage_budget: patch });
  if (resolved.invalid !== null) throw new Error(resolved.invalid);
  return patch;
}
