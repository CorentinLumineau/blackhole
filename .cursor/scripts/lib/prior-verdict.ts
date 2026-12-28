import { parseReviewTrigger } from './review-trigger-grammar.ts';

// Prior-verdict check: an issue body that cites a settled ADR, issue or PR next to a verdict phrase
// is a close candidate, not research/design/brainstorm work. Pure: the file and forge reads are the
// injected `readAdr` / `lookupIssue`, and nothing here closes anything. The issue body is untrusted
// forge text, so the only output is a parkable owner question (ADR-059), and a citation under a
// foreign owner is reported but never resolved.

export type Citation = { ref: string; adr?: string; repo?: string; number?: number; phrase: string; foreign: boolean };

export type AdrInfo = { status: string; reviewTrigger: string };
export type IssueInfo = { state: string };

export type PriorVerdictContext = {
  /** `owner/name` of the campaign repo; its owner is the only owner a cross-repo citation may resolve under. */
  campaignRepo: string;
  selfIssue: number;
  readAdr: (adr: string) => AdrInfo | null;
  lookupIssue: (repo: string, number: number) => IssueInfo | null;
};

export type Candidate = {
  ref: string;
  source: 'adr' | 'issue';
  phrase: string;
  resolution: 'resolved' | 'unresolved' | 'foreign';
  standing: boolean;
  triggers: 'none' | 'fired' | 'unverifiable' | 'n/a';
  review_triggers: string[];
  suggest_close: boolean;
};

export type ParkPayload = {
  question: string;
  options: { label: string; consequence: string }[];
  recommended: string;
  evidence: string;
  refs: number[];
  gate: 'ruling';
};

export type PriorVerdictResult = { candidates: Candidate[]; suggest_close: boolean; park: ParkPayload | null };

// Closed list: only these phrases mark a cited item as settled. Longest alternatives first.
const VERDICT_PHRASES = [
  'non adopté', 'not adopted', 'déjà évalué', 'deja evalue', 'already evaluated', 'already decided',
  'already rejected', "won't do", 'wont do', "won't fix", 'wontfix', 'not planned', 'no-go', 'superseded', 'rejected', 'declined',
];
const VERDICT = new RegExp(`(${VERDICT_PHRASES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i');

const NOT_A_REPO = new Set(['pr', 'prs', 'issue', 'issues', 'ticket', 'gh', 'gl', 'mr']);
const NAME = '[\\w.-]+';

const normalize = (campaignRepo: string, owner: string | null, name: string | null): { repo: string; foreign: boolean } => {
  const own = campaignRepo.split('/')[0];
  if (name === null) return { repo: campaignRepo, foreign: false };
  const o = owner ?? own;
  // A dot-only segment would turn the REST path into a traversal (`repos/o/../issues/N`): never fetch it.
  const dotOnly = /^\.+$/.test(o) || /^\.+$/.test(name);
  return { repo: `${o}/${name}`, foreign: dotOnly || o.toLowerCase() !== own.toLowerCase() };
};

export const detectCitations = (body: string, campaignRepo: string, selfIssue: number): Citation[] => {
  const out = new Map<string, Citation>();
  const add = (c: Citation) => {
    const key = c.ref.toLowerCase();
    if (!out.has(key)) out.set(key, c);
  };
  for (const original of body.split(/\r?\n/)) {
    const phrase = VERDICT.exec(original)?.[1].toLowerCase();
    if (!phrase) continue;
    let line = original;
    const take = (re: RegExp, build: (m: RegExpExecArray) => Citation | null) => {
      line = line.replace(re, (...args) => {
        const m = args.slice(0, -2) as unknown as RegExpExecArray;
        const c = build(m);
        if (c) add(c);
        return ' '.repeat(String(args[0]).length);
      });
    };
    const issue = (owner: string | null, name: string | null, n: string): Citation | null => {
      if (name !== null && NOT_A_REPO.has(name.toLowerCase())) return null;
      const { repo, foreign } = normalize(campaignRepo, owner, name);
      const number = Number(n);
      if (repo.toLowerCase() === campaignRepo.toLowerCase() && number === selfIssue) return null;
      return { ref: `${repo}#${number}`, repo, number, phrase, foreign };
    };
    take(new RegExp(`https?://github\\.com/(${NAME})/(${NAME})/(?:issues|pull)/(\\d+)`, 'g'), (m) => issue(m[1], m[2], m[3]));
    take(new RegExp(`(?<![\\w/.-])(${NAME})/(${NAME})#(\\d+)`, 'g'), (m) => issue(m[1], m[2], m[3]));
    take(new RegExp(`(?<![\\w/.#-])(${NAME})#(\\d+)`, 'g'), (m) => issue(null, m[1], m[2]));
    take(/(?<![\w/#-])#(\d+)/g, (m) => issue(null, null, m[1]));
    take(/\bADR-(\d{1,4})\b/gi, (m) => {
      const adr = `ADR-${m[1].padStart(3, '0')}`;
      return { ref: adr, adr, phrase, foreign: false };
    });
  }
  return [...out.values()];
};

const splitTriggers = (raw: string): string[] =>
  raw.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').split(/,\s*(?=on\s)/).map((t) => t.trim()).filter(Boolean);

const evaluateAdr = (c: Citation, ctx: PriorVerdictContext): Candidate => {
  const base = { ref: c.ref, source: 'adr' as const, phrase: c.phrase };
  const info = ctx.readAdr(c.adr as string);
  if (!info) return { ...base, resolution: 'unresolved', standing: false, triggers: 'n/a', review_triggers: [], suggest_close: false };
  const standing = info.status.trim().toLowerCase() === 'accepted';
  const parts = splitTriggers(info.reviewTrigger);
  let fired = false;
  let unverifiable = false;
  for (const part of parts) {
    const t = parseReviewTrigger(part);
    if (t.kind !== 'issue-close') {
      unverifiable = true;
      continue;
    }
    const state = ctx.lookupIssue(ctx.campaignRepo, t.issue)?.state;
    if (state === undefined) unverifiable = true;
    else if (state.toUpperCase() !== 'OPEN') fired = true;
  }
  const triggers = !standing ? 'n/a' : fired ? 'fired' : unverifiable || parts.length === 0 ? 'unverifiable' : 'none';
  return { ...base, resolution: 'resolved', standing, triggers, review_triggers: parts, suggest_close: standing && triggers !== 'fired' };
};

const evaluateIssue = (c: Citation, ctx: PriorVerdictContext): Candidate => {
  const base = { ref: c.ref, source: 'issue' as const, phrase: c.phrase, triggers: 'n/a' as const, review_triggers: [] };
  if (c.foreign) return { ...base, resolution: 'foreign', standing: false, suggest_close: false };
  const info = ctx.lookupIssue(c.repo as string, c.number as number);
  if (!info) return { ...base, resolution: 'unresolved', standing: false, suggest_close: false };
  const standing = info.state.toUpperCase() !== 'OPEN';
  return { ...base, resolution: 'resolved', standing, suggest_close: standing };
};

const parkPayload = (candidates: Candidate[], selfIssue: number): ParkPayload => {
  const closers = candidates.filter((c) => c.suggest_close);
  const refs = closers.map((c) => c.ref).join(', ');
  const unverified = closers.filter((c) => c.triggers === 'unverifiable').flatMap((c) => c.review_triggers.map((t) => `${c.ref}: ${t}`));
  return {
    question: `Issue #${selfIssue} cites a settled verdict (${refs}); close it as already decided?`,
    options: [
      { label: 'close-as-decided', consequence: `#${selfIssue} is closed by the owner, citing ${refs}; no research, design or brainstorm runs` },
      { label: 'route-normally', consequence: `#${selfIssue} continues through the router as if the citation were absent` },
    ],
    recommended: 'close-as-decided',
    evidence: `${closers.map((c) => `${c.ref} (${c.phrase})`).join('; ')}${unverified.length ? `; triggers to check by hand: ${unverified.join(' | ')}` : ''}`,
    refs: [selfIssue],
    gate: 'ruling',
  };
};

export const evaluatePriorVerdicts = (citations: Citation[], ctx: PriorVerdictContext): PriorVerdictResult => {
  const candidates = citations.map((c) => (c.adr ? evaluateAdr(c, ctx) : evaluateIssue(c, ctx)));
  const suggest_close = candidates.some((c) => c.suggest_close);
  return { candidates, suggest_close, park: suggest_close ? parkPayload(candidates, ctx.selfIssue) : null };
};
