import { describe, expect, test } from 'bun:test';
import {
  findInlineAtomicJsonWriteBypasses,
  runChecks,
  stripCommentsAndStringsPreservingTemplates,
} from './checks/write-json-atomic.check.ts';

describe('findInlineAtomicJsonWriteBypasses', () => {
  test('flags a direct writeFileSync + renameSync with JSON.stringify', () => {
    const bad = [
      'const save = (target: string, data: unknown) => {',
      '  fs.writeFileSync(`${target}.tmp`, JSON.stringify(data));',
      '  fs.renameSync(`${target}.tmp`, target);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(bad, 'fixture.ts')).toEqual(['fixture.ts:2']);
  });

  test('flags a template-literal JSON.stringify writeFileSync + renameSync pair', () => {
    const bad = [
      'const save = (target: string, data: unknown) => {',
      '  const tmp = `${target}.tmp`;',
      '  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\\n`, "utf-8");',
      '  fs.renameSync(tmp, target);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(bad, 'fixture.ts')).toEqual(['fixture.ts:3']);
  });

  test('flags a variable assigned from JSON.stringify then written and renamed', () => {
    const bad = [
      'const save = (target: string, data: unknown) => {',
      '  const serialized = `${JSON.stringify(data, null, 2)}\\n`;',
      '  const tmp = `${target}.tmp`;',
      '  fs.writeFileSync(tmp, serialized);',
      '  fs.renameSync(tmp, target);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(bad, 'fixture.ts')).toEqual(['fixture.ts:4']);
  });

  test('flags writeFileSync with nested comma call (path.join) as first arg and JSON.stringify variable as second arg', () => {
    const bad = [
      'const save = (dir: string, tmpName: string, dst: string, d: unknown) => {',
      '  const body = JSON.stringify(d);',
      '  fs.writeFileSync(path.join(dir, tmpName), body);',
      '  fs.renameSync(path.join(dir, tmpName), dst);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(bad, 'fixture.ts')).toEqual(['fixture.ts:3']);
  });

  test('flags same-line writeFileSync + renameSync pair with inline JSON.stringify', () => {
    const bad = [
      'const save = (tmp: string, dst: string, d: unknown) => {',
      '  fs.writeFileSync(tmp, JSON.stringify(d)); fs.renameSync(tmp, dst);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(bad, 'fixture.ts')).toEqual(['fixture.ts:2']);
  });

  test('does not flag non-JSON writeFileSync with nested path.join first arg and renameSync', () => {
    const nonJson = [
      'const saveText = (dir: string, tmpName: string, dst: string, plainText: string) => {',
      '  const unused = JSON.stringify({ ok: true });',
      '  fs.writeFileSync(path.join(dir, tmpName), plainText); fs.renameSync(path.join(dir, tmpName), dst);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(nonJson, 'fixture.ts')).toEqual([]);
  });

  test('on a same-line pair, only a JSON.stringify before the rename counts', () => {
    const after = 'fs.writeFileSync(tmp, text); fs.renameSync(tmp, dst); log(JSON.stringify(x));';
    expect(findInlineAtomicJsonWriteBypasses(after, 'fixture.ts')).toEqual([]);
    const before = 'const body = JSON.stringify(d); fs.writeFileSync(tmp, body); fs.renameSync(tmp, dst);';
    expect(findInlineAtomicJsonWriteBypasses(before, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('checks every write on a line, each against the first rename after it', () => {
    const laterPayload = [
      'const body = JSON.stringify(d);',
      'fs.writeFileSync(marker, text); fs.writeFileSync(tmp, body);',
      'fs.renameSync(tmp, dst);',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(laterPayload, 'fixture.ts')).toEqual(['fixture.ts:2']);
    const secondPair = [
      'fs.writeFileSync(a, x); fs.renameSync(a, b); fs.writeFileSync(tmp, JSON.stringify(d));',
      'fs.renameSync(tmp, dst);',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(secondPair, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('reads the payload of a writeFileSync call split over lines', () => {
    const split = [
      'const body = JSON.stringify(d);',
      'fs.writeFileSync(',
      '  tmp,',
      '  body,',
      ');',
      'fs.renameSync(tmp, dst);',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(split, 'fixture.ts')).toEqual(['fixture.ts:2']);
  });

  test('does not flag calls using writeJsonAtomic', () => {
    const good = 'const save = (target: string, data: unknown) => writeJsonAtomic(target, data);';
    expect(findInlineAtomicJsonWriteBypasses(good, 'fixture.ts')).toEqual([]);
  });

  test('does not flag non-JSON atomic writes such as HTML, Markdown, or rollback restores', () => {
    const nonJson = [
      'const saveHtml = (target: string, report: unknown) => {',
      '  fs.writeFileSync(`${target}.tmp`, renderHtml(report));',
      '  fs.renameSync(`${target}.tmp`, target);',
      '};',
      'const restore = (target: string, prevText: string) => {',
      '  const unused = JSON.stringify({ ok: true });',
      '  fs.writeFileSync(`${target}.tmp`, prevText, "utf-8");',
      '  fs.renameSync(`${target}.tmp`, target);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(nonJson, 'fixture.ts')).toEqual([]);
  });

  test('does not flag validateStateWrite-guarded installs', () => {
    const guarded = [
      'const writeQueue = (queuePath: string, queue: unknown) => {',
      '  const tmpPath = `${queuePath}.tmp`;',
      '  fs.writeFileSync(tmpPath, JSON.stringify(queue, null, 2));',
      '  const validation = validateStateWrite({ tmpPath, livePath: queuePath, entityKey: "issues" });',
      '  if (!validation.ok) { fs.rmSync(tmpPath); return validation.reason; }',
      '  fs.renameSync(tmpPath, queuePath);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(guarded, 'fixture.ts')).toEqual([]);
  });

  test('does not flag bypass patterns inside comments', () => {
    const commented = [
      'const save = (target: string, data: unknown) => {',
      '  // fs.writeFileSync(`${target}.tmp`, JSON.stringify(data));',
      '  // fs.renameSync(`${target}.tmp`, target);',
      '  /* fs.writeFileSync(tmp, JSON.stringify(data)); */',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(commented, 'fixture.ts')).toEqual([]);
  });

  test('does not flag bypass patterns inside string literals', () => {
    const stringLiteral = [
      'const example1 = "fs.writeFileSync(tmp, JSON.stringify(data))";',
      'const example2 = "fs.renameSync(tmp, target)";',
      'const example3 = `fs.writeFileSync(tmp, JSON.stringify(data))`;',
      'const example4 = `fs.renameSync(tmp, target)`;',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(stringLiteral, 'fixture.ts')).toEqual([]);
  });

  test('does not flag bypass patterns inside multiline block comments and preserves exact line numbers after them', () => {
    const src = [
      '/*',
      '  fs.writeFileSync(`${target}.tmp`, JSON.stringify(data));',
      '  fs.renameSync(`${target}.tmp`, target);',
      '*/',
      'const save = (target: string, data: unknown) => {',
      '  fs.writeFileSync(`${target}.tmp`, JSON.stringify(data));',
      '  fs.renameSync(`${target}.tmp`, target);',
      '};',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(src, 'fixture.ts')).toEqual(['fixture.ts:6']);
  });

  test('handles regex literals containing quotes or // on the same line without masking bypasses', () => {
    const src = [
      'const re = /"\\/\\//; fs.writeFileSync(tmp, JSON.stringify(data));',
      'fs.renameSync(tmp, target);',
    ].join('\n');
    expect(findInlineAtomicJsonWriteBypasses(src, 'fixture.ts')).toEqual(['fixture.ts:1']);
  });

  test('stripCommentsAndStringsPreservingTemplates keeps ${...} code including nested braces and strips regex/comments', () => {
    const stripped = stripCommentsAndStringsPreservingTemplates(
      'const r = /"\\/\\//; const s = `${({ x: JSON.stringify(a) }).x}\\n`; // trailing',
    );
    expect(stripped).toContain('JSON.stringify(a)');
    expect(stripped).not.toContain('trailing');
  });
});

describe('write-json-atomic runChecks() against the real scripts/ tree', () => {
  test('exempts *.test.ts fixtures from the scan', () => {
    const [result] = runChecks();
    expect(result.detail ?? '').not.toContain('verify.write-json-atomic.test.ts');
  });

  test('exempts scripts/lib/fs.ts and scripts/lib/state-write-guard.ts', () => {
    const [result] = runChecks();
    expect(result.detail ?? '').not.toContain('scripts/lib/fs.ts:');
    expect(result.detail ?? '').not.toContain('scripts/lib/state-write-guard.ts:');
  });

  test('returns exactly one V-JSONWRITE-01 result', () => {
    const results = runChecks();
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('V-JSONWRITE-01');
  });

  test('passes against the fully migrated tree', () => {
    const [result] = runChecks();
    expect(result.detail ?? '').toBe('');
    expect(result.ok).toBe(true);
  });
});
