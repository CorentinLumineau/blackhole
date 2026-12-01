import * as fs from 'fs';
import * as path from 'path';
import { findMissingGateMarkers } from '../lib/check-common.ts';
import { hasArgvFlagsAdoptionInContent } from './argv-flags-adoption.check.ts';
import { read, root, type CheckResult } from './check-utils.ts';

/** Required Step 3 markers keeping the planner's doc-related invocation advisory and gated. */
export const PLANNER_DOC_RELATED_MARKERS = [
  'scripts/doc-related.ts',
  'docs_governance.companion_files',
  'advisory',
  'never blocking, never auto-applied',
];

const CLI_REL_PATH = 'scripts/doc-related.ts';

/** Evaluates both grounding legs (planner prompt markers and CLI `parseFlags` adoption). */
export const evaluateDocRelatedGrounding = (
  plannerContent: string,
  cliContent: string | null,
): CheckResult => {
  const errors: string[] = [];

  for (const marker of findMissingGateMarkers(plannerContent, PLANNER_DOC_RELATED_MARKERS)) {
    errors.push(`src/agents/planner.md missing "${marker}"`);
  }

  if (cliContent === null) {
    errors.push(`${CLI_REL_PATH} missing`);
  } else if (!hasArgvFlagsAdoptionInContent(cliContent)) {
    errors.push(`${CLI_REL_PATH} must import and call parseFlags`);
  }

  return errors.length
    ? { id: 'V-DOC-REL-01', ok: false, detail: errors.join('; ') }
    : { id: 'V-DOC-REL-01', ok: true };
};

const checkDocRelatedGrounding = (): CheckResult => {
  const plannerContent = read('src/agents/planner.md');
  const cliAbs = path.join(root, CLI_REL_PATH);
  const cliContent = fs.existsSync(cliAbs) ? fs.readFileSync(cliAbs, 'utf-8') : null;
  return evaluateDocRelatedGrounding(plannerContent, cliContent);
};

/** Domain verify entrypoint validating planner doc-related grounding. */
export const runChecks = (): CheckResult[] => [checkDocRelatedGrounding()];
