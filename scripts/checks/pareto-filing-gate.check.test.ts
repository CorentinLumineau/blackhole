import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { read } from './check-utils.ts';
import { parseVcodeTableRows } from '../lib/check-common.ts';
import { KNOWN_SEVERITY_EXEMPTIONS } from './vcode-severity-sync.check.ts';
import { findVcodeRow, parseVcodeRules, runChecks, scanStaleGateCites } from './pareto-filing-gate.check.ts';

// Issue #586 — pareto-filing-gate.check.ts: pins the ADR-022 split — V-PARETO-02 WARN discovery
// label vs V-PARETO-03 BLOCK filing gate.

describe('pareto-filing-gate SSOT table', () => {
  const rows = parseVcodeTableRows(read('src/references/blackhole-vcodes.md'));

  test('V-PARETO-02 SSOT severity is WARN', () => {
    expect(findVcodeRow(rows, 'V-PARETO-02')?.severity).toBe('WARN');
  });

  test('V-PARETO-03 exists with severity BLOCK and gate description', () => {
    const vcodes = read('src/references/blackhole-vcodes.md');
    const row = findVcodeRow(parseVcodeTableRows(vcodes), 'V-PARETO-03');
    const rule = parseVcodeRules(vcodes).get('V-PARETO-03') ?? '';
    expect(row?.severity).toBe('BLOCK');
    expect(rule).toMatch(/Priority/);
    expect(rule).toMatch(/>=\s*30/);
  });
});

describe('pareto-filing-gate prose cites', () => {
  test('phase-loop.md kaizen gate step cites V-PARETO-03 for Priority >= 30', () => {
    const content = read('src/references/phase-loop.md');
    expect(content).toMatch(/Apply `V-PARETO-03`.*Priority = Gain \* \(11 - Effort\) >= 30/);
    expect(content).not.toMatch(/Apply `V-PARETO-02`.*Priority = Gain \* \(11 - Effort\) >= 30/);
  });

  test('no stale V-PARETO-02 filing-gate cites under src/', () => {
    expect(scanStaleGateCites([])).toEqual([]);
  });
});

describe('vcode-severity-sync exemption removal (#567)', () => {
  test('KNOWN_SEVERITY_EXEMPTIONS is empty after the split', () => {
    expect(KNOWN_SEVERITY_EXEMPTIONS).toEqual([]);
  });
});

describe('runChecks integration', () => {
  test('all pareto-filing-gate checks pass on the live tree', () => {
    expect(runChecks().every((r) => r.ok)).toBe(true);
  });
});

describe('runChecks failures', () => {
  const withDocs = (edit: (file: string, content: string) => string) => {
    const realRead = fs.readFileSync;
    const spy = spyOn(fs, 'readFileSync').mockImplementation(((file: string, enc: BufferEncoding) => edit(String(file), realRead(file, enc) as string)) as never);
    try {
      return Object.fromEntries(runChecks().map((r) => [r.id, r]));
    } finally {
      spy.mockRestore();
    }
  };

  test('missing table rows and a missing phase-loop cite fail with their reason', () => {
    const res = withDocs((file, content) => {
      if (file.endsWith('blackhole-vcodes.md')) return content.replace(/^\| V-PARETO-0[23] .*$/gm, '');
      return file.endsWith('phase-loop.md') ? 'nothing' : content;
    });
    expect(res['V-PARETOGATE-01']).toMatchObject({ ok: false, detail: 'V-PARETO-02 row missing from SSOT table' });
    expect(res['V-PARETOGATE-02']).toMatchObject({ ok: false, detail: 'V-PARETO-03 row missing from SSOT table' });
    expect(res['V-PARETOGATE-03']).toMatchObject({ ok: false, detail: 'phase-loop.md kaizen gate step must cite V-PARETO-03 for Priority >= 30' });
  });

  test('a wrong severity fails both table rules', () => {
    const res = withDocs((file, content) =>
      file.endsWith('blackhole-vcodes.md')
        ? content.replace(/^(\| V-PARETO-02 .*)\bWARN\b/m, '$1BLOCK').replace(/^(\| V-PARETO-03 .*?)\bBLOCK\b/m, '$1WARN')
        : content,
    );
    expect(res['V-PARETOGATE-01'].ok).toBe(false);
    expect(res['V-PARETOGATE-02']).toMatchObject({ ok: false, detail: 'V-PARETO-03 must be BLOCK with Priority >= 30 filing-gate description' });
  });
});
