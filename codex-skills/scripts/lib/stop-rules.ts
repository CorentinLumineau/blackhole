import type { Initiative, StopRules } from './campaign-status/types.ts';
import type { Loop } from './improvement-loop/read-loops.ts';

// The limits an initiative sets on itself. One that reaches a limit is `paused`: it gets no worker until the
// owner resumes it, and the other initiatives go on. Everything here is a function of queue.json and the loop ledgers.

type Initiatives = Record<string, Initiative>;

const RULES: Record<keyof StopRules, { ok: (v: unknown) => boolean; want: string }> = {
  max_consecutive_failures: { ok: (v) => Number.isInteger(v) && (v as number) > 0, want: 'a positive integer' },
  min_kpi_delta: { ok: (v) => typeof v === 'number' && Number.isFinite(v), want: 'a number' },
};

/** Why `raw` is not a set of stop rules, or null. */
export function stopRulesError(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'stop_rules is not an object';
  const names = Object.keys(raw);
  if (!names.length) return `stop_rules is empty; it holds ${Object.keys(RULES).join(', ')}`;
  for (const name of names) {
    const rule = Object.hasOwn(RULES, name) ? RULES[name as keyof StopRules] : undefined;
    if (!rule) return `stop_rules has unknown rule ${JSON.stringify(name)}; valid rules: ${Object.keys(RULES).join(', ')}`;
    if (!rule.ok((raw as Record<string, unknown>)[name])) return `stop_rules ${name} is not ${rule.want}`;
  }
  return null;
}

/** The rule `ini` broke since it was last resumed, with what was observed, or null. */
export function brokenRule(id: string, ini: Initiative, loops: Loop[]): string | null {
  const { max_consecutive_failures: maxFailures, min_kpi_delta: minDelta } = ini.stop_rules ?? {};
  const since = ini.resumed_at ? Date.parse(ini.resumed_at) : -Infinity;
  const mine = loops
    .filter((l) => l.manifest.initiative.id === id)
    // An attempt whose commit is its own base changed nothing: it records that the loop has no idea left, not a failure.
    .map((l) => ({ loop: l.manifest, attempts: l.entries.filter((e) => Date.parse(e.date) > since && e.commit !== e.base) }));

  if (maxFailures !== undefined) {
    const events = [
      ...(ini.failed_prs ?? []).map((f) => ({ at: Date.parse(f.at), failed: true, what: `pull request #${f.pr} closed unmerged` })),
      ...mine.flatMap(({ loop, attempts }) => attempts.map((e) => ({ at: Date.parse(e.date), failed: e.verdict === 'discarded', what: `attempt on loop ${loop.id} discarded` }))),
    ].filter((e) => e.at > since).sort((a, b) => a.at - b.at);
    const failures = events.slice(events.findLastIndex((e) => !e.failed) + 1);
    if (failures.length >= maxFailures) return `max_consecutive_failures ${maxFailures}: ${failures.length} in a row, last: ${failures.at(-1)!.what}`;
  }
  if (minDelta !== undefined) {
    for (const { loop, attempts } of mine) {
      const delta = attempts.findLast((e) => e.delta !== null)?.delta;
      if (delta === undefined || delta === null) continue;
      const gain = loop.direction === 'lower' ? -delta : delta;
      if (gain < minDelta) return `min_kpi_delta ${minDelta}: the last measured attempt on loop ${loop.id} gained ${Number(gain.toPrecision(12))}`;
    }
  }
  return null;
}

/** The initiatives with each active one that broke a rule `paused`, and the ids that changed. Pure. */
export function pauseBroken(initiatives: Initiatives, loops: Loop[]): { initiatives: Initiatives; paused: string[] } {
  const out = { ...initiatives };
  const paused: string[] = [];
  for (const [id, ini] of Object.entries(initiatives)) {
    const reason = ini.status === 'active' ? brokenRule(id, ini, loops) : null;
    if (!reason) continue;
    out[id] = { ...ini, status: 'paused', pause_reason: reason };
    paused.push(id);
  }
  return { initiatives: out, paused };
}

/** `ini` active again: failures from before `at` no longer count. */
export function resumed(ini: Initiative, at: string): Initiative {
  const { pause_reason: _reason, failed_prs: _failures, ...rest } = ini;
  return { ...rest, status: 'active', resumed_at: at };
}

/**
 * Records what a forge sync saw, by the forge's own times: a pull request closed unmerged extends the run of failures, a merged one
 * ends the run before it. `merged` holds every merge in view, not only new ones: the campaign marks its own before the sync sees them.
 */
export function recordPrOutcomes(initiatives: Initiatives, members: ReadonlyMap<string, string>, seen: { merged: Array<{ issue: number; at: string }>; closed: Array<{ issue: number; pr: number; at: string }> }): Initiatives {
  const out = { ...initiatives };
  const of = (n: number): string | undefined => {
    const id = members.get(String(n));
    return id !== undefined && out[id] ? id : undefined;
  };
  for (const { issue, pr, at } of seen.closed) {
    const id = of(issue);
    const known = id ? (out[id].failed_prs ?? []) : [];
    if (id && !known.some((f) => f.pr === pr)) out[id] = { ...out[id], failed_prs: [...known, { pr, at }] };
  }
  for (const merge of seen.merged) {
    const id = of(merge.issue);
    if (!id || !out[id].failed_prs) continue;
    const { failed_prs, ...rest } = out[id];
    const later = failed_prs.filter((f) => Date.parse(f.at) > Date.parse(merge.at));
    out[id] = later.length ? { ...rest, failed_prs: later } : rest;
  }
  return out;
}
