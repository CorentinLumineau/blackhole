import { readScope } from '../../forge-scope.ts';
import { writeGovernanceActive } from '../merge-gate/review-artifact.ts';
import { incidentArmed, parallelMaxOf } from './budget.ts';
import { formatScopeLabel } from './scope-label.ts';
import type { ConfigSummaryInput } from './types.ts';

const enabledLabel = (v: boolean | undefined, dflt: boolean): string =>
  (v ?? dflt) ? 'enabled' : 'disabled';

/**
 * Human-readable summary of the campaign-shaping config fields, for the routine-resume
 * confirmation gate (coordinator.md § Bootstrap preflight). Defaults mirror config-template.md,
 * with one deliberate exception: `merge_mode` has no default (ruling R-002,
 * `documentation/reference/product-principles.md`) — an absent value renders as an explicit
 * unset sentinel rather than silently falling back to `"immediate"`.
 * Deliberately NOT folded into formatDashboard(): `bun run status` runs on every orchestrator
 * turn, and this belongs at launch confirmation only.
 */
export function renderConfigSummary(config: ConfigSummaryInput): string {
  const kz = config.kaizen?.enabled ?? false;

  return [
    '## Campaign configuration',
    '',
    `**Scope:** ${formatScopeLabel(readScope(config), 'markdown')}`,
    `**Merge mode:** ${config.merge_mode ?? 'unset (bootstrap-blocking)'}`,
    `**Parallel max:** ${parallelMaxOf(config)}`,
    `**Kaizen:** ${enabledLabel(kz, false)}`,
    `**Docs governance:** ${enabledLabel(writeGovernanceActive(config.docs_governance), true)}`,
    `**Incident mode:** ${enabledLabel(incidentArmed(config), false)}`,
  ].join('\n');
}
