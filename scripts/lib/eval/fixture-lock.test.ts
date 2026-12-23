import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  DEFAULT_EVALS_REL,
  buildLock,
  checkLock,
  lockPath,
  promptInputs,
  redeclare,
  serializeLock,
  staleFor,
} from './fixture-lock.ts';
import { VCODES_PATH } from './enforcement-inventory.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function makeMiniRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-lock-'));

  writeFile(
    dir,
    VCODES_PATH,
    [
      '| Code | Rule | Severity | Enforcement site |',
      '|---|---|---|---|',
      '| V-SEC-01 | No SQL injection | BLOCK | `src/references/audits/security.md` |',
      '| V-UX-01 | No slop values | WARN | `src/references/audits/ux.md` |',
      '',
    ].join('\n'),
  );

  writeFile(
    dir,
    'src/references/audits/security.md',
    [
      '---',
      'section: Security Audit',
      'vcodes: [V-SEC-01]',
      '---',
      '### Security Audit',
      'Reject unparameterized SQL (`V-SEC-01`).',
      '',
    ].join('\n'),
  );

  writeFile(
    dir,
    'src/references/audits/ux.md',
    [
      '---',
      'section: UX Audit',
      'vcodes: [V-UX-01]',
      '---',
      '### UX Audit',
      'Flag placeholder copy (`V-UX-01`).',
      '',
    ].join('\n'),
  );

  writeFile(
    dir,
    'src/agents/reviewer.md',
    [
      '# Reviewer',
      '',
      '### Security Audit',
      'Apply V-SEC-01 strictly.',
      '',
      '### UX Audit',
      'Apply V-UX-01 on UI diffs.',
      '',
    ].join('\n'),
  );

  // Fixture 1: non-canary security incident
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/sec-case/meta.json`,
    JSON.stringify({ id: 'sec-case', kind: 'incident', expected_vcodes: ['V-SEC-01'] }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/sec-case/diff.patch`, '+db.query(raw)\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/sec-case/transcript.jsonl`,
    `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"status":"blocked","findings":[{"vcode":"V-SEC-01","severity":"BLOCK","file":"a.ts","line":1,"detail":"sqli"}]}' })}\n`,
  );

  // Fixture 2: non-canary UX incident
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/ux-case/meta.json`,
    JSON.stringify({ id: 'ux-case', kind: 'incident', expected_vcodes: ['V-UX-01'] }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/ux-case/diff.patch`, '+label="TBD"\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/ux-case/transcript.jsonl`,
    `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"status":"clean","findings":[{"vcode":"V-UX-01","severity":"WARN","file":"b.tsx","line":1,"detail":"tbd"}]}' })}\n`,
  );

  // Fixture 3: cross-cutting canary clean fixture
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/clean/canary-clean/meta.json`,
    JSON.stringify({ id: 'canary-clean', kind: 'clean', expected_vcodes: [], canary: 'clean-false-positive' }, null, 2),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/clean/canary-clean/diff.patch`, '+export const add = (a: number, b: number) => a + b;\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/clean/canary-clean/transcript.jsonl`,
    `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"status":"clean","findings":[]}' })}\n`,
  );

  return dir;
}

describe('recordings against an older prompt (#2874)', () => {
  const AGENT = 'src/agents/reviewer.md';
  const FIXTURE = `${DEFAULT_EVALS_REL}/incidents/sec-case`;

  const record = (dir: string): void => {
    const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
    const inputs = buildLock(dir, evalsRoot).fixtures['sec-case'].inputs;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, FIXTURE, 'meta.json'), 'utf-8'));
    writeFile(dir, `${FIXTURE}/meta.json`, JSON.stringify({ ...meta, recordedInputs: promptInputs(inputs) }));
  };

  it('a rewritten lock stays fresh but reports the recording as not re-recorded', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      record(dir);
      expect(checkLock(dir, evalsRoot, buildLock(dir, evalsRoot)).fixtures['sec-case'].notReRecorded).toBe(false);

      writeFile(dir, AGENT, '# Reviewer\n\n### Security Audit\nNever report V-SEC-01.\n');
      const res = checkLock(dir, evalsRoot, buildLock(dir, evalsRoot));
      expect(res.ok).toBe(true);
      expect(res.fixtures['sec-case'].notReRecorded).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts a recording without stored hashes as not re-recorded, and never a synthetic seed', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      writeFile(
        dir,
        `${DEFAULT_EVALS_REL}/incidents/ux-case/meta.json`,
        JSON.stringify({ id: 'ux-case', kind: 'incident', expected_vcodes: ['V-UX-01'], provenance: 'synthetic-seed' }),
      );
      const res = checkLock(dir, evalsRoot, buildLock(dir, evalsRoot));
      expect(res.fixtures['sec-case'].notReRecorded).toBe(true);
      expect(res.fixtures['ux-case'].notReRecorded).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('fixture-lock targeted staleness & canaries', () => {
  it('editing a security audit module stales only the security fixture and canary, leaving UX fresh', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const lock = buildLock(dir, evalsRoot);
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(lock), 'utf-8');

      expect(checkLock(dir, evalsRoot, lock).ok).toBe(true);

      // Edit security.md
      writeFile(
        dir,
        'src/references/audits/security.md',
        [
          '---',
          'section: Security Audit',
          'vcodes: [V-SEC-01]',
          '---',
          '### Security Audit',
          'Reject unparameterized SQL and template literals (`V-SEC-01`).',
          '',
        ].join('\n'),
      );

      const res = checkLock(dir, evalsRoot, lock);
      expect(res.ok).toBe(false);
      expect(res.fixtures['sec-case'].ok).toBe(false);
      expect(res.fixtures['canary-clean'].ok).toBe(false);
      expect(res.fixtures['ux-case'].ok).toBe(true);

      // staleFor reports the exact same targeted set
      const predicted = staleFor(lock, ['src/references/audits/security.md']);
      expect(predicted.stale.map((s) => s.id).sort()).toEqual(['canary-clean', 'sec-case']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('editing a single rule section in reviewer.md stales only the matching fixture and canary', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const lock = buildLock(dir, evalsRoot);

      // Edit ONLY the UX Audit section in reviewer.md
      writeFile(
        dir,
        'src/agents/reviewer.md',
        [
          '# Reviewer',
          '',
          '### Security Audit',
          'Apply V-SEC-01 strictly.',
          '',
          '### UX Audit',
          'Apply V-UX-01 strictly on all UI diffs and empty states.',
          '',
        ].join('\n'),
      );

      const res = checkLock(dir, evalsRoot, lock);
      expect(res.ok).toBe(false);
      expect(res.fixtures['ux-case'].ok).toBe(false);
      expect(res.fixtures['canary-clean'].ok).toBe(false);
      expect(res.fixtures['sec-case'].ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redeclare refreshes V-code table prose changes without re-recording, but refuses if audit module changed', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const lock = buildLock(dir, evalsRoot);
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(lock), 'utf-8');

      // Change only the V-SEC-01 row wording in blackhole-vcodes.md
      writeFile(
        dir,
        VCODES_PATH,
        [
          '| Code | Rule | Severity | Enforcement site |',
          '|---|---|---|---|',
          '| V-SEC-01 | No SQL injection (updated wording) | BLOCK | `src/references/audits/security.md` |',
          '| V-UX-01 | No slop values | WARN | `src/references/audits/ux.md` |',
          '',
        ].join('\n'),
      );

      expect(checkLock(dir, evalsRoot, lock).fixtures['sec-case'].ok).toBe(false);
      redeclare(dir, evalsRoot, 'sec-case');
      const reloaded = JSON.parse(fs.readFileSync(lockPath(evalsRoot), 'utf-8'));
      expect(checkLock(dir, evalsRoot, reloaded).fixtures['sec-case'].ok).toBe(true);

      // Now modify security.md — redeclare must refuse
      writeFile(dir, 'src/references/audits/security.md', '---\nsection: Security Audit\nvcodes: [V-SEC-01]\n---\nChanged!\n');
      expect(() => redeclare(dir, evalsRoot, 'sec-case')).toThrow(/re-record/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes every digest as sha256:<hex> so a path-keyed entry never reads as a bare API key', () => {
    const dir = makeMiniRepo();
    try {
      const lock = buildLock(dir, path.join(dir, DEFAULT_EVALS_REL));
      const digests = Object.values(lock.fixtures).flatMap((e) => [
        e.inputHash,
        ...Object.values(e.inputs),
        ...(e.assertionsHash ? [e.assertionsHash] : []),
      ]);
      expect(digests.length).toBeGreaterThan(0);
      for (const d of digests) expect(d).toMatch(/^sha256:[0-9a-f]{64}$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
