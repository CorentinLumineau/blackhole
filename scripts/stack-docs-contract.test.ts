import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ref = (name: string) => readFileSync(join(import.meta.dir, '..', 'src', 'references', name), 'utf8');

const section = (doc: string, heading: string) => {
  const start = doc.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/\n#{2,3} /);
  return next === -1 ? rest : rest.slice(0, next);
};

describe('stacked-child conflict recovery doc', () => {
  const body = section(ref('merge-conflict-protocol.md'), '## Stacked child after its parent merges');

  test('names the manual merge a worker must start, since the replay leaves no merge in progress', () => {
    expect(body).toContain('git fetch origin');
    expect(body).toMatch(/git merge origin\/<target_branch>/);
  });
});

describe('queue-dag Step 3 conflict filter', () => {
  const body = section(ref('queue-dag.md'), '### Step 3 — Conflict filter');

  test('does not promise a dispatch-time depth deferral that pickStackParent never makes', () => {
    expect(body).not.toMatch(/stack depth cap\s+is reached/);
    expect(body).toMatch(/stack-check\.ts/);
  });

  test('drops REGENERATED_PATHS members from touch_paths before comparing', () => {
    expect(body).toContain('REGENERATED_PATHS');
  });
});

describe('merge-conflict-protocol class 1 root index step', () => {
  const body = section(ref('merge-conflict-protocol.md'), '## Classification rule');

  test('scopes the generate-doc-index regenerate to Scope-1 and sends consumer repos to class 3', () => {
    expect(body).toContain('Scope-1');
    expect(body).toContain('class 3');
  });
});

describe('stack commands on a forge other than GitHub', () => {
  const dir = join(import.meta.dir, '..', 'src', 'references');
  const commands = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/stack-(?:check|parent|repair)\.ts[^`]*--repo-slug[^`]*/g)].map((m) => `${f}: ${m[0].replace(/\s+/g, ' ')}`));

  test('every command that names the repo names its forge, since the scripts default to github', () => {
    expect(commands.length).toBeGreaterThan(5);
    // An optional `[...]` part does not count: whoever leaves it out gets the default.
    expect(commands.filter((c) => !c.replace(/\[[^\]]*\]/g, '').includes('--forge <config.forge>'))).toEqual([]);
  });

  test('parent-landed names the checkout, whose origin picks the instance', () => {
    const landed = commands.filter((c) => c.includes(' parent-landed '));
    expect(landed.length).toBeGreaterThan(0);
    expect(landed.filter((c) => !c.includes('--repo-root'))).toEqual([]);
  });
});

describe('parent-landed doc rule', () => {
  test('merge-gate § 7 names parent-landed and forbids deciding landing by ancestry', () => {
    const body = section(ref('merge-gate.md'), '## 7. Stacked-child tip capture and post-merge repair');
    expect(body).toContain('parent-landed');
    expect(body).toMatch(/never[^\n]*--is-ancestor/i);
  });

  test('the only --is-ancestor mentions under src/references are the allowlisted ones', () => {
    const dir = join(import.meta.dir, '..', 'src', 'references');
    const hits = readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .filter((f) => readFileSync(join(dir, f), 'utf8').includes('--is-ancestor'))
      .sort();
    expect(hits).toEqual(['merge-gate.md']);
    const prohibitions = ref('merge-gate.md').split('\n').filter((l) => l.includes('--is-ancestor'));
    expect(prohibitions).toHaveLength(1);
    expect(prohibitions[0]).toMatch(/never/i);
  });
});

describe('per-PR merge after review-artifact promotion (#2903)', () => {
  const body = section(ref('phase-loop.md'), '## Merge protocol');

  test('waits on CI again and pins both merge transports to the green SHA', () => {
    expect(body).toMatch(/2\.7\.[^\n]*second wait[^\n]*repeat it/);
    expect(body).toContain('--sha <green sha>');
    expect(body).toContain('--match-head-commit <green sha>');
    expect(body).not.toContain('head sha from step 0.8');
  });

  test('the independence check is given the reviewed head, and phase-loop routes to that invocation', () => {
    expect(body).toMatch(/check-review-independence\.ts` as `merge-gate\.md` § Review independence/);
    expect(section(ref('merge-gate.md'), '## Review independence (unconditional)')).toMatch(
      /check-review-independence\.ts[^`]*--reviewed-head <sha>[^`]*--repo-root/,
    );
  });

  test('the second wait, the independence rerun and a refused pin are spelled out', () => {
    expect(body).toMatch(/2\.7\.[^\n]*skip[^\n]*`headRefOid`/i);
    expect(body).toMatch(/check-review-independence[^\n]*--head <green sha>/);
    expect(body).toMatch(/--match-head-commit` refuses[^\n]*\*\*STOP\*\*/);
    expect(body).toMatch(/batch[^\n]*`settle`[^\n]*§ 9/);
  });
});
