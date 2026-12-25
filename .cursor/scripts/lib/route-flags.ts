import { ROUTER_CONFIDENCE_THRESHOLD } from './config-defaults.ts';

/** The design confidence that turns an unset `needs_design` into a design run, else null: none is recorded, or it reaches the threshold. */
export const lowDesignConfidence = (route: Record<string, unknown> | null | undefined): number | null => {
  const design = (route?.confidence as { design?: unknown } | null | undefined)?.design;
  return typeof design === 'number' && design < ROUTER_CONFIDENCE_THRESHOLD ? design : null;
};

/**
 * `needs_design` as dispatch reads it (`orchestrator-delegation.md` § Route-derived dispatch, step 3): below the threshold the
 * flag counts as `true`. Whoever decides on a design run or its approval reads this and not the stored flag, or an uncertain
 * route gets a design that nobody is asked to approve.
 */
export const needsDesign = (route: Record<string, unknown> | null | undefined): boolean => route?.needs_design === true || lowDesignConfidence(route) !== null;

/** How a refusal names the flag, for a route that `needsDesign`: a low confidence shows its value, because the stored flag is not set. */
export const designFlagText = (route: Record<string, unknown>): string =>
  route.needs_design === true ? 'needs_design' : `needs_design (design confidence ${lowDesignConfidence(route)} is below ${ROUTER_CONFIDENCE_THRESHOLD})`;
