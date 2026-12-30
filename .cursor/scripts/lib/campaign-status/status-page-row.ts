import { STATUS_COMMAND } from './cli.ts';
import type { LaunchRow } from './types.ts';

// The launch summary's Status page row: whether the static HTML status page (`.blackhole/.tmp/status.html`)
// is enabled in config (`status_page.enabled`). Pure.

export type StatusPageInput = {
  /** `status_page.enabled` (default true). */
  enabled: boolean;
};

/** The Status page row for static `--html` generation (on or off). */
export function statusPageRow(p: StatusPageInput): LaunchRow {
  const base = { key: 'status_page' as const, label: 'Status page', header: 'Status page', adjustable: true };
  if (!p.enabled) {
    return { ...base, value: 'off (status_page.enabled is false)', consequence: `No static HTML page is generated; follow the run with ${STATUS_COMMAND}.` };
  }
  return {
    ...base,
    value: 'on (static HTML · .blackhole/.tmp/status.html)',
    consequence: 'Regenerated at launch and every checkpoint write (campaign-status.ts --html).',
  };
}
