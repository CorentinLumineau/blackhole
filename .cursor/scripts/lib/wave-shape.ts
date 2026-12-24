// The closed vocabulary of drain steps and the one definition of which are light and which heavy.
// A worker step is spawned for an own open PR; an action is a script the orchestrator runs itself.
// A chain step is one step of a new issue's route (`ROUTE_CHAINS`); it shares the weight table.

export type DrainWorkerStep = 'router' | 'plan' | 'review' | 'fix-round' | 'ci-fix' | 'rebase' | 'promote-artifact';
export type DrainAction = 'merge-gate' | 'fix-metadata';
export type ChainStep = 'brainstorm' | 'design' | 'investigate' | 'research' | 'plan' | 'implement' | 'implement-docs' | 'review' | 'audit';

/** Light steps are cheap to run beside others; heavy steps rewrite the branch or rerun CI. */
export const STEP_WEIGHT: Record<DrainWorkerStep | DrainAction | ChainStep, 'light' | 'heavy'> = {
  router: 'light',
  review: 'light',
  'promote-artifact': 'light',
  'merge-gate': 'light',
  'fix-metadata': 'light',
  'fix-round': 'heavy',
  'ci-fix': 'heavy',
  rebase: 'heavy',
  brainstorm: 'light',
  design: 'light',
  investigate: 'light',
  research: 'light',
  plan: 'light',
  implement: 'heavy',
  'implement-docs': 'light',
  audit: 'light',
};

const READ_STEPS: readonly string[] = ['router', 'review', 'promote-artifact', 'merge-gate', 'fix-metadata', 'brainstorm', 'design', 'investigate', 'research', 'plan', 'audit'];
/** Whether a worker at `step` changes the repository's files. A step nobody listed counts as one that does. */
export const writesCode = (step: string | undefined): boolean => !READ_STEPS.includes(step ?? '');

export const DEFAULT_CHAIN: ChainStep[] = ['plan', 'implement', 'review'];

type Flags = Record<string, unknown>;

/** Ordered, first match wins: brainstorm, design, docs, skip, investigate, research, default (parks are handled before this table). */
export const ROUTE_CHAINS: Array<{ name: string; when: (route: Flags) => boolean; steps: ChainStep[] }> = [
  { name: 'brainstorm', when: (r) => r.needs_brainstorm === true, steps: ['brainstorm', 'design', 'plan', 'implement', 'review'] },
  { name: 'design', when: (r) => r.needs_design === true, steps: ['design', 'plan', 'implement', 'review'] },
  { name: 'docs', when: (r) => r.task_type === 'docs', steps: ['plan', 'implement-docs', 'review'] },
  { name: 'skip', when: (r) => r.plan_mode === 'skip', steps: ['plan', 'implement', 'review'] },
  { name: 'investigate', when: (r) => r.needs_investigation === true, steps: ['investigate', 'plan', 'implement', 'review'] },
  { name: 'research', when: (r) => r.needs_research === true, steps: ['research', 'plan', 'implement', 'review'] },
];

const PARK_FLAGS = ['needs_split', 'needs_clarification'] as const;

/** The step chain a route walks, or the park flag that stops it (`park` set, no steps). An audit entry (`kind: audit`) walks only the audit route, and an approved design is not drafted again. */
export function chainFor(route: Flags | null | undefined, kind?: string, designApproved?: boolean): { park: string | null; steps: ChainStep[] } {
  const flags = route ?? {};
  const parked = PARK_FLAGS.find((f) => flags[f] === true);
  if (parked) return { park: `${parked}: park`, steps: [] };
  if (kind === 'audit') return { park: null, steps: ['audit'] };
  const steps = ROUTE_CHAINS.find((row) => row.when(flags))?.steps ?? DEFAULT_CHAIN;
  return { park: null, steps: designApproved ? steps.filter((s) => s !== 'brainstorm' && s !== 'design') : steps };
}

const PHASE_ORDER = ['handle', 'plan', 'implement', 'review', 'loop'];
const STEP_PHASE: Record<ChainStep, string> = {
  brainstorm: 'plan',
  design: 'plan',
  investigate: 'plan',
  research: 'plan',
  plan: 'plan',
  implement: 'implement',
  'implement-docs': 'implement',
  review: 'review',
  audit: 'plan',
};

/** The first chain step at or after the entry's phase; an absent phase reads as `handle`. Null when the phase is past every step. */
export function stepAfterPhase(steps: ChainStep[], phase: string | undefined): ChainStep | null {
  const at = Math.max(0, PHASE_ORDER.indexOf(phase ?? 'handle'));
  return steps.find((s) => PHASE_ORDER.indexOf(STEP_PHASE[s]) >= at) ?? null;
}
