import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { QUEUE_STATUSES, QUEUE_TRANSITIONS } from '../campaign-status/queue.ts';
import { makeTempDir, readJsonFile } from '../fs.ts';
import { installStateFile } from '../state-write-guard.ts';
import { receiptId } from '../wave-plan.ts';

// The model is stated a second time here, as a literal, so deleting or adding an edge in `queue.ts`
// without a deliberate edit of this list fails `edgeGaps` below.
const PINNED_EDGES: readonly string[] = [
  'blocked->ready',
  'blocked->merged',
  'blocked->closed',
  'ready->blocked',
  'ready->in-flight',
  'ready->merged',
  'ready->closed',
  'in-flight->ready',
  'in-flight->blocked',
  'in-flight->merged',
  'in-flight->closed',
];

const modelEdges = (): string[] => QUEUE_TRANSITIONS.map(([from, to]) => `${from}->${to}`);

/** `missing`: reference edges the model lacks. `extra`: model edges the reference does not list. */
const edgeGaps = (model: readonly string[], reference: readonly string[]): { missing: string[]; extra: string[] } => ({
  missing: reference.filter((edge) => !model.includes(edge)),
  extra: model.filter((edge) => !reference.includes(edge)),
});

const without = (edges: readonly string[], dropped: string): string[] => edges.filter((edge) => edge !== dropped);

const ISSUE = '42';

/** The `ready -> in-flight` edge is bound to a wave receipt that holds the unit, as the write guard requires. */
const writeReceipt = (dir: string): void => {
  const body = {
    inputs_digest: 'digest',
    units: [{ id: `acme#${ISSUE}`, step: 'implement', chain: ['plan', 'implement', 'review'] }],
    actions: [],
    held: [],
  };
  const receipt = { ...body, receipt_id: receiptId(body), slots: { slots: 4, test_slots: 1, light_only: false }, at: '2026-12-04T00:00:00.000Z' };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme' }));
  fs.writeFileSync(path.join(dir, 'wave-receipt.json'), JSON.stringify(receipt));
};

const entryAt = (status: string) => ({ issues: { [ISSUE]: { status, phase: 'implement' } } });

type Install = { result: ReturnType<typeof installStateFile>; after: unknown };

const install = (from: string, to: string): Install => {
  const dir = makeTempDir('queue-model');
  try {
    const livePath = path.join(dir, 'queue.json');
    fs.writeFileSync(livePath, JSON.stringify(entryAt(from)));
    if (to === 'in-flight') writeReceipt(dir);
    const result = installStateFile({ livePath, archiveDir: path.join(dir, 'archive'), content: JSON.stringify(entryAt(to)), entityKey: 'issues' });
    return { result, after: readJsonFile(livePath, 'queue.json') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

describe('queue transition model', () => {
  const taken = new Set<string>();

  test('the model and the pinned list name the same 11 edges', () => {
    expect(PINNED_EDGES).toHaveLength(11);
    expect(edgeGaps(PINNED_EDGES, modelEdges())).toEqual({ missing: [], extra: [] });
  });

  // The walk drives the real model, so an edge dropped from `QUEUE_TRANSITIONS` is never taken and fails the check below.
  describe.each(modelEdges())('edge %s', (edge) => {
    const [from, to] = edge.split('->');

    test('the queue write path installs it', () => {
      const { result, after } = install(from, to);
      expect(result).toEqual({ ok: true });
      expect((after as { issues: Record<string, { status: string }> }).issues[ISSUE].status).toBe(to);
      taken.add(edge);
    });
  });

  test('every pinned edge was taken through the write path', () => {
    expect(edgeGaps([...taken], PINNED_EDGES)).toEqual({ missing: [], extra: [] });
  });

  describe.each(PINNED_EDGES)('removing %s from a model', (edge) => {
    test('is reported as the one missing edge, by the model and by the taken set', () => {
      expect(edgeGaps(without(PINNED_EDGES, edge), modelEdges()).missing).toEqual([edge]);
      expect(edgeGaps(without([...taken], edge), PINNED_EDGES).missing).toEqual([edge]);
    });
  });

  test('a status outside QUEUE_STATUSES is refused', () => {
    expect(QUEUE_STATUSES).not.toContain('done');
    const { result, after } = install('ready', 'done');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain('valid values:');
    expect((after as { issues: Record<string, { status: string }> }).issues[ISSUE].status).toBe('ready');
  });
});
