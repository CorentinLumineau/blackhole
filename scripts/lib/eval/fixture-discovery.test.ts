import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../test-fixtures.ts';
import { discoverEvalFixtures } from './fixture-discovery.ts';
import { discoverFixtures } from './fixture-lock.ts';
import { listAllRecordableFixtures } from './record-preflight.ts';
import { replayAll } from './replay.ts';

function touch(root: string, rel: string, content = ''): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf-8');
}

describe('discoverEvalFixtures', () => {
  test('returns empty array when evalsRoot does not exist', () => {
    withTempDir('bh-fx-disc-missing-', (tmp) => {
      const absent = path.join(tmp, 'does-not-exist');
      expect(discoverEvalFixtures(absent, 'recordable')).toEqual([]);
      expect(discoverEvalFixtures(absent, 'recorded')).toEqual([]);
      expect(discoverEvalFixtures(absent, 'replayable')).toEqual([]);
    });
  });

  test('applies mode predicates consistently across workers, incidents, and clean in sorted order', () => {
    withTempDir('bh-fx-disc-modes-', (root) => {
      // Workers: unrecorded, manifest-only, full transcript, stray transcript without fixture.json, plain file
      touch(root, 'workers/w-unrecorded/fixture.json', '{}');
      touch(root, 'workers/w-manifest/fixture.json', '{}');
      touch(root, 'workers/w-manifest/manifest.json', '{}');
      touch(root, 'workers/w-full/fixture.json', '{}');
      touch(root, 'workers/w-full/transcript.jsonl', '');
      touch(root, 'workers/w-stray/transcript.jsonl', '');
      touch(root, 'workers/README.md', 'ignore non-dir');

      // Incidents & clean: unrecorded vs recorded
      touch(root, 'incidents/inc-unrecorded/meta.json', '{}');
      touch(root, 'incidents/inc-recorded/meta.json', '{}');
      touch(root, 'incidents/inc-recorded/transcript.jsonl', '');
      touch(root, 'clean/clean-unrecorded/meta.json', '{}');
      touch(root, 'clean/clean-recorded/meta.json', '{}');
      touch(root, 'clean/clean-recorded/transcript.jsonl', '');

      expect(discoverEvalFixtures(root, 'recordable').map((f) => `${f.kind}:${f.id}`)).toEqual([
        'worker:w-full',
        'worker:w-manifest',
        'worker:w-unrecorded',
        'reviewer:inc-recorded',
        'reviewer:inc-unrecorded',
        'reviewer:clean-recorded',
        'reviewer:clean-unrecorded',
      ]);

      expect(discoverEvalFixtures(root, 'recorded').map((f) => `${f.kind}:${f.id}`)).toEqual([
        'worker:w-full',
        'worker:w-manifest',
        'reviewer:inc-recorded',
        'reviewer:clean-recorded',
      ]);

      expect(discoverEvalFixtures(root, 'replayable').map((f) => `${f.kind}:${f.id}`)).toEqual([
        'worker:w-full',
        'reviewer:inc-recorded',
        'reviewer:clean-recorded',
      ]);

      // Delegates stay aligned with shared discovery
      expect(listAllRecordableFixtures(root)).toEqual(discoverEvalFixtures(root, 'recordable'));
      expect(discoverFixtures(root)).toEqual(discoverEvalFixtures(root, 'recorded'));
    });
  });

  test('replayAll skips a worker directory with stray transcript.jsonl but no fixture.json', () => {
    withTempDir('bh-fx-disc-stray-', (root) => {
      touch(root, 'workers/stray/transcript.jsonl', '{}\n');
      const result = replayAll(root);
      expect(result).toEqual({ workers: [], reviewers: [], ok: true });
    });
  });
});
