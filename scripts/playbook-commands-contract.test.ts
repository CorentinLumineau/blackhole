import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Forge and git reads the playbooks hand to a session: the forms that answer wrongly without failing.

const SRC = join(import.meta.dir, '..', 'src');
const docs = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.md'))
  .map((file) => ({ file, text: readFileSync(join(SRC, file), 'utf8') }));

test('no playbook asks the remote for a fixed-prefix worker branch', () => {
  expect(docs.filter((d) => d.text.includes('refs/heads/blackhole/')).map((d) => d.file)).toEqual([]);
});

test('every label list reads past the default page of 30', () => {
  const reads = docs.flatMap((d) => [...d.text.matchAll(/gh label list --[^\n|`]*/g)].map((m) => m[0]));
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) expect(read).toContain('--limit 1000');
});

test('CONFLICTING is compared with `mergeable`, the field that has it', () => {
  expect(docs.filter((d) => /mergeStateStatus\s*(?::|[!=]=)\s*"?CONFLICTING/.test(d.text)).map((d) => d.file)).toEqual([]);
});
