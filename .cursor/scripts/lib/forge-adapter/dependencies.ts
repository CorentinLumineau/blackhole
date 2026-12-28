import { FORGE_DEP_LINE_RE, placeDependencyLines, splitDependencyLines } from '../dep-lines.ts';
import type { DependencyRef, DependencyTarget, ForgeDependencies, ForgeType } from './types.ts';

// The one get/set flow behind every backend's `getDependencies`/`setDependencies` (ADR-027): a
// backend supplies its native "blocked by" channel and its PR-body channel, and this module decides
// which edge goes where, writes only the difference, and reads the result back. An edge the native
// channel cannot hold (no native feature on the repo, a cross-repo or non-issue blocker on
// GitHub/Gitea, an issue blocker on GitLab) becomes a `Blocked by #N` line in the PR body, the
// fallback a human sees on any forge. An edge the planner passes back with its read tag (`via`)
// stays in that channel; one passed without it is placed afresh, native first, so a same-repo body
// line the planner resolved to a queue issue is promoted to a native issue edge.

/** One native edge as the forge lists it; `handle` is whatever the backend needs to delete it. */
export type NativeEdge = { ref: DependencyRef; handle: string | number };

export interface NativeDependencyChannel {
  /**
   * The target's native edges, or null when the forge answered that the feature does not exist
   * here (404/410). Any other failure, a 403 included (rate limit, token scope), throws.
   */
  list(target: DependencyTarget): NativeEdge[] | null | Promise<NativeEdge[] | null>;
  /** Whether a native edge of `target` can name `ref`. */
  holds(ref: DependencyRef, target: DependencyTarget): boolean;
  add(target: DependencyTarget, ref: DependencyRef): void | Promise<void>;
  remove(target: DependencyTarget, edge: NativeEdge): void | Promise<void>;
}

export interface BodyChannel {
  read(pr: number): string | Promise<string>;
  write(pr: number, body: string): void | Promise<void>;
}

/**
 * The repo a forge or a body line names, spelled as `own` when it is that repo. A forge ignores letter case in a request
 * but answers with its canonical spelling, while refs are compared exactly. An absent name means `own`.
 */
export const repoAsNamed = (named: string | null | undefined, own: string): string =>
  !named || named.toLowerCase() === own.toLowerCase() ? own : named;

/** GitLab numbers issues (`#N`) and merge requests (`!N`) apart; GitHub and Gitea share one sequence. */
const sigil = (ref: DependencyRef, forge: ForgeType): '#' | '!' => (forge === 'gitlab' && ref.kind === 'pr' ? '!' : '#');

/** The identity of an edge: two refs with one key are the same blocker. */
export const refKey = (ref: DependencyRef, forge: ForgeType): string => `${ref.repo}${sigil(ref, forge)}${ref.number}`;

export const dedupeRefs = (refs: DependencyRef[], forge: ForgeType): DependencyRef[] => {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = refKey(ref, forge);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const sameKeys = (a: DependencyRef[], b: DependencyRef[], forge: ForgeType): boolean => {
  const ka = new Set(a.map((r) => refKey(r, forge)));
  const kb = new Set(b.map((r) => refKey(r, forge)));
  return ka.size === kb.size && [...ka].every((k) => kb.has(k));
};

/** The ref of a `FORGE_DEP_LINE_RE` match. A line without a repo names `repo`. */
const refOf = (m: RegExpMatchArray, repo: string): DependencyRef => ({ repo: repoAsNamed(m[1], repo), number: Number(m[3]), kind: m[2] === '!' ? 'pr' : 'issue' });

/** The dependency lines of a PR body, in order, each once. */
export const parseBodyRefs = (body: string, repo: string, forge: ForgeType): DependencyRef[] => {
  const refs: DependencyRef[] = [];
  for (const line of body.split('\n')) {
    const m = line.trim().match(FORGE_DEP_LINE_RE[forge]);
    if (m) refs.push(refOf(m, repo));
  }
  return dedupeRefs(refs, forge);
};

/** `body` with exactly one dependency line per ref, canonical unless the body has one with a note, and no other. */
export const writeBodyRefs = (body: string, refs: DependencyRef[], repo: string, forge: ForgeType): string => {
  const wanted = dedupeRefs(refs, forge);
  const { kept, noted } = splitDependencyLines(
    body.trim() ? body.split('\n') : [],
    FORGE_DEP_LINE_RE[forge],
    (m) => refKey(refOf(m, repo), forge),
    new Set(wanted.map((ref) => refKey(ref, forge))),
  );
  const lines = wanted
    .filter((ref) => !noted.has(refKey(ref, forge)))
    .map((ref) => `Blocked by ${ref.repo === repo ? '' : ref.repo}${sigil(ref, forge)}${ref.number}`);
  return placeDependencyLines(kept, lines);
};

/** The PR body of the target; a target with no PR yet has none. */
const bodyOf = async (target: DependencyTarget, bodies: BodyChannel): Promise<string> => (target.pr == null ? '' : await bodies.read(target.pr));

export const readDependencies = async (
  forge: ForgeType,
  repo: string,
  target: DependencyTarget,
  native: NativeDependencyChannel,
  bodies: BodyChannel,
): Promise<ForgeDependencies> => {
  const edges = await native.list(target);
  const fromNative = (edges ?? []).map((e): DependencyRef => ({ ...e.ref, via: 'native' }));
  const fromBody = parseBodyRefs(await bodyOf(target, bodies), repo, forge).map((r): DependencyRef => ({ ...r, via: 'body' }));
  return { native: edges !== null, blockedBy: dedupeRefs([...fromNative, ...fromBody], forge) };
};

export const writeDependencies = async (
  forge: ForgeType,
  repo: string,
  target: DependencyTarget,
  blockedBy: DependencyRef[],
  native: NativeDependencyChannel,
  bodies: BodyChannel,
  initial?: { edges: NativeEdge[] | null; body?: string },
): Promise<ForgeDependencies> => {
  const want = dedupeRefs(blockedBy, forge);
  const edges = initial !== undefined ? initial.edges : await native.list(target);
  const wantNative = edges ? want.filter((ref) => ref.via === 'native' || (ref.via !== 'body' && native.holds(ref, target))) : [];
  const nativeKeys = new Set(wantNative.map((r) => refKey(r, forge)));
  const wantBody = want.filter((ref) => !nativeKeys.has(refKey(ref, forge)));
  let nextNative: DependencyRef[] = [];
  if (edges) {
    const have = new Set(edges.map((e) => refKey(e.ref, forge)));
    const kept: DependencyRef[] = [];
    for (const edge of edges) {
      if (!nativeKeys.has(refKey(edge.ref, forge))) await native.remove(target, edge);
      else kept.push(edge.ref);
    }
    const added: DependencyRef[] = [];
    for (const ref of wantNative) {
      if (!have.has(refKey(ref, forge))) {
        await native.add(target, ref);
        added.push(ref);
      }
    }
    nextNative = [...kept, ...added].map((r): DependencyRef => ({ ...r, via: 'native' }));
  }
  // No PR yet: there is no body to hold a line, so only the native channel is written.
  let finalBody = '';
  if (target.pr != null) {
    const body = initial?.body !== undefined ? initial.body : await bodies.read(target.pr);
    if (!sameKeys(parseBodyRefs(body, repo, forge), wantBody, forge)) {
      finalBody = writeBodyRefs(body, wantBody, repo, forge);
      await bodies.write(target.pr, finalBody);
    } else {
      finalBody = body;
    }
  }
  const fromBody = parseBodyRefs(finalBody, repo, forge).map((r): DependencyRef => ({ ...r, via: 'body' }));
  return { native: edges !== null, blockedBy: dedupeRefs([...nextNative, ...fromBody], forge) };
};

/**
 * True when a failed forge call says the endpoint or feature does not exist here: an `HTTP 404` or
 * `HTTP 410` status, never a bare number (an issue #404 or a repo `app-404` in the message is not a
 * status). A 403 is not that either: a rate limit or a token without the scope fails loudly.
 */
export const isUnavailable = (text: string): boolean => /\bHTTP\s*(?:404|410)\b/.test(text);

/** True when a failed forge call says this account may not make it: an `HTTP 403` status. */
export const isForbidden = (text: string): boolean => /\bHTTP\s*403\b/.test(text);
