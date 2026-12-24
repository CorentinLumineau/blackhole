// Types of the vendored `slop-citation-check.mjs`, which is never hand-edited: only what `review-aggregate.ts` calls.
export type SlopCitation = { code: string; file: string; line: number; value: string | undefined; axis?: string; setFile?: string };
export type SlopVerdict = { verdict: 'VERIFIED' } | { verdict: 'NOT_VERIFIED'; reason: string; detail: string };
/** One git snapshot of base and head; opaque to callers, which only hand it to `decide`. */
export type SlopIo = { readonly mb: string; readonly tips: readonly string[] };
export function decide(citation: SlopCitation, io: SlopIo): SlopVerdict;
export function gitIo(options: { base: string; head?: string; cwd?: string }): SlopIo;
