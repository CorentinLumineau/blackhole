import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import * as doctorFacade from '../../doctor.ts';
import {
  checkConfigExists,
  checkConfigValid,
  checkPipeline,
  checkPrSizing,
  checkRetiredConfigKeys,
  checkVersionBump,
  validateConfigJson,
} from './config-checks.ts';

describe('doctor/config-checks', () => {
  test('validateConfigJson validates required strings and optional forge type', () => {
    expect(validateConfigJson(JSON.stringify({ repo: 'a/b', target_branch: 'main' }))).toEqual({ ok: true });
    expect(validateConfigJson('{')).toEqual({ ok: false, detail: 'invalid JSON' });
    expect(validateConfigJson(JSON.stringify({ repo: 'a/b', target_branch: 'main', forge: 42 }))).toEqual({
      ok: false,
      detail: 'invalid forge: expected a string, or omit it to infer from origin',
    });
  });

  test('validateConfigJson rejects null, arrays, and JSON primitives without throwing', () => {
    for (const raw of ['null', '[]', '"hello"', '42', 'true']) {
      expect(validateConfigJson(raw)).toEqual({
        ok: false,
        detail: 'config must be a JSON object',
      });
    }
  });

  test('checkConfigExists and checkConfigValid handle missing, invalid, and valid files', () => {
    withTempDir('doctor-config-checks-', (dir) => {
      const missing = path.join(dir, 'missing.json');
      expect(checkConfigExists(missing)).toMatchObject({ id: 'D-CONFIG-01', severity: 'BLOCK', ok: false });

      const validFile = path.join(dir, 'valid.json');
      fs.writeFileSync(validFile, JSON.stringify({ repo: 'a/b', target_branch: 'main' }));
      expect(checkConfigExists(validFile)).toEqual({ id: 'D-CONFIG-01', severity: 'BLOCK', ok: true });
      expect(checkConfigValid(validFile)).toEqual({ id: 'D-CONFIG-02', severity: 'BLOCK', ok: true });

      const badFile = path.join(dir, 'bad.json');
      fs.writeFileSync(badFile, JSON.stringify({ repo: 'a/b' }));
      expect(checkConfigValid(badFile)).toMatchObject({ id: 'D-CONFIG-02', severity: 'BLOCK', ok: false });

      const nullFile = path.join(dir, 'null.json');
      fs.writeFileSync(nullFile, 'null');
      expect(checkConfigValid(nullFile)).toEqual({
        id: 'D-CONFIG-02',
        severity: 'BLOCK',
        ok: false,
        detail: 'config must be a JSON object',
      });
    });
  });

  test('checkRetiredConfigKeys warns on unreadable registry or matched retired keys', () => {
    const unreadable = checkRetiredConfigKeys({}, undefined, () => {
      throw new Error('boom');
    });
    expect(unreadable).toEqual({ id: 'D-CONFIG-03', severity: 'WARN', ok: false, detail: 'retired config keys unreadable: boom' });

    const matched = checkRetiredConfigKeys({ old_key: true }, ['old_key']);
    expect(matched).toMatchObject({ id: 'D-CONFIG-03', severity: 'WARN', ok: false });
    expect(matched.detail).toContain('old_key');

    expect(checkRetiredConfigKeys({ repo: 'a/b' }, ['old_key'])).toEqual({ id: 'D-CONFIG-03', severity: 'WARN', ok: true });
  });

  test('checkPrSizing and checkPipeline surface malformed config as WARN', () => {
    expect(checkPipeline({})).toMatchObject({ id: 'D-PIPELINE-01', severity: 'WARN', ok: true });
    expect(checkPipeline({ pipeline: { ci_mode: 'invalid' } })).toMatchObject({ id: 'D-PIPELINE-01', severity: 'WARN', ok: false });
    expect(checkPrSizing({})).toMatchObject({ id: 'D-PRSIZING-01', severity: 'WARN', ok: true });
    expect(checkPrSizing({ wave_scheduling: { pr_sizing: { mode: 'invalid' } } })).toMatchObject({ id: 'D-PRSIZING-01', severity: 'WARN', ok: false });
  });

  test('checkVersionBump checks release.doc existence under repoRoot', () => {
    withTempDir('doctor-version-bump-', (dir) => {
      const missingDoc = checkVersionBump({ release: { version_bump: 'at-cut', doc: 'docs/release.md' } }, dir);
      expect(missingDoc).toEqual({ id: 'D-RELEASE-01', severity: 'WARN', ok: false, detail: 'release.doc: docs/release.md does not exist' });

      fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'docs', 'release.md'), '# Release\n');
      const ok = checkVersionBump({ release: { version_bump: 'at-cut', doc: 'docs/release.md' } }, dir);
      expect(ok).toMatchObject({ id: 'D-RELEASE-01', severity: 'WARN', ok: true });
      expect(ok.detail).toContain('release.doc docs/release.md');
    });
  });

  test('scripts/doctor.ts re-exports public config-check functions', () => {
    expect(doctorFacade.validateConfigJson).toBe(validateConfigJson);
    expect(doctorFacade.checkRetiredConfigKeys).toBe(checkRetiredConfigKeys);
    expect(doctorFacade.checkPrSizing).toBe(checkPrSizing);
    expect(doctorFacade.checkPipeline).toBe(checkPipeline);
    expect(doctorFacade.checkVersionBump).toBe(checkVersionBump);
  });
});
