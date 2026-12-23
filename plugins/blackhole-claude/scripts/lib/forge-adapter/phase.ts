// Mutually exclusive lifecycle `phase:*` labels and wave state comment marker.
// Mirrors `claim.ts` (`ClaimOps` / `dependencies.ts`): pure transition logic takes a backend's ops.

export type LifecyclePhase = 'handle' | 'plan' | 'implement' | 'review' | 'loop';

export const LIFECYCLE_PHASES: readonly LifecyclePhase[] = [
  'handle',
  'plan',
  'implement',
  'review',
  'loop',
] as const;

export const PHASE_LABEL_PREFIX = 'phase:';

export type PhaseLabelName = `phase:${LifecyclePhase}`;

export type PhaseLabelSpec = {
  color: string;
  description: string;
};

/** Canonical purple ramp `E4D9FC` -> `5A2DB8` across the 5 lifecycle phases. */
export const PHASE_LABEL_SPECS: Readonly<Record<PhaseLabelName, PhaseLabelSpec>> = {
  'phase:handle': { color: 'E4D9FC', description: 'Blackhole phase 1: Handle (intake triage)' },
  'phase:plan': { color: 'C8B2F7', description: 'Blackhole phase 2: Plan (planner active)' },
  'phase:implement': { color: 'A480F0', description: 'Blackhole phase 3: Implement (worker / PR open)' },
  'phase:review': { color: '7E52DF', description: 'Blackhole phase 4: Review (reviewer audit)' },
  'phase:loop': { color: '5A2DB8', description: 'Blackhole phase 5: Loop (triage / merge gate)' },
};

export const PHASE_LABELS: readonly PhaseLabelName[] = LIFECYCLE_PHASES.map(
  (p) => `${PHASE_LABEL_PREFIX}${p}` as PhaseLabelName,
);

const PHASE_LABEL_SET: ReadonlySet<string> = new Set(PHASE_LABELS);

export const STATE_MARKER_PREFIX = '<!-- blackhole:state ';

/** True only for one of the 5 canonical `phase:*` labels. */
export const isPhaseLabel = (label: string): label is PhaseLabelName => PHASE_LABEL_SET.has(label);

export const phaseLabelFor = (phase: LifecyclePhase): PhaseLabelName => `${PHASE_LABEL_PREFIX}${phase}`;

export type PhaseTarget = { type: 'issue' | 'pr'; number: number };

export interface PhaseOps {
  readLabels(target: PhaseTarget): Promise<string[]>;
  ensureLabel(label: PhaseLabelName, spec: PhaseLabelSpec): Promise<void>;
  labelAdd(target: PhaseTarget, label: PhaseLabelName): Promise<void>;
  labelRemove(target: PhaseTarget, label: string): Promise<void>;
}

/**
 * A label read that returned no labels field is a failed read, never an empty list: an empty list
 * would make `setPhase` write blindly. Backends call this so the caller reports FAILED instead.
 */
export function requireLabels(labels: string[] | undefined, target: PhaseTarget): string[] {
  if (labels === undefined) throw new Error(`cannot read labels of ${target.type} #${target.number}`);
  return labels;
}

export type PhaseResult = {
  verdict: 'UPDATED' | 'UNCHANGED' | 'PARTIAL';
  phase: LifecyclePhase;
  label: PhaseLabelName;
  added: boolean;
  removed: string[];
  removeErrors: string[];
};

export type ClearPhaseResult = {
  verdict: 'CLEARED' | 'UNCHANGED' | 'PARTIAL';
  removed: string[];
  removeErrors: string[];
};

/**
 * Sets `phase:<name>` on `target`, removing any other `phase:*` labels.
 * Always ensures and adds the new label BEFORE removing old ones so an item is never phase-less.
 * Performs zero write calls when `phase:<name>` is already the sole `phase:*` label on `target`.
 */
export async function setPhase(
  ops: PhaseOps,
  target: PhaseTarget,
  phase: LifecyclePhase,
): Promise<PhaseResult> {
  const wanted = phaseLabelFor(phase);
  const current = await ops.readLabels(target);
  const existingPhases = current.filter(isPhaseLabel);

  if (existingPhases.length === 1 && existingPhases[0] === wanted) {
    return { verdict: 'UNCHANGED', phase, label: wanted, added: false, removed: [], removeErrors: [] };
  }

  let added = false;
  if (!current.includes(wanted)) {
    await ops.ensureLabel(wanted, PHASE_LABEL_SPECS[wanted]);
    await ops.labelAdd(target, wanted);
    added = true;
  }

  const removed: string[] = [];
  const removeErrors: string[] = [];
  for (const old of existingPhases) {
    if (old === wanted) continue;
    try {
      await ops.labelRemove(target, old);
      removed.push(old);
    } catch (error) {
      removeErrors.push(`${old}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    verdict: removeErrors.length > 0 ? 'PARTIAL' : 'UPDATED',
    phase,
    label: wanted,
    added,
    removed,
    removeErrors,
  };
}

/** Removes every `phase:*` label from `target`; performs zero writes when none exist. */
export async function clearPhase(ops: PhaseOps, target: PhaseTarget): Promise<ClearPhaseResult> {
  const current = await ops.readLabels(target);
  const existingPhases = current.filter(isPhaseLabel);
  if (existingPhases.length === 0) {
    return { verdict: 'UNCHANGED', removed: [], removeErrors: [] };
  }

  const removed: string[] = [];
  const removeErrors: string[] = [];
  for (const label of existingPhases) {
    try {
      await ops.labelRemove(target, label);
      removed.push(label);
    } catch (error) {
      removeErrors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    verdict: removeErrors.length > 0 ? 'PARTIAL' : 'CLEARED',
    removed,
    removeErrors,
  };
}

export type StateMarkerFields = {
  wave: number;
  run: string;
  phase: LifecyclePhase;
  lane: string;
  at: string;
};

/** Sanitizes marker token values so no spaces or HTML comment closers break the tag. */
const cleanToken = (value: string): string => value.replace(/[\s<>]/g, '_');

export const formatStateMarker = (fields: StateMarkerFields): string =>
  `<!-- blackhole:state wave=${fields.wave} run=${cleanToken(fields.run)} phase=${fields.phase} lane=${cleanToken(fields.lane)} at=${cleanToken(fields.at)} -->`;

export interface StateCommentOps {
  listComments(): Promise<Array<{ id: number; body: string }>>;
  createComment(body: string): Promise<void>;
  updateComment(id: number, body: string): Promise<void>;
}

/** The campaign writes its marker at the start of a line; a person's quote reply copies it behind `>`, and that reply is not ours to edit. */
const carriesMarker = (body: string, markerPrefix: string): boolean => body.split(/\r?\n/).some((line) => line.startsWith(markerPrefix));

/** Finds the issue's existing Blackhole state comment (`carriesMarker`) and edits it in place, or creates it once. */
export async function upsertStateCommentWithOps(
  ops: StateCommentOps,
  markerPrefix: string,
  body: string,
): Promise<'created' | 'updated'> {
  const comments = await ops.listComments();
  const existing = [...comments].reverse().find((c) => carriesMarker(c.body, markerPrefix));
  if (existing) {
    await ops.updateComment(existing.id, body);
    return 'updated';
  }
  await ops.createComment(body);
  return 'created';
}
