import { describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ALWAYS_ON_GLOBS,
  DEFAULT_EVALS_REL,
  buildEntry,
  buildLock,
  checkLock,
  createLockBuildCache,
  discoverFixtures,
  lockPath,
  promptInputs,
  redeclare,
  serializeLock,
  staleFor,
} from './fixture-lock.ts';
import { INVENTORY_JSON_PATH, VCODES_PATH } from './enforcement-inventory.ts';
import { sha256Text } from './fixture-spec.ts';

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

  it('redeclare rejects removed context.md on a reviewer fixture and preserves the lock (#3525)', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const contextRel = `${DEFAULT_EVALS_REL}/incidents/sec-case/context.md`;
      writeFile(dir, contextRel, 'PR context for security review.\n');

      const lock = buildLock(dir, evalsRoot);
      const serialized = serializeLock(lock);
      fs.writeFileSync(lockPath(evalsRoot), serialized, 'utf-8');
      expect(checkLock(dir, evalsRoot, lock).ok).toBe(true);

      fs.rmSync(path.join(dir, contextRel));
      expect(checkLock(dir, evalsRoot, lock).fixtures['sec-case'].ok).toBe(false);

      expect(() => redeclare(dir, evalsRoot, 'sec-case')).toThrow(
        new RegExp(`inputs changed \\(${contextRel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\); re-record`),
      );
      expect(fs.readFileSync(lockPath(evalsRoot), 'utf-8')).toBe(serialized);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redeclare rejects removed audit_modules on a worker fixture while allowing non-prompt row/assertion edits (#3525)', () => {
    const dir = makeMultiFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const fixtureJsonRel = `${DEFAULT_EVALS_REL}/workers/worker-a/fixture.json`;

      const lock = buildLock(dir, evalsRoot);
      const serialized = serializeLock(lock);
      fs.writeFileSync(lockPath(evalsRoot), serialized, 'utf-8');
      expect(checkLock(dir, evalsRoot, lock).ok).toBe(true);

      // Removing an audit_module does not change workerSpecHash, only removes its key from inputs
      const spec = JSON.parse(fs.readFileSync(path.join(dir, fixtureJsonRel), 'utf-8'));
      writeFile(dir, fixtureJsonRel, JSON.stringify({ ...spec, audit_modules: [] }, null, 2));
      expect(checkLock(dir, evalsRoot, lock).fixtures['worker-a'].ok).toBe(false);

      expect(() => redeclare(dir, evalsRoot, 'worker-a')).toThrow(
        /inputs changed \(src\/references\/audits\/security\.md\); re-record/,
      );
      expect(fs.readFileSync(lockPath(evalsRoot), 'utf-8')).toBe(serialized);

      // Restore audit_modules and edit only non-prompt fields (rows + assertions): redeclare must succeed
      writeFile(
        dir,
        fixtureJsonRel,
        JSON.stringify(
          {
            ...spec,
            rows: ['V-SEC-01', 'V-UX-01'],
            assertions: { 'V-SEC-01': ['runSucceeded'], 'V-UX-01': ['runSucceeded'] },
          },
          null,
          2,
        ),
      );
      expect(checkLock(dir, evalsRoot, lock).fixtures['worker-a'].ok).toBe(false);
      redeclare(dir, evalsRoot, 'worker-a');
      const reloaded = JSON.parse(fs.readFileSync(lockPath(evalsRoot), 'utf-8'));
      expect(checkLock(dir, evalsRoot, reloaded).fixtures['worker-a'].ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redeclare rejects removing canary from a clean reviewer fixture and names sorted removed keys (#3525)', () => {
    const dir = makeMiniRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const metaRel = `${DEFAULT_EVALS_REL}/clean/canary-clean/meta.json`;

      const lock = buildLock(dir, evalsRoot);
      const serialized = serializeLock(lock);
      fs.writeFileSync(lockPath(evalsRoot), serialized, 'utf-8');
      expect(checkLock(dir, evalsRoot, lock).ok).toBe(true);

      // Remove canary from clean reviewer meta.json: removes always-on glob keys while keeping meta.json hash and composed reviewer hash
      writeFile(
        dir,
        metaRel,
        JSON.stringify({ id: 'canary-clean', kind: 'clean', expected_vcodes: [] }, null, 2),
      );
      expect(checkLock(dir, evalsRoot, lock).fixtures['canary-clean'].ok).toBe(false);

      const expectedRemoved = [
        'src/references/audits/security.md',
        'src/references/audits/ux.md',
        VCODES_PATH,
      ]
        .sort()
        .join(', ');
      expect(() => redeclare(dir, evalsRoot, 'canary-clean')).toThrow(
        new RegExp(`inputs changed \\(${expectedRemoved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\); re-record`),
      );
      expect(fs.readFileSync(lockPath(evalsRoot), 'utf-8')).toBe(serialized);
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

function makeMultiFixtureRepo(): string {
  const dir = makeMiniRepo();

  writeFile(
    dir,
    INVENTORY_JSON_PATH,
    JSON.stringify({ schema: 1, rows: [{ id: 'V-SEC-01' }, { id: 'V-UX-01' }] }, null, 2),
  );
  writeFile(dir, 'src/agents/implementer.md', '# Implementer\n\nFollow V-SEC-01 strictly.\n');
  writeFile(dir, 'fixtures/seeds/shared-seed.txt', 'shared seed payload\n');

  for (const id of ['worker-a', 'worker-b']) {
    writeFile(
      dir,
      `${DEFAULT_EVALS_REL}/workers/${id}/fixture.json`,
      JSON.stringify(
        {
          id,
          agent: 'implementer',
          prompt: `Run task for ${id}`,
          turns: 5,
          model: 'sonnet',
          seeds: ['fixtures/seeds/shared-seed.txt'],
          audit_modules: ['src/references/audits/security.md'],
          rows: ['V-SEC-01'],
          tier: 1,
          assertions: { 'V-SEC-01': ['runSucceeded'] },
        },
        null,
        2,
      ),
    );
    writeFile(
      dir,
      `${DEFAULT_EVALS_REL}/workers/${id}/transcript.jsonl`,
      `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })}\n`,
    );
  }

  return dir;
}

function countReadsDuring<T>(fn: () => T): { result: T; counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const orig = fs.readFileSync;
  const spy = spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
    const fileArg = args[0];
    if (typeof fileArg === 'string' || fileArg instanceof URL) {
      const key = path.resolve(typeof fileArg === 'string' ? fileArg : fileArg.pathname);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return (orig as (...a: unknown[]) => ReturnType<typeof fs.readFileSync>)(...args);
  });
  try {
    return { result: fn(), counts };
  } finally {
    spy.mockRestore();
  }
}

describe('fixture-lock per-run caching (#3293)', () => {
  it('buildLock and checkLock produce byte-identical output compared to uncached single-fixture buildEntry calls', () => {
    const dir = makeMultiFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const cachedLock = buildLock(dir, evalsRoot);

      const uncachedFixtures: Record<string, ReturnType<typeof buildEntry>> = {};
      for (const fx of discoverFixtures(evalsRoot)) {
        uncachedFixtures[fx.id] = buildEntry(dir, fx);
      }
      const uncachedLock = { schema: 1 as const, alwaysOn: [...ALWAYS_ON_GLOBS], fixtures: uncachedFixtures };

      expect(serializeLock(cachedLock)).toBe(serializeLock(uncachedLock));

      const fresh = checkLock(dir, evalsRoot, cachedLock);
      expect(fresh.ok).toBe(true);
      expect(Object.keys(fresh.fixtures).sort()).toEqual([
        'canary-clean',
        'sec-case',
        'ux-case',
        'worker-a',
        'worker-b',
      ]);
      for (const item of Object.values(fresh.fixtures)) {
        expect(item.ok).toBe(true);
      }

      // Mutating a shared file must be observed by the next checkLock call (no cross-run stale cache).
      writeFile(
        dir,
        'src/references/audits/security.md',
        '---\nsection: Security Audit\nvcodes: [V-SEC-01]\n---\n### Security Audit\nUpdated.\n',
      );
      const afterEdit = checkLock(dir, evalsRoot, cachedLock);
      expect(afterEdit.ok).toBe(false);
      expect(afterEdit.fixtures['sec-case'].ok).toBe(false);
      expect(afterEdit.fixtures['worker-a'].ok).toBe(false);
      expect(afterEdit.fixtures['worker-b'].ok).toBe(false);
      expect(afterEdit.fixtures['canary-clean'].ok).toBe(false);
      expect(afterEdit.fixtures['ux-case'].ok).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('buildLock reads shared V-code table, audit modules, composed agent docs, and shared file inputs once across all fixtures', () => {
    const dir = makeMultiFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const { counts } = countReadsDuring(() => buildLock(dir, evalsRoot));

      expect(counts.get(path.resolve(dir, VCODES_PATH))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/references/audits/security.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/references/audits/ux.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/agents/reviewer.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/agents/implementer.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'fixtures/seeds/shared-seed.txt'))).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checkLock reads shared V-code table, audit modules, composed agent docs, and shared file inputs once across all fixtures', () => {
    const dir = makeMultiFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const lock = buildLock(dir, evalsRoot);

      const { result, counts } = countReadsDuring(() => checkLock(dir, evalsRoot, lock));
      expect(result.ok).toBe(true);

      expect(counts.get(path.resolve(dir, VCODES_PATH))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/references/audits/security.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/references/audits/ux.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/agents/reviewer.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/agents/implementer.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'fixtures/seeds/shared-seed.txt'))).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('buildEntry accepts an optional shared LockBuildCache while staying backward-compatible without one', () => {
    const dir = makeMultiFixtureRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const fixtures = discoverFixtures(evalsRoot);
      const cache = createLockBuildCache();

      const { result: cachedEntries, counts } = countReadsDuring(() =>
        fixtures.map((fx) => buildEntry(dir, fx, cache)),
      );
      const uncachedEntries = fixtures.map((fx) => buildEntry(dir, fx));

      expect(cachedEntries).toEqual(uncachedEntries);
      expect(cache.vcodeLines?.size).toBe(2);
      expect(cache.auditModules?.length).toBe(2);
      expect(cache.composedAgents.has('src/agents/reviewer.md')).toBe(true);
      expect(cache.composedAgents.has('src/agents/implementer.md')).toBe(true);
      expect(cache.fileHashes.has(path.resolve(dir, 'fixtures/seeds/shared-seed.txt'))).toBe(true);
      expect(counts.get(path.resolve(dir, VCODES_PATH))).toBe(1);
      expect(counts.get(path.resolve(dir, 'src/agents/reviewer.md'))).toBe(1);
      expect(counts.get(path.resolve(dir, 'fixtures/seeds/shared-seed.txt'))).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('buildEntry expands {{INCLUDE:references/audits/*}} in an external repoRoot so scoped hashes track inlined audit edits (#3529)', () => {
    const dir = makeMiniRepo();
    try {
      writeFile(dir, 'src/agents/reviewer.md', '# Reviewer\n\n{{INCLUDE:references/audits/*}}\n');
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const fixtures = discoverFixtures(evalsRoot);
      const secFx = fixtures.find((f) => f.id === 'sec-case')!;
      const uxFx = fixtures.find((f) => f.id === 'ux-case')!;

      const secBefore = buildEntry(dir, secFx);
      const uxBefore = buildEntry(dir, uxFx);
      const emptyDigest = sha256Text('');
      expect(secBefore.inputs['composed-scope:src/agents/reviewer.md']).not.toBe(emptyDigest);
      expect(uxBefore.inputs['composed-scope:src/agents/reviewer.md']).not.toBe(emptyDigest);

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

      const secAfter = buildEntry(dir, secFx);
      const uxAfter = buildEntry(dir, uxFx);
      expect(secAfter.inputs['composed-scope:src/agents/reviewer.md']).not.toBe(
        secBefore.inputs['composed-scope:src/agents/reviewer.md'],
      );
      expect(uxAfter.inputs['composed-scope:src/agents/reviewer.md']).toBe(
        uxBefore.inputs['composed-scope:src/agents/reviewer.md'],
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
