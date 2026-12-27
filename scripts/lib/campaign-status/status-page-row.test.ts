import { describe, expect, test } from 'bun:test';
import { STATUS_COMMAND } from './cli.ts';
import { isProbeFresh, probeAgeMinutes, PROBE_FRESH_MINUTES, statusPageRow, type StatusPageInput } from './status-page-row.ts';

const NOW_ISO = '2026-11-13T09:30:00.000Z';
const URL = 'https://claude.ai/code/artifact/abc';
const PAGE: StatusPageInput = {
  enabled: true,
  publishExpected: true,
  artifact: { url: URL, kind: 'data', template_version: 4, last_probe: { at: '2026-11-13T09:25:00.000Z', ok: true, url: URL } },
  templateVersion: 4,
  nowIso: NOW_ISO,
};

test('a probe counts as fresh under 10 minutes', () => {
  expect(PROBE_FRESH_MINUTES).toBe(10);
});

describe('isProbeFresh and probeAgeMinutes', () => {
  test('truncates both timestamps to whole seconds across the 10-minute boundary', () => {
    // 599,200 ms raw, 10 whole minutes -> stale
    const staleProbe = { at: '2026-11-17T09:50:00.900Z', ok: true, url: URL };
    expect(probeAgeMinutes(staleProbe, '2026-11-17T10:00:00.100Z')).toBe(10);
    expect(isProbeFresh(staleProbe, '2026-11-17T10:00:00.100Z')).toBe(false);

    // 599,800 ms raw, 9m59s whole seconds -> fresh
    const freshProbe = { at: '2026-11-17T09:50:00.100Z', ok: true, url: URL };
    expect(probeAgeMinutes(freshProbe, '2026-11-17T09:59:59.900Z')).toBe(599 / 60);
    expect(isProbeFresh(freshProbe, '2026-11-17T09:59:59.900Z')).toBe(true);
  });

  test('returns NaN / false for null, undefined, or invalid probe timestamps', () => {
    expect(probeAgeMinutes(null, NOW_ISO)).toBeNaN();
    expect(isProbeFresh(null, NOW_ISO)).toBe(false);
    expect(isProbeFresh(undefined, NOW_ISO)).toBe(false);
    expect(isProbeFresh({ at: 'invalid', ok: true, url: URL }, NOW_ISO)).toBe(false);
  });
});

describe('the Status page row', () => {
  const at = (minutesAgo: number) => new Date(Date.parse(NOW_ISO) - minutesAgo * 60_000).toISOString();
  const page = (over: Partial<StatusPageInput>): StatusPageInput => ({ ...PAGE, ...over });

  test('disabled', () => {
    const row = statusPageRow(page({ enabled: false }));
    expect(row.value).toBe('off (status_page.enabled is false)');
    expect(row.consequence).toBe(`No page is published; follow the run with ${STATUS_COMMAND}.`);
    expect(row.probe_needed).toBeUndefined();
  });

  test('the host publishes none', () => {
    const row = statusPageRow(page({ publishExpected: false }));
    expect(row.value).toBe('none on this host');
    expect(row.consequence).toBe(`This host has no artifact tool; follow the run with ${STATUS_COMMAND}.`);
    expect(row.adjustable).toBe(false);
  });

  test('never published', () => {
    const row = statusPageRow(page({ artifact: null }));
    expect(row.value).toBe('never published');
    expect(row.consequence).toBe('A new page is published before the first spawn.');
    expect(row.probe_needed).toBeUndefined();
  });

  test('valid JSON artifact with missing, empty, or non-string url is treated as never published', () => {
    for (const artifact of [{}, { url: '' }, { url: '   ' }, { url: 42 as unknown as string }]) {
      const row = statusPageRow(page({ artifact }));
      expect(row.value).toBe('never published');
      expect(row.probe_needed).toBeUndefined();
    }
  });

  test('corrupt status-artifact.json renders an unreadable state instead of never published', () => {
    const row = statusPageRow(page({ artifact: null, artifactError: 'status-artifact.json: JSON Parse error' }));
    expect(row.value).toContain('unreadable');
    expect(row.value).toContain('status-artifact.json');
    expect(row.value).not.toBe('never published');
    expect(row.consequence).toContain('corrupt');
    expect(row.options?.map((o) => o.label)).toEqual(['Reuse another', 'Publish new']);
    expect(row.probe_needed).toBeUndefined();
  });

  test('probe ok and fresh (under 10 min)', () => {
    const row = statusPageRow(page({ artifact: { url: URL, template_version: 4, last_probe: { at: at(9), ok: true, url: URL } } }));
    expect(row.value).toBe(`${URL} · reachable (probed 9 min ago) · template v4`);
    expect(row.consequence).toBe('The stored page opens from this account and is refreshed at every checkpoint.');
    expect(row.options?.map((o) => o.label)).toEqual(['Accept', 'Reuse another', 'Publish new']);
    expect(row.probe_needed).toBeUndefined();
  });

  test('a probe recorded within the same second as a whole-second summary clock counts as fresh', () => {
    // The summary floors its clock to whole seconds; status-probe.ts records milliseconds.
    const sameSecond = new Date(Date.parse(NOW_ISO) + 400).toISOString();
    const row = statusPageRow(page({ artifact: { url: URL, template_version: 4, last_probe: { at: sameSecond, ok: true, url: URL } } }));
    expect(row.value).toBe(`${URL} · reachable (probed 0 min ago) · template v4`);
    expect(row.probe_needed).toBeUndefined();
  });

  test('a probe dated a whole second or more after the clock is not fresh', () => {
    const later = new Date(Date.parse(NOW_ISO) + 1_400).toISOString();
    const row = statusPageRow(page({ artifact: { url: URL, template_version: 4, last_probe: { at: later, ok: true, url: URL } } }));
    expect(row.value).toBe(`${URL} · not probed · template v4`);
    expect(row.probe_needed).toEqual({ url: URL });
  });

  test('probe failed: offers reuse-another or publish-new', () => {
    const row = statusPageRow(page({ artifact: { url: URL, template_version: 4, last_probe: { at: at(2), ok: false, url: URL, reason: 'not found' } } }));
    expect(row.value).toBe(`${URL} · NOT reachable: not found · template v4`);
    expect(row.consequence).toBe('The stored page does not open from this account: reuse another artifact or publish a new one.');
    expect(row.options?.map((o) => o.label)).toEqual(['Reuse another', 'Publish new']);
  });

  test('not probed: carries probe_needed.url (no probe, null probe, an old probe, or a probe of another URL)', () => {
    for (const last_probe of [undefined, null, { at: at(11), ok: true, url: URL }, { at: at(1), ok: true, url: 'https://claude.ai/code/artifact/other' }]) {
      const row = statusPageRow(page({ artifact: { url: URL, template_version: 4, last_probe } }));
      expect(row.value).toBe(`${URL} · not probed · template v4`);
      expect(row.probe_needed).toEqual({ url: URL });
      expect(row.consequence).toBe('Probe the stored page (ArtifactData list of datasets) and re-run the summary before the first spawn.');
    }
  });

  test("stale template: adds 'refresh template'", () => {
    const row = statusPageRow(page({ artifact: { url: URL, template_version: 3, last_probe: { at: at(1), ok: true, url: URL } } }));
    expect(row.value).toBe(`${URL} · reachable (probed 1 min ago) · template v3, refresh template to v4`);
    expect(row.options?.map((o) => o.label)).toEqual(['Accept', 'Reuse another', 'Publish new', 'Refresh template']);
  });
});

