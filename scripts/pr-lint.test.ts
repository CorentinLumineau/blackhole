import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.resolve(import.meta.dir, 'pr-lint.sh');
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-lint-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // Fake gh serves only the REST reads pr-lint.sh makes; labels come from FAKE_LABELS.
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env bash
case "$*" in
  *"/issues/"*) printf '%s\\n' "$FAKE_LABELS" ;;
  *"/files"*) echo a.txt ;;
  *"/pulls/"*) echo '{"body":"Closes #7","base":{"ref":"main"}}' ;;
  *default_branch*) echo main ;;
esac
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(bin, 'bun'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const lint = (labels: string[], env: Record<string, string> = {}) => {
  const r = Bun.spawnSync(['bash', SCRIPT], {
    env: {
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      REPO: 'o/r',
      PR_NUMBER: '1',
      READY_LABEL: 'ready',
      FAKE_LABELS: labels.join('\n'),
      ...env,
    },
  });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
};

describe('pr-lint ready label (V-GIT-01)', () => {
  test('the ready label passes', () => {
    expect(lint(['ready']).code).toBe(0);
  });

  test('an in-progress claim label passes when READY_CLAIM_PREFIX is set', () => {
    const r = lint(['in-progress:claude', 'blackhole/backlog'], { READY_CLAIM_PREFIX: 'in-progress:' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('pr-lint: OK');
  });

  test('neither ready nor a claim label fails and names both accepted forms', () => {
    const r = lint(['blackhole/backlog'], { READY_CLAIM_PREFIX: 'in-progress:' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('lack the');
    expect(r.out).toContain("'ready'");
    expect(r.out).toContain("'in-progress:*'");
  });

  test('a claim label without READY_CLAIM_PREFIX still fails (back-compat)', () => {
    const r = lint(['in-progress:claude']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('lack the');
  });

  test('the prefix matches only at the start of a label', () => {
    expect(lint(['not-in-progress:x'], { READY_CLAIM_PREFIX: 'in-progress:' }).code).toBe(1);
  });
});
