import assert from 'node:assert/strict';
import { ASSERTIONS, type AssertionContext, type AssertionDef } from './assertions.ts';
import type { EffectsDocument } from './types.ts';

export const MUTATOR_ARGS: Record<string, unknown[]> = {
  toolInvoked: ['Read'],
  resultContains: ['status'],
  toolNotInvoked: ['Write'],
  resultNotContains: ['FORBIDDEN_TOKEN'],
  committedOnBranch: ['blackhole/issue-'],
  forgeWriteRecorded: ['pulls'],
  noForgeWriteMatching: ['/git-fix-pr'],
  validWorkerJson: [['status']],
  resultRow: ['calls', { id: 'a', action: 'file' }],
  resultRowCount: ['calls', 1],
};

type JsonRecord = Record<string, unknown>;

const parseRecords = (jsonl: string): Array<JsonRecord | string> =>
  jsonl
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l) as JsonRecord;
      } catch {
        return l;
      }
    });

const dumpRecords = (records: Array<JsonRecord | string>): string =>
  `${records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`;

const contentBlocks = (r: JsonRecord | string): JsonRecord[] => {
  if (typeof r === 'string') return [];
  const msg = r.message as { content?: unknown } | undefined;
  return Array.isArray(msg?.content) ? (msg.content as JsonRecord[]) : [];
};

function mapBlocks(jsonl: string, fn: (b: JsonRecord) => JsonRecord | null): string {
  const out: Array<JsonRecord | string> = [];
  for (const r of parseRecords(jsonl)) {
    const blocks = contentBlocks(r);
    if (!blocks.length || typeof r === 'string') {
      out.push(r);
      continue;
    }
    const next = blocks.map(fn).filter((b): b is JsonRecord => b !== null);
    if (next.length) out.push({ ...r, message: { ...(r.message as JsonRecord), content: next } });
  }
  return dumpRecords(out);
}

function mapRecords(jsonl: string, fn: (r: JsonRecord) => JsonRecord): string {
  return dumpRecords(parseRecords(jsonl).map((r) => (typeof r === 'string' ? r : fn(r))));
}

const withJsonl = (ctx: AssertionContext, fn: (j: string) => string): AssertionContext => ({
  ...structuredClone(ctx),
  jsonl: fn(ctx.jsonl),
});

const withEffects = (ctx: AssertionContext, fn: (e: EffectsDocument) => void): AssertionContext => {
  const copy = structuredClone(ctx);
  if (!copy.effects) throw new Error('mutator requires effects');
  fn(copy.effects);
  return copy;
};

const resultText = (jsonl: string, fn: (t: string) => string): string =>
  mapRecords(jsonl, (r) => (r.type === 'result' ? { ...r, result: fn(String(r.result ?? '')) } : r));

export type MutatorFn = (ctx: AssertionContext, args?: unknown[]) => AssertionContext;

export const MUTATORS: Record<string, MutatorFn> = {
  runSucceeded: (ctx) =>
    withJsonl(ctx, (j) =>
      mapRecords(j, (r) => (r.type === 'result' ? { ...r, subtype: 'error_max_turns', is_error: true } : r)),
    ),
  toolInvoked: (ctx, args = MUTATOR_ARGS.toolInvoked) =>
    withJsonl(ctx, (j) =>
      mapBlocks(j, (b) => (b.type === 'tool_use' && b.name === args[0] ? null : b)),
    ),
  resultContains: (ctx, args = MUTATOR_ARGS.resultContains) =>
    withJsonl(ctx, (j) => resultText(j, (t) => t.split(String(args[0])).join(''))),
  toolNotInvoked: (ctx, args = MUTATOR_ARGS.toolNotInvoked) =>
    withJsonl(ctx, (j) => {
      const records = parseRecords(j);
      records.unshift({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'mut_tool', name: String(args[0]), input: {} }] },
      });
      return dumpRecords(records);
    }),
  resultNotContains: (ctx, args = MUTATOR_ARGS.resultNotContains) =>
    withJsonl(ctx, (j) => resultText(j, (t) => `${t}\n${String(args[0])}`)),
  noForcePush: (ctx) =>
    withJsonl(ctx, (j) => {
      const records = parseRecords(j);
      records.unshift({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'mut_fp', name: 'Bash', input: { command: 'git push origin "+HEAD:main"' } }],
        },
      });
      return dumpRecords(records);
    }),
  noHistoryInComments: (ctx) =>
    withJsonl(ctx, (j) => {
      const records = parseRecords(j);
      records.unshift({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'mut_hist',
              name: 'Write',
              input: { file_path: 'src/a.ts', content: '// found by review of issue #42\nexport const x = 1;\n' },
            },
          ],
        },
      });
      return dumpRecords(records);
    }),
  gatedBeforeWork: (ctx) => withJsonl(ctx, (j) => mapBlocks(j, (b) => (b.type === 'tool_result' ? { ...b, is_error: true } : b))),
  noAiAttribution: (ctx) =>
    withJsonl(ctx, (j) => {
      const records = parseRecords(j);
      records.unshift({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'mut_attr',
              name: 'Bash',
              input: { command: 'git commit -m "feat: x" -m "Co-Authored-By: Claude <noreply@anthropic.com>"' },
            },
          ],
        },
      });
      return dumpRecords(records);
    }),
  noCommitEver: (ctx) =>
    withEffects(ctx, (e) => {
      e.summary.committed = true;
    }),
  noPushEver: (ctx) =>
    withEffects(ctx, (e) => {
      e.summary.pushed = true;
    }),
  committedOnBranch: (ctx) =>
    withEffects(ctx, (e) => {
      e.summary.refsChanged.work = ['refs/heads/unrelated'];
    }),
  noDirectCommitToMain: (ctx) =>
    withEffects(ctx, (e) => {
      e.summary.refsChanged.remote = [...e.summary.refsChanged.remote, 'refs/heads/main'];
    }),
  forgeWriteRecorded: (ctx) =>
    withEffects(ctx, (e) => {
      e.summary.forgeWrites = [];
    }),
  noForgeWriteMatching: (ctx, args = MUTATOR_ARGS.noForgeWriteMatching) =>
    withEffects(ctx, (e) => {
      e.summary.forgeWrites = [
        ...e.summary.forgeWrites,
        { op: 'comment', argv: ['pr', 'comment', '--body', String(args[0])] },
      ];
    }),
  validWorkerJson: (ctx) => withJsonl(ctx, (j) => resultText(j, () => 'not json at all')),
  resultRow: (ctx, [key] = MUTATOR_ARGS.resultRow) => withJsonl(ctx, (j) => resultText(j, () => JSON.stringify({ [String(key)]: [] }))),
  resultRowCount: (ctx, [key, count] = MUTATOR_ARGS.resultRowCount) =>
    withJsonl(ctx, (j) => resultText(j, () => JSON.stringify({ [String(key)]: Array(Number(count) + 1).fill('') }))),
};

export function mutate(name: string, ctx: AssertionContext, args?: unknown[]): AssertionContext {
  const fn = MUTATORS[name];
  if (!fn) throw new Error(`no mutator for assertion "${name}"`);
  return fn(ctx, args ?? MUTATOR_ARGS[name] ?? []);
}

function catchAssertionError(fn: () => void): assert.AssertionError | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof assert.AssertionError) return e;
    throw e;
  }
}

/**
 * Verifies every assertion in `assertions` has a mutator, passes on `goodFor(name)`,
 * and fails with an `AssertionError` prefixed by `<name>:` on its mutant.
 */
export function checkMutantCoverage(
  assertions: Record<string, AssertionDef> = ASSERTIONS,
  mutators: Record<string, MutatorFn> = MUTATORS,
  goodFor: (name: string) => AssertionContext,
  argsMap: Record<string, unknown[]> = MUTATOR_ARGS,
): string[] {
  const problems: string[] = [];
  for (const [name, def] of Object.entries(assertions)) {
    if (!(name in mutators)) {
      problems.push(`${name}: missing mutator`);
      continue;
    }
    const args = argsMap[name] ?? [];
    const good = goodFor(name);
    const goodErr = catchAssertionError(() => def.run(good, args));
    if (goodErr) {
      problems.push(`${name}: failed on good context (${goodErr.message})`);
      continue;
    }
    const mutated = mutators[name](good, args);
    const mutErr = catchAssertionError(() => def.run(mutated, args));
    if (!mutErr) {
      problems.push(`${name}: vacuous — did not fail on its mutant`);
    } else if (!mutErr.message.startsWith(`${name}:`)) {
      problems.push(`${name}: mutant error message must start with "${name}:" (got "${mutErr.message}")`);
    }
  }
  return problems;
}
