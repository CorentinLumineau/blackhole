import { describe, expect, test } from 'bun:test';
import { STATUS_COMMAND } from './cli.ts';
import { statusPageRow } from './status-page-row.ts';

describe('the Status page row', () => {
  test('disabled', () => {
    const row = statusPageRow({ enabled: false });
    expect(row.value).toBe('off (status_page.enabled is false)');
    expect(row.consequence).toBe(`No static HTML page is generated; follow the run with ${STATUS_COMMAND}.`);
    expect(row.adjustable).toBe(true);
  });

  test('enabled (static HTML)', () => {
    const row = statusPageRow({ enabled: true });
    expect(row.value).toBe('on (static HTML · .blackhole/.tmp/status.html)');
    expect(row.consequence).toBe('Regenerated at launch and every checkpoint write (campaign-status.ts --html).');
    expect(row.adjustable).toBe(true);
  });
});
