// Guards on a PR that belongs to an open native stack (ADR-078, ADR-051 D4 for Blackhole's own actions).
// Pure and import-free: the planner reads it at every start, and `native-stack.ts` loads the forge layer.

/** `position` 1 is the bottom of the stack, `size` the top; derived from the base/head chain, never from API order. */
export type NativeStackRef = { number: number; position: number; size: number; bottom?: number; unsupported?: boolean };

export type NativeAction = 'retarget' | 'merge' | 'parent' | 'fold';

export type GuardVerdict = { allowed: boolean; reason?: string };

/**
 * Whether Blackhole may act on a PR that is a member of a native stack. A PR outside any stack
 * (`nativeStack` null or absent) is always allowed: that is the behaviour before native stacks.
 * `retarget` is refused for every member (the stack owns its bases, whatever the position, so the
 * position is not read); `merge` only at the bottom; `parent` (another PR stacking on this one)
 * only at the top; `fold` (dissolving native stack membership for fold delivery) only at the top.
 */
export const guardNativeMember = (action: NativeAction, pr: { number: number; nativeStack?: NativeStackRef | null }): GuardVerdict => {
  const stack = pr.nativeStack;
  if (!stack) return { allowed: true };
  if (stack.unsupported) return { allowed: false, reason: `PR #${pr.number} is a member of native stack #${stack.number} whose shape is not a linear chain of open same-repo PRs; left to manual handling` };
  switch (action) {
    case 'retarget':
      return { allowed: false, reason: `PR #${pr.number} is a member of native stack #${stack.number}; its base belongs to the stack and is never retargeted` };
    case 'merge':
      return stack.position === 1
        ? { allowed: true }
        : { allowed: false, reason: `PR #${pr.number} is position ${stack.position} of ${stack.size} in native stack #${stack.number}; merge the bottom PR${stack.bottom == null ? '' : ` #${stack.bottom}`} first` };
    case 'parent':
      return stack.position === stack.size
        ? { allowed: true }
        : { allowed: false, reason: `PR #${pr.number} is position ${stack.position} of ${stack.size} in native stack #${stack.number}; only the top PR can be a stack parent` };
    case 'fold':
      return stack.position === stack.size
        ? { allowed: true }
        : { allowed: false, reason: `PR #${pr.number} is position ${stack.position} of ${stack.size} in native stack #${stack.number}; only the top PR can fold the stack` };
  }
};
