import { errorLine } from '../error-line.ts';
import type { StackMergeMode } from '../merge-modes.ts';

// Whether one pull request can land now (ADR-147 § 2 and § 3): every gate runs on one head, and the first that does not
// pass is the answer. Nothing here writes, and nothing that could not be read ever passes.

/** ADR-147 § 3, in order. The answer names the first gate of this list that did not pass, in whatever order the gates were given. */
export const GATE_ORDER = [
  'hold',
  'review',
  'external-review',
  'stack',
  'mergeable',
  'children',
  'base',
  'ci',
  'target',
  'staged',
  'link',
  'claim',
  'risk',
] as const;
/** The name of one gate of `GATE_ORDER`. */
export type GateName = (typeof GATE_ORDER)[number];

/** `wait`: ask again later. `hold`: the owner decides. `delegate`: the branch must change, with the `command` to run when there is one. `refuse`: it cannot land as it is. */
export type Outcome = { answer: 'pass' } | { answer: 'wait' | 'hold' | 'delegate' | 'refuse'; code: string; reason: string; command?: string };
/** One named check of a land request; a `run` that throws is answered `wait`. */
export type Gate = { name: GateName; run: () => Outcome | Promise<Outcome> };

/** `pull-request` stands for the checks before the gates: it could be read, is open and is no draft. */
export type GateResult = { gate: GateName | 'pull-request' } & Outcome;

/** What the engine itself reads of a pull request; a forge row has these fields. */
export type LandPr = { headRefOid?: string; baseRefName?: string; state: 'OPEN' | 'CLOSED' | 'MERGED'; draft?: boolean };

/** Whether one pull request can land, and what every gate that ran said. */
export type LandAnswer = {
  pr: number;
  /** The one commit every gate judged; null when the pull request could not be read. */
  head: string | null;
  base: string | null;
  mode: StackMergeMode;
  issues: number[];
  answer: 'merge' | Exclude<Outcome['answer'], 'pass'>;
  /** The gate the answer comes from; absent on `merge`, as is `reason`. */
  gate?: GateResult['gate'];
  reason?: string;
  command?: string;
  gates: GateResult[];
};

/** What `evaluateLand` is asked: the pull request, how it would merge, and how to read it and build its gates. */
export type LandRequest<P extends LandPr> = {
  pr: number;
  mode: StackMergeMode;
  issues: number[];
  readPr: () => P | Promise<P>;
  gatesOf: (pr: P, head: string) => Gate[];
};

const unreadable = (error: unknown): Outcome => ({ answer: 'wait', code: 'unreadable', reason: errorLine(error) });

const runGate = async ({ name, run }: Gate): Promise<GateResult> => {
  try {
    return { gate: name, ...(await run()) };
  } catch (error) {
    return { gate: name, ...unreadable(error) };
  }
};

/** Why no gate needs to run, or null. */
const stateOutcome = (pr: LandPr): Outcome | null => {
  if (pr.state !== 'OPEN') return { answer: 'refuse', code: 'closed', reason: `the pull request is ${pr.state.toLowerCase()}` };
  return pr.draft ? { answer: 'wait', code: 'draft', reason: 'the pull request is a draft' } : null;
};

/** Runs every gate on the one head `readPr` names and answers with the first of `GATE_ORDER` that did not pass. It writes nothing. */
export async function evaluateLand<P extends LandPr>({ pr, mode, issues, readPr, gatesOf }: LandRequest<P>): Promise<LandAnswer> {
  const answerOf = (head: string | null, base: string | null, gates: GateResult[]): LandAnswer => {
    const known = { pr, head, base, mode, issues };
    for (const result of gates) {
      if (result.answer === 'pass') continue;
      const { gate, answer, reason, command } = result;
      return { ...known, answer, gate, reason, ...(command === undefined ? {} : { command }), gates };
    }
    return { ...known, answer: 'merge', gates };
  };

  let row: P;
  let head: string;
  let base: string;
  let gates: Gate[];
  try {
    row = await readPr();
    if (!row.headRefOid || !row.baseRefName) throw new Error('the pull request names no head commit or no base branch');
    [head, base] = [row.headRefOid, row.baseRefName];
    const stopped = stateOutcome(row);
    if (stopped) return answerOf(head, base, [{ gate: 'pull-request', ...stopped }]);
    gates = gatesOf(row, head).toSorted((a, b) => GATE_ORDER.indexOf(a.name) - GATE_ORDER.indexOf(b.name));
  } catch (error) {
    return answerOf(null, null, [{ gate: 'pull-request', ...unreadable(error) }]);
  }

  const results: GateResult[] = [];
  for (const gate of gates) results.push(await runGate(gate));
  return answerOf(head, base, results);
}
