import type { LoopManifest } from './manifest.ts';

// The keep/discard decision: arithmetic on two measurements, with no judgment in it.

type Scale = Pick<LoopManifest, 'direction' | 'min_delta' | 'runs'>;

/** Float noise floor: `0.3 - 0.2` must still count as reaching a `min_delta` of `0.1`. Grows with the values. */
const epsilonOf = (...values: number[]): number => 1e-9 * Math.max(1, ...values.map(Math.abs));

/** How much better `after` is than `before`; negative when it is worse. */
export const improvementOf = (m: Pick<Scale, 'direction'>, before: number, after: number): number =>
  m.direction === 'lower' ? before - after : after - before;

/** `min_delta` in the metric's own unit; a percentage is taken of `before`. */
export const minDeltaOf = (m: Pick<Scale, 'min_delta'>, before: number): number =>
  typeof m.min_delta === 'number' ? m.min_delta : (Math.abs(before) * parseFloat(m.min_delta)) / 100;

/** A percentage of a zero baseline is 0, so an improvement must also be positive. */
export const reachesMinDelta = (m: Scale, before: number, after: number): boolean => {
  const gain = improvementOf(m, before, after);
  const epsilon = epsilonOf(before, after);
  return gain > epsilon && gain >= minDeltaOf(m, before) - epsilon;
};

/** What re-measuring may differ by: nothing for an exact count, `min_delta` for a median of noisy runs. */
const noiseOf = (m: Scale, before: number): number => (m.runs === 1 ? 0 : minDeltaOf(m, before));

export const regresses = (m: Scale, before: number, after: number): boolean =>
  improvementOf(m, before, after) < -noiseOf(m, before) - epsilonOf(before, after);

/** Whether the re-measured gain is at least the claimed one, within the metric's noise. */
export const reproduces = (m: Scale, claimed: { before: number; after: number }, measured: { before: number; after: number }): boolean =>
  improvementOf(m, measured.before, measured.after) >= improvementOf(m, claimed.before, claimed.after) - noiseOf(m, measured.before) - epsilonOf(measured.before, measured.after);

export const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
