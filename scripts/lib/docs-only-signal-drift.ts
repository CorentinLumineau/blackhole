// Leg G of the audit-module check (audit-modules.check.ts): the implementer gate and module 08 both
// state every signal of `DOCS_ONLY_DECLARED_SIGNALS`.

import { DOCS_ONLY_DECLARED_SIGNALS } from './audit-module-triggers.ts';

export const DOCS_ONLY_GATE = 'src/references/gates/06-execution-mode.md';
export const DOCS_ONLY_MODULE_FILE = '08-docs-only-execution-mode.md';

// The gate states its trigger before the first mode bullet; a signal named further down selects nothing.
export const findDocsOnlySignalDrift = (gateSrc: string, moduleSrc: string): string[] => {
  const trigger = gateSrc.split(/^\*\s+\*\*`standard`\*\*/m)[0].split(/\r?\n/);
  const detection = moduleSrc.split(/\r?\n/).find((line) => line.includes('**Detection')) ?? '';
  return DOCS_ONLY_DECLARED_SIGNALS.flatMap((s) => [
    ...(trigger.includes(s.gate) ? [] : [`${DOCS_ONLY_GATE}: trigger does not state the docs-only signal ${s.gate}`]),
    ...(detection.includes(s.reviewer) ? [] : [`${DOCS_ONLY_MODULE_FILE}: § Detection no longer declares ${s.reviewer}`]),
  ]);
};
