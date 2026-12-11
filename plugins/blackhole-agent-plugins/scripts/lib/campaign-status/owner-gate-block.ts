// The one lookup of `decisions.owner_gate` in campaign config. It sits below owner-gate.ts and
// blocked-classes.ts, which import each other's neighbours, so neither can own it.

/** The raw `decisions.owner_gate` value, `undefined` when the path is absent. Validation is the caller's. */
export function ownerGateBlock(config: unknown): unknown {
  return ((config as { decisions?: unknown } | null)?.decisions as { owner_gate?: unknown } | null | undefined)?.owner_gate;
}
