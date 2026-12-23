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

test('issue 2869: the low-ROI halt spares BLOCK/HIGH bugs and owner pins and has a return the orchestrator parks', () => {
  const planner = readFileSync(join(import.meta.dir, '..', 'src', 'agents', 'planner.md'), 'utf8');
  const step = planner.match(/^5\. \*\*Verify Pareto Gating\*\*.*$/m)![0];
  for (const part of ['`BLOCK` or `HIGH`', '`user_queue_order`', '`failing_checks: ["low_roi"]`']) expect(step).toContain(part);
  expect(ref('worker-schemas.md')).toMatch(/^- `low_roi` — /m);
  const handling = ref('phase-plan.md').match(/^`failing_checks` includes `low_roi`.*$/m)?.[0] ?? '';
  for (const part of ['`notes: awaiting-user-clarification: low ROI`', '`user_queue_order`', 'close the issue']) expect(handling).toContain(part);
});

test('issue 2869: the planner prompt does not deny research a documentation target', () => {
  const planner = readFileSync(join(import.meta.dir, '..', 'src', 'agents', 'planner.md'), 'utf8');
  expect(planner).not.toMatch(/`research`\s+has\s+no/);
});
