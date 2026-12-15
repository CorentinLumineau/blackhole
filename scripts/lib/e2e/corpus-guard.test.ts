import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { canaryHits, validateCorpus } from './corpus-guard.ts';
import { CORPUS_REL, loadCorpus } from './hook-replay.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CORPUS_DIR = path.join(ROOT, 'e2e', 'hook-corpus');

const good = { id: 'env-deny-plain', pattern: 'env', path: '.env', expect: 'deny', origin: 'synthetic' };
const corpusOf = (...records: unknown[]) => ({ version: 1, records });

// Each red fixture is built from generic placeholders joined at runtime, so this file holds no identifying string.
const RED: { name: string; record: unknown; canaries?: string[] }[] = [
  { name: 'a home path', record: { ...good, id: 'red-home', path: ['hom', 'e/alice/notes'].join('') } },
  { name: 'an e-mail address', record: { ...good, id: 'red-email', path: ['someone', '@', 'example.test'].join('') } },
  { name: 'a LAN host', record: { ...good, id: 'red-lan', path: ['build-host.', 'lan/notes'].join('') } },
  { name: 'another repository', record: { ...good, id: 'red-repo', path: 'someone/other-repo/notes' }, canaries: ['other-repo'] },
  { name: 'an absolute path', record: { ...good, id: 'red-absolute', path: '/etc/notes' } },
  { name: 'a dot-dot segment', record: { ...good, id: 'red-dotdot', path: 'docs/../notes' } },
  { name: 'an unknown key', record: { ...good, id: 'red-key', extra: 'x' } },
  { name: 'a token', record: { ...good, id: 'red-token', path: ['gh', 'p_', 'abc123'].join('') } },
];

describe('validateCorpus', () => {
  test('a clean corpus has no problems', () => {
    expect(validateCorpus(corpusOf(good))).toEqual([]);
  });

  for (const { name, record, canaries } of RED) {
    test(`rejects ${name}, naming the record`, () => {
      const problems = validateCorpus(corpusOf(good, record), canaries);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.every((p) => p.startsWith((record as { id: string }).id))).toBe(true);
    });
  }

  test('rejects a duplicate id, a bad expect and a bad origin', () => {
    const problems = validateCorpus(corpusOf(good, good, { ...good, id: 'bad-expect', expect: 'maybe' }, { ...good, id: 'bad-origin', origin: 'recorded' }));
    expect(problems).toEqual(expect.arrayContaining(['env-deny-plain: duplicate id', 'bad-expect: expect must be one of deny, allow, allow-knowingly', 'bad-origin: origin must be "synthetic"']));
  });

  test('rejects a path longer than 120 characters', () => {
    expect(validateCorpus(corpusOf({ ...good, id: 'too-long', path: 'a'.repeat(121) }))).toEqual(['too-long: path is longer than 120 characters']);
  });

  test('rejects a wrong top level', () => {
    expect(validateCorpus({ version: 1 })).toEqual(['corpus: top level must be exactly { version, records }']);
    expect(validateCorpus({ version: 2, records: [good] })).toEqual(['corpus: version must be 1']);
  });

  test('a runtime canary in a record is reported without echoing it', () => {
    const problems = validateCorpus(corpusOf({ ...good, id: 'red-canary', path: 'docs/zebra-host/notes' }), ['zebra-host']);
    expect(problems).toEqual(['red-canary: holds a host identifier (10 characters)']);
  });
});

describe('canaryHits', () => {
  test('a plain word must match a whole token, a compound identifier any substring', () => {
    expect(canaryHits('tls/devices/ca', ['dev'])).toEqual([]);
    expect(canaryHits('tls/dev/ca', ['dev'])).toEqual(['dev']);
    expect(canaryHits('ab/host-01/ca', ['host-01'])).toEqual(['host-01']);
    expect(canaryHits('anything', ['ab'])).toEqual([]);
  });
});

// The committed corpus is checked against this machine's identifiers, read here and never committed.
const hostCanaries = (): string[] => {
  const email = spawnSync('git', ['config', 'user.email'], { encoding: 'utf8' }).stdout.trim();
  const [local, domain] = email.split('@');
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    user = process.env.USER ?? '';
  }
  return [user, os.homedir(), os.hostname(), email, local ?? '', domain ?? ''].filter(Boolean);
};

describe('the committed corpus', () => {
  const files = fs.readdirSync(CORPUS_DIR).map((name) => path.join(CORPUS_DIR, name));

  test('passes the scrubber, with this host as the canaries', () => {
    expect(validateCorpus(loadCorpus(ROOT), hostCanaries())).toEqual([]);
  });

  test('holds only the corpus file', () => {
    expect(files.map((f) => path.relative(ROOT, f))).toEqual([CORPUS_REL]);
  });

  test('no file under e2e/hook-corpus matches the floor or a host identifier', () => {
    const floor = [new RegExp(['gh' + 'p_', 'AK' + 'IA'].join('|')), /[Hh]ome\/[a-z]/, /@/, /\.lan\b/, /\/Users\//, /\b[0-9a-f]{40}\b/];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      expect(floor.filter((re) => re.test(text)).map(String)).toEqual([]);
      // Lengths only: a host identifier must never reach test output.
      expect(canaryHits(text, hostCanaries()).map((hit) => hit.length)).toEqual([]);
    }
  });
});
