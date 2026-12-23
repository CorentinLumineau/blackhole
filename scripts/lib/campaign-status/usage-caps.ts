import { resolveBudgetSettings } from './budget.ts';

/** The inputs of the Adjust flow's usage questions; `stopWorkersAt` null leaves the 5-hour lines as they are. */
export type UsageCapsAnswers = { enabled: boolean; stopWorkersAt: number | null; targetAtReset?: number | null };

/** The 5-hour no-spawn line sits this far under the stop line, the gap of the shipped 85/90 defaults. */
const NO_SPAWN_GAP = 5;

/**
 * The `usage_budget` block after the owner's answers: `current` with `enabled`, the 5-hour pair
 * (`no_spawn_at = stop_workers_at - 5`) and `weekly.target_at_reset` merged in; every other key
 * (rates, coordination, windows) is kept. `targetAtReset` undefined leaves the target alone, null clears it.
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
    if (targetAtReset !== null && !(targetAtReset > 0 && targetAtReset <= 100)) throw new Error('usage_budget.weekly.target_at_reset must be a number in (0, 100] or null');
    patch.weekly = { ...(current.weekly as Record<string, unknown> | undefined), target_at_reset: targetAtReset };
  }
  const resolved = resolveBudgetSettings({ usage_budget: patch });
  if (resolved.invalid !== null) throw new Error(resolved.invalid);
  return patch;
}
