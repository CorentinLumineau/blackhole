import * as fs from 'fs';
import * as path from 'path';
import { read, root, type CheckResult } from './check-utils.ts';
import { findMissingGateMarkers } from '../lib/check-common.ts';

// Grounding check for the advisory documentation lookup: the planner prompt must keep naming the
// script and its advisory contract, and the CLI must keep parsing flags through the shared
// parser. Same non-formal grounding namespace as design-track.check.ts's V-DESIGN-0x ids.
export const PLANNER_DOC_RELATED_REQUIRED_MARKERS = [
  'scripts/doc-related.ts',
  'never auto-applied',
  'never blocking',
];

export const CLI_PATH = 'scripts/doc-related.ts';

export const findDocRelatedGroundingErrors = (plannerContent: string, cliContent: string | null): string[] => [
  ...findMissingGateMarkers(plannerContent, PLANNER_DOC_RELATED_REQUIRED_MARKERS).map(
    (m) => `planner.md missing "${m}"`,
  ),
  ...(cliContent === null
    ? [`${CLI_PATH} does not exist`]
    : /import\s*\{[^}]*\bparseFlags\b[^}]*\}\s*from\s*['"][^'"]*argv-flags/.test(cliContent)
      ? []
      : [`${CLI_PATH} does not import parseFlags from argv-flags`]),
];

const checkDocRelatedGrounding = (): CheckResult => {
  const cliAbs = path.join(root, CLI_PATH);
  const cli = fs.existsSync(cliAbs) ? fs.readFileSync(cliAbs, 'utf-8') : null;
  const errors = findDocRelatedGroundingErrors(read('src/agents/planner.md'), cli);
  return errors.length
    ? { id: 'V-DOCRELATED-01', ok: false, detail: errors.join('; ') }
    : { id: 'V-DOCRELATED-01', ok: true };
};

// Domain entrypoint — see agents.check.ts's runChecks doc comment for the shared contract.
export const runChecks = (): CheckResult[] => [checkDocRelatedGrounding()];
