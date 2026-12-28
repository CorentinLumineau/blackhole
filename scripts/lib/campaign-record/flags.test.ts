import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import {
  dateOf,
  jsonInObject,
  parseFlags,
  parseOptions,
  parseRefs,
  readConfig,
  readOptionalJson,
  requireText,
  USAGE,
} from './flags.ts';

describe('campaign-record/flags', () => {
  test('USAGE lists every subcommand and --campaign-dir', () => {
    for (const sub of ['scope', 'decision', 'park', 'ask', 'decide', 'keep-awake', 'rearm', 'resolve']) {
      expect(USAGE).toContain(sub);
    }
    expect(USAGE).toContain('--campaign-dir');
  });

  test('parseFlags parses valued and boolean flags and resolves --campaign-dir', () => {
    const flags = parseFlags([
      '--kind', 'in',
      '--text', 'Auth only',
      '--refs', '12,14',
      '--filter',
      '--owner-gated',
      '--wake-armed',
      '--campaign-dir', './tmp-dir',
    ]);
    expect(flags.kind).toBe('in');
    expect(flags.text).toBe('Auth only');
    expect(flags.refs).toBe('12,14');
    expect(flags.filter).toBe(true);
    expect(flags.ownerGated).toBe(true);
    expect(flags.wakeArmed).toBe(true);
    expect(flags.campaignDir).toBe(path.resolve('./tmp-dir'));
  });

  test('parseFlags rejects missing values and unknown flags', () => {
    expect(() => parseFlags(['--text'])).toThrow(/needs a value/);
    expect(() => parseFlags(['--text', '--filter'])).toThrow(/needs a value/);
    expect(() => parseFlags(['--bogus'])).toThrow(/Unknown argument "--bogus"/);
  });

  test('parseFlags rejects Object.prototype property names as unknown arguments', () => {
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(() => parseFlags([protoKey, 'foo'])).toThrow(`Unknown argument "${protoKey}"`);
      expect(() => parseFlags([protoKey])).toThrow(`Unknown argument "${protoKey}"`);
    }
  });

  test('parseRefs strips leading #, deduplicates, and rejects invalid entries', () => {
    expect(parseRefs(undefined)).toBeUndefined();
    expect(parseRefs('#12, 14, 12')).toEqual([12, 14]);
    expect(() => parseRefs('0')).toThrow(/--refs takes issue or PR numbers/);
    expect(() => parseRefs('abc')).toThrow(/--refs takes issue or PR numbers/);
  });

  test('requireText trims, rejects empty and multi-line text', () => {
    expect(requireText('  hello  ')).toBe('hello');
    expect(() => requireText('   ', '--question')).toThrow(/--question is required/);
    expect(() => requireText('line1\nline2', '--text')).toThrow(/--text is one line/);
  });

  test('parseOptions splits label and optional consequence', () => {
    expect(parseOptions('Approve: ships now|Reject')).toEqual([
      { label: 'Approve', consequence: 'ships now' },
      { label: 'Reject' },
    ]);
  });

  test('jsonInObject parses JSON input and rejects mixed field flags', () => {
    const base = parseFlags(['--json-in', 'in.json']);
    expect(jsonInObject(base, () => '{"question":"Ship?"}')).toEqual({ question: 'Ship?' });
    expect(jsonInObject(parseFlags([]), () => '{}')).toBeUndefined();

    const mixed = parseFlags(['--json-in', 'in.json', '--question', 'Dup?']);
    expect(() => jsonInObject(mixed, () => '{}')).toThrow(/--json-in replaces the field flags; remove --question/);
  });

  test('dateOf defaults to UTC today and validates ISO format', () => {
    const now = new Date('2026-06-01T15:30:00Z');
    expect(dateOf(parseFlags([]), now)).toBe('2026-06-01');
    expect(dateOf(parseFlags(['--date', '2026-05-20']), now)).toBe('2026-05-20');
    expect(() => dateOf(parseFlags(['--date', 'not-a-date']), now)).toThrow(/--date must be YYYY-MM-DD/);
  });

  test('readConfig and readOptionalJson handle existing and missing files', () => {
    const dir = makeTempDir('cr-flags');
    try {
      expect(readOptionalJson(path.join(dir, 'missing.json'))).toBeNull();
      expect(() => readConfig(dir)).toThrow(/is absent/);
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme/app' }));
      expect(readConfig(dir)).toEqual({ repo: 'acme/app' });
      expect(readOptionalJson(path.join(dir, 'config.json'))).toEqual({ repo: 'acme/app' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
