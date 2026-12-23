// The one declaration of every state machine the campaign drives (ADR-139). The enums and edges other
// modules export (`campaign-status/queue.ts`) are derived from it, the state write guard refuses an edge
// it does not list, and `documentation/reference/lifecycle.md` is generated from it.
// Pure data and pure functions: no I/O, no imports, so any module can read it.

export type Actor = 'orchestrator' | 'forge-sync' | 'claim' | 'session' | 'forge' | 'owner';
export type State = { id: string; meaning: string };
export type Edge = { from: string; to: string; trigger: string; guard: string; by: readonly Actor[] };
export type Machine = {
  title: string;
  /** True when `queue.json` holds the state; false when it is worked out from the forge, the claim ref or the peer registry each time. */
  stored: boolean;
  source: string;
  states: readonly State[];
  initial: readonly string[];
  /** No edge leaves a terminal state. */
  terminal: readonly string[];
  edges: readonly Edge[];
};

const edge = (from: string, to: string, by: readonly Actor[], trigger: string, guard: string): Edge => ({ from, to, trigger, guard, by });

const issue: Machine = {
  title: 'Issue',
  stored: true,
  source: '`queue.json` `issues.<n>.status`',
  states: [
    { id: 'blocked', meaning: 'waits for a person, a dependency or another holder' },
    { id: 'ready', meaning: 'can be dispatched' },
    { id: 'in-flight', meaning: 'a worker, a review or an open pull request holds it' },
    { id: 'merged', meaning: 'its pull request landed' },
    { id: 'closed', meaning: 'ended without a merge' },
  ],
  initial: ['blocked', 'ready'],
  terminal: ['merged', 'closed'],
  edges: [
    edge('blocked', 'ready', ['orchestrator', 'forge-sync'], 'blocker cleared', 'no open dependency, owner question or foreign claim'),
    edge('blocked', 'merged', ['forge-sync'], 'pull request merged outside the flow', 'the forge reports the merge'),
    edge('blocked', 'closed', ['forge-sync'], 'issue closed on the forge', 'the forge reports it closed'),
    edge('ready', 'blocked', ['orchestrator', 'forge-sync'], 'owner gate, dependency or foreign claim', 'the reason is in `notes`'),
    edge('ready', 'in-flight', ['orchestrator'], 'worker dispatched', 'the claim is won and the wave receipt holds the unit'),
    edge('ready', 'merged', ['forge-sync'], 'pull request merged outside the flow', 'the forge reports the merge'),
    edge('ready', 'closed', ['forge-sync'], 'issue closed on the forge', 'the forge reports it closed'),
    edge('in-flight', 'ready', ['orchestrator', 'forge-sync'], 'worker or claim lost, or pull request closed unmerged', 'no live worker; branch and pull request are kept when they exist'),
    edge('in-flight', 'blocked', ['orchestrator', 'forge-sync'], 'owner gate, a linked pull request landed with the issue open, or the claim lost to another holder', 'the reason is in `notes`'),
    edge('in-flight', 'merged', ['orchestrator', 'forge-sync'], 'pull request merged', 'the forge reports the merge'),
    edge('in-flight', 'closed', ['forge-sync'], 'issue closed on the forge', 'the forge reports it closed'),
  ],
};

const phase: Machine = {
  title: 'Issue phase',
  stored: true,
  source: '`queue.json` `issues.<n>.phase`',
  states: [
    { id: 'handle', meaning: 'triage, routing and clarification' },
    { id: 'plan', meaning: 'the plan is being written or waits for approval' },
    { id: 'implement', meaning: 'code is being written, a fix round included' },
    { id: 'review', meaning: 'a pull request is open and under review' },
    { id: 'done', meaning: 'no work left; also a split parent that only tracks its children' },
  ],
  initial: ['handle', 'review'],
  terminal: ['done'],
  edges: [
    edge('handle', 'plan', ['orchestrator'], 'routed', 'the route is recorded'),
    edge('handle', 'implement', ['orchestrator'], 'routed without a plan', 'the route skips the plan'),
    edge('handle', 'review', ['forge-sync'], 'open pull request found', 'the pull request links the issue'),
    edge('handle', 'done', ['orchestrator', 'forge-sync'], 'issue finished or split', 'the status is terminal, or `blocked` for a split parent'),
    edge('plan', 'handle', ['orchestrator'], 'routed again', 'the plan showed another route'),
    edge('plan', 'implement', ['orchestrator'], 'plan ready', 'the plan passes its checks'),
    edge('plan', 'review', ['forge-sync'], 'open pull request found', 'the pull request links the issue'),
    edge('plan', 'done', ['orchestrator', 'forge-sync'], 'issue finished', 'the status is terminal'),
    edge('implement', 'handle', ['orchestrator', 'forge-sync'], 'routed again, or pull request closed unmerged', 'no open pull request'),
    edge('implement', 'plan', ['orchestrator'], 'plan no longer fits', 'the plan drifted from the target branch'),
    edge('implement', 'review', ['orchestrator', 'forge-sync'], 'pull request open', 'the pull request links the issue'),
    edge('implement', 'done', ['orchestrator', 'forge-sync'], 'issue finished', 'the status is terminal'),
    edge('review', 'handle', ['orchestrator', 'forge-sync'], 'routed again, or pull request closed unmerged', 'no open pull request'),
    edge('review', 'plan', ['orchestrator'], 'plan no longer fits', 'the plan drifted from the target branch'),
    edge('review', 'implement', ['orchestrator'], 'changes requested or checks failing', 'the verdict or the failing check is recorded'),
    edge('review', 'done', ['orchestrator', 'forge-sync'], 'issue finished', 'the status is terminal'),
  ],
};

const milestone: Machine = {
  title: 'Milestone',
  stored: true,
  source: '`queue.json` `initiatives.<id>.milestones[].status`',
  states: [
    { id: 'pending', meaning: 'planned, nobody works on it' },
    { id: 'in-flight', meaning: 'claimed; its issues are being worked' },
    { id: 'merged', meaning: 'every issue is finished and at least one merged' },
    { id: 'closed', meaning: 'every issue ended without a merge, or was dropped' },
  ],
  initial: ['pending'],
  terminal: ['merged', 'closed'],
  edges: [
    edge('pending', 'in-flight', ['claim'], 'milestone claimed', 'every `depends_on` milestone is terminal and the initiative is active'),
    edge('pending', 'merged', ['orchestrator', 'forge-sync'], 'last issue finished outside the flow', 'every issue is terminal, one merged'),
    edge('pending', 'closed', ['orchestrator', 'forge-sync'], 'last issue closed or dropped', 'no issue is left and none merged'),
    edge('in-flight', 'pending', ['claim', 'forge-sync'], 'released, or its claim expired', 'no issue of it is in flight, has an open pull request or carries a claim'),
    edge('in-flight', 'merged', ['claim', 'orchestrator', 'forge-sync'], 'last issue finished', 'every issue is terminal, one merged'),
    edge('in-flight', 'closed', ['claim', 'orchestrator', 'forge-sync'], 'last issue closed or dropped', 'no issue is left and none merged'),
  ],
};

const initiative: Machine = {
  title: 'Initiative',
  stored: true,
  source: '`queue.json` `initiatives.<id>.status`',
  states: [
    { id: 'proposed', meaning: 'designed, not approved' },
    { id: 'active', meaning: 'its milestones can be claimed' },
    { id: 'paused', meaning: 'nothing new starts; running work finishes' },
    { id: 'done', meaning: 'finished' },
  ],
  initial: ['proposed', 'active'],
  terminal: ['done'],
  edges: [
    edge('proposed', 'active', ['owner', 'orchestrator'], 'approved', 'the owner signed off, or the autonomy setting allows it'),
    edge('proposed', 'done', ['owner'], 'rejected', 'none'),
    edge('active', 'paused', ['owner', 'forge-sync'], 'owner request or stop rule', '`pause_reason` is set'),
    edge('paused', 'active', ['owner'], 'resumed', '`resumed_at` is set'),
    edge('active', 'active', ['orchestrator'], 'planned again', 'it is perpetual and every milestone is terminal'),
    edge('active', 'done', ['forge-sync'], 'last milestone finished', 'every milestone is terminal, it is not perpetual and no improvement loop of it runs'),
    edge('paused', 'done', ['owner'], 'ended by the owner', 'none'),
  ],
};

const pullRequest: Machine = {
  title: 'Pull request',
  stored: false,
  source: 'the forge: state, checks, reviews and labels',
  states: [
    { id: 'open', meaning: 'waits for checks or for a reviewer' },
    { id: 'checks-failing', meaning: 'a check failed or the branch conflicts' },
    { id: 'in-review', meaning: 'a review is running' },
    { id: 'changes-requested', meaning: 'the verdict asks for a fix' },
    { id: 'mergeable', meaning: 'approved with green checks' },
    { id: 'held', meaning: 'waits for a person' },
    { id: 'stale', meaning: 'no activity past the age limit' },
    { id: 'superseded', meaning: 'another pull request finished its issue' },
    { id: 'merged', meaning: 'landed' },
    { id: 'closed', meaning: 'closed without a merge' },
  ],
  initial: ['open'],
  terminal: ['merged', 'closed'],
  edges: [
    edge('open', 'checks-failing', ['forge'], 'check failed', 'the result is for the current head'),
    edge('checks-failing', 'open', ['orchestrator'], 'fix pushed', 'the claim is still held'),
    edge('open', 'in-review', ['orchestrator'], 'reviewer dispatched', 'checks are green'),
    edge('in-review', 'changes-requested', ['orchestrator'], 'verdict NEEDS_CHANGES', 'the verdict is for the current head'),
    edge('changes-requested', 'in-review', ['orchestrator'], 'fix pushed', 'the claim is still held'),
    edge('in-review', 'mergeable', ['orchestrator'], 'verdict LGTM', 'the verdict is for the current head and checks are green'),
    edge('mergeable', 'open', ['forge'], 'head moved', 'a new commit makes the verdict stale'),
    edge('mergeable', 'merged', ['orchestrator', 'owner'], 'merge', 'the claim is still held and the merge gate passes'),
    edge('open', 'held', ['orchestrator', 'owner'], 'owner gate', 'a hold label or note is set'),
    edge('held', 'open', ['owner'], 'answered', 'the hold is removed'),
    edge('open', 'stale', ['forge-sync'], 'age limit passed', 'not held, own lane'),
    edge('stale', 'open', ['orchestrator'], 'adopted', 'its issue is still queued'),
    edge('stale', 'closed', ['forge-sync'], 'hygiene pass', 'its issue is no longer queued'),
    edge('open', 'superseded', ['forge-sync'], 'issue finished by another pull request', 'the issue is terminal'),
    edge('superseded', 'closed', ['forge-sync'], 'hygiene pass', 'own lane, not held'),
    edge('open', 'closed', ['owner'], 'closed by a person', 'none'),
  ],
};

const claim: Machine = {
  title: 'Claim',
  stored: false,
  source: 'the claim ref on the forge',
  states: [
    { id: 'free', meaning: 'nobody holds it' },
    { id: 'held', meaning: 'one holder, renewed within the lease' },
    { id: 'expired', meaning: 'not renewed within the lease' },
  ],
  initial: ['free'],
  terminal: [],
  edges: [
    edge('free', 'held', ['claim'], 'acquired', 'the forge accepted the create-only push'),
    edge('held', 'held', ['claim'], 'renewed', 'the ref did not move since the holder read it'),
    edge('held', 'free', ['claim'], 'released', 'the caller is the holder'),
    edge('held', 'expired', ['session'], 'lease passed', 'no renewal'),
    edge('expired', 'held', ['claim'], 'renewed by its holder, or taken over', 'another holder waits for the grace period'),
  ],
};

const session: Machine = {
  title: 'Session',
  stored: false,
  source: 'the peer registry heartbeat',
  states: [
    { id: 'live', meaning: 'its heartbeat is younger than the lease' },
    { id: 'orphaned', meaning: 'its heartbeat is older than the lease' },
    { id: 'ended', meaning: 'stopped cleanly' },
  ],
  initial: ['live'],
  terminal: ['ended'],
  edges: [
    edge('live', 'orphaned', ['session'], 'crashed or lost', 'the lease passed without a heartbeat'),
    edge('live', 'ended', ['session'], 'stopped', 'no worker is left running'),
    edge('orphaned', 'live', ['session'], 'resumed', 'a session continues from the phase, branch and pull request of each entry'),
  ],
};

export const MACHINES = { issue, phase, milestone, initiative, pull_request: pullRequest, claim, session } as const satisfies Record<string, Machine>;
export type MachineName = keyof typeof MACHINES;

export const statesOf = (name: MachineName): string[] => MACHINES[name].states.map((s) => s.id);
export const terminalOf = (name: MachineName): readonly string[] => MACHINES[name].terminal;
export const edgesFrom = (name: MachineName, from: string): string[] => MACHINES[name].edges.filter((e) => e.from === from).map((e) => e.to);
export const isDeclaredEdge = (name: MachineName, from: string, to: string): boolean => edgesFrom(name, from).includes(to);

/** A move the lifecycle does not declare; `issues` are the issue numbers it touches. */
export type Refusal = { machine: MachineName; id: string; from: string; to: string; issues: number[]; reason: string };

const asObject = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The refusal of `from` to `to`, or null when the move is declared or `from` is no declared state (a legacy or missing value). */
const refusalOf = (machine: MachineName, id: string, label: string, from: unknown, to: unknown, issues: number[]): Refusal | null => {
  const states = statesOf(machine);
  if (typeof from !== 'string' || typeof to !== 'string' || from === to || !states.includes(from) || isDeclaredEdge(machine, from, to)) return null;
  const allowed = edgesFrom(machine, from).filter((s) => s !== from);
  const step = allowed.find((s) => isDeclaredEdge(machine, s, to));
  const why = allowed.length ? ` (allowed: ${allowed.join(', ')})${step ? `. Write ${step} first, then ${to}` : ''}` : `: ${from} is final`;
  return { machine, id, from, to, issues, reason: `${label} ${from} cannot become ${to}${why}` };
};

/**
 * The moves between two versions of `queue.json` that no edge declares. Only what changed is judged: a new entry,
 * a removed one and a live value outside the enums pass, so an old queue stays writable and migratable.
 */
export function queueRefusals(before: unknown, after: unknown): Refusal[] {
  const out: Refusal[] = [];
  const add = (r: Refusal | null): boolean => (r ? out.push(r) > 0 : false);

  const was = asObject(asObject(before).issues);
  for (const [n, raw] of Object.entries(asObject(asObject(after).issues))) {
    if (!(n in was)) continue;
    const old = asObject(was[n]);
    const now = asObject(raw);
    const at = `queue entry #${n}:`;
    if (add(refusalOf('issue', `#${n}`, `${at} status`, old.status, now.status, [Number(n)]))) continue;
    if (terminalOf('issue').includes(String(old.status)) && now.status === undefined) {
      out.push({ machine: 'issue', id: `#${n}`, from: String(old.status), to: '(none)', issues: [Number(n)], reason: `${at} status ${old.status} is final and cannot be removed` });
      continue;
    }
    if (terminalOf('issue').includes(String(old.status))) add(refusalOf('phase', `#${n}`, `${at} phase`, old.phase, now.phase, [Number(n)]));
    if (now.phase === 'done' && (old.phase !== 'done' || old.status !== now.status) && (now.status === 'ready' || now.status === 'in-flight')) {
      out.push({ machine: 'phase', id: `#${n}`, from: String(old.phase), to: 'done', issues: [Number(n)], reason: `${at} phase done needs a finished or blocked entry, but its status is ${now.status}` });
    }
  }

  const initiativesBefore = asObject(asObject(before).initiatives);
  for (const [id, raw] of Object.entries(asObject(asObject(after).initiatives))) {
    if (!(id in initiativesBefore)) continue;
    const old = asObject(initiativesBefore[id]);
    const now = asObject(raw);
    const milestones = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(asObject) : []);
    const members = (m: Record<string, unknown>): number[] => (Array.isArray(m.issues) ? (m.issues as number[]) : []);
    add(refusalOf('initiative', id, `initiative ${id}: status`, old.status, now.status, [...new Set(milestones(now.milestones).flatMap(members))]));
    for (const m of milestones(now.milestones)) {
      const prev = milestones(old.milestones).find((x) => x.id === m.id);
      if (prev) add(refusalOf('milestone', `${id}/${String(m.id)}`, `milestone ${id}/${String(m.id)}: status`, prev.status, m.status, members(m)));
    }
  }
  return out;
}
