import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { headingSectionsOnce } from './lib/markdown-headings.ts';

const ref = (name: string) => readFileSync(join(import.meta.dir, '..', 'src', 'references', name), 'utf8');

// Outside the campaign-chains workflow the critic runs only because these documents tell the orchestrator to run it.
test('the plan phase and the planner gate send every orchestrator to the plan critic', () => {
  expect(ref('phase-plan.md')).toMatch(/^- \[ \] Standard or group plan: run the plan critic.*`orchestrator-dispatch\.md` § Plan Critic/m);
  expect(ref('orchestrator-delegation.md')).toMatch(/^5\. \*\*Plan critic recorded\*\*/m);
});

test('the dispatch section gives the due step, an isolated prompt, one revision and the record step, in that order', () => {
  const { primary } = headingSectionsOnce(ref('orchestrator-dispatch.md'), (h) => h.text === 'Plan Critic', () => false);
  const at = ['plan-critic.ts due', 'no planner return, route, brief or summary', 'spawn `planner` once to revise', 'There is no third', 'plan-critic.ts record'].map((part) => primary!.text.indexOf(part));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});

test('issue 2869: the low-ROI halt is limited, asked once through the park path, and marked on the entry', () => {
  const planner = readFileSync(join(import.meta.dir, '..', 'src', 'agents', 'planner.md'), 'utf8');
  const step = planner.match(/^5\. \*\*Verify Pareto Gating\*\*.*$/m)![0];
  for (const part of ['Quick and Standard tracks only', '`BLOCK` or `HIGH`', '`user_queue_order`', '`low_roi_asked`', '`adoption`', '`failing_checks: ["low_roi"]`']) expect(step).toContain(part);
  expect(ref('worker-schemas.md')).toMatch(/^- `low_roi` — /m);
  const handling = ref('phase-plan.md').match(/^`failing_checks` includes `low_roi`.*$/m)?.[0] ?? '';
  for (const part of ['`low_roi_asked: true`', '`askOrPark()`', '`ask --owner-gated`', '"Keep: plan it anyway|Archive: close the issue"', 'notes: awaiting-owner-on-return', 'notes: awaiting-user-clarification: low ROI', 'close the issue on the forge', 'Keep sets `status: ready`, `notes: null`']) expect(handling).toContain(part);
  expect(handling).not.toContain('user_queue_order');
  expect(ref('queue-dag.md')).toMatch(/^\| `low_roi_asked` \|/m);
});

test('issue 2869: the planner prompt does not deny research a documentation target', () => {
  const planner = readFileSync(join(import.meta.dir, '..', 'src', 'agents', 'planner.md'), 'utf8');
  expect(planner).not.toMatch(/`research`\s+has\s+no/);
});

test('issue 2869: the decide round and the blocked escalation know the low-ROI question', () => {
  const parking = ref('decision-parking.md');
  expect(parking).toMatch(/PR and BR cards offer \*\*Approve\*\* \/ \*\*Hold\*\*, except a low-ROI/);
  expect(parking).toMatch(/Low-ROI question[\s\S]*?`notes: null`[\s\S]*?close the issue[\s\S]*?never promote/);
  const orchestrator = readFileSync(join(import.meta.dir, '..', 'src', 'agents', 'orchestrator.md'), 'utf8');
  expect(orchestrator.match(/^\*\s+\*\*Blocked-Iteration Escalation\*\*.*$/m)![0]).toContain('`low_roi_asked`');
});
