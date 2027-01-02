// Leg G of the audit-module check (audit-modules.check.ts): the implementer gate, module 08 and the
// module 08 predicate state the docs-only signals of `DOCS_ONLY_DECLARED_SIGNALS` and no others.

import { AUDIT_MODULE_TRIGGERS, DOCS_ONLY_DECLARED_SIGNALS, DOCS_ONLY_GATE_LEAD } from './audit-module-triggers.ts';

export const DOCS_ONLY_GATE = 'src/references/gates/06-execution-mode.md';
export const DOCS_ONLY_MODULE_FILE = '08-docs-only-execution-mode.md';

// Only the gate's text before its first mode bullet states the trigger, and it is matched by whole
// line, so a reworded or negated sentence fails. The predicate is a disjunction of the listed
// signals and the plan-less fallback, so it holds one `||` per listed signal.
export const findDocsOnlySignalDrift = (
  gateSrc: string,
  moduleSrc: string,
  predicate: (...args: never[]) => boolean = AUDIT_MODULE_TRIGGERS[DOCS_ONLY_MODULE_FILE],
): string[] => {
  const trigger = gateSrc.split(/^\*\s+\*\*`standard`\*\*/m)[0].split('\n');
  const detection = moduleSrc.split('\n').find((line) => line.includes('**Detection')) ?? '';
  const disjuncts = predicate.toString().split('||').length - 1;
  return [
    ...(trigger.includes(DOCS_ONLY_GATE_LEAD) ? [] : [`${DOCS_ONLY_GATE}: trigger does not open with the line ${DOCS_ONLY_GATE_LEAD}`]),
    ...DOCS_ONLY_DECLARED_SIGNALS.flatMap((s) => [
      ...(trigger.includes(s.gate) ? [] : [`${DOCS_ONLY_GATE}: trigger does not state the docs-only signal ${s.gate}`]),
      ...(detection.includes(s.reviewer) ? [] : [`${DOCS_ONLY_MODULE_FILE}: § Detection no longer declares ${s.reviewer}`]),
    ]),
    ...(disjuncts === DOCS_ONLY_DECLARED_SIGNALS.length
      ? []
      : [`${DOCS_ONLY_MODULE_FILE}: predicate holds on ${disjuncts} signal(s), DOCS_ONLY_DECLARED_SIGNALS lists ${DOCS_ONLY_DECLARED_SIGNALS.length}`]),
  ];
};
