/** The SKILL.md `allowed-tools` gate's reader: decodes the frontmatter value the way consumers do and
 * fails closed on any spelling it cannot read unambiguously. `copyStandaloneSkills` is its caller. */

/** Splits an inline `allowed-tools` string into entries on commas/whitespace outside parentheses,
 * so `Bash(git status:*)` stays one entry. Throws on unbalanced parentheses. */
const splitToolEntries = (text: string): string[] => {
  const entries: string[] = [];
  let cur = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') {
      if (depth === 0) throw new Error('allowed-tools: unbalanced parentheses');
      depth--;
    }
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (cur) entries.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (depth !== 0) throw new Error('allowed-tools: unbalanced parentheses');
  if (cur) entries.push(cur);
  return entries.map((e) => e.replace(/^[[\s'"]+|[\]\s'"]+$/g, '')).filter(Boolean);
};

const FENCE = /^---[ \t]*$/;
const PLAIN_KEY = /^([A-Za-z0-9_][\w.-]*)[ \t]*:(?:[ \t]|$)/;
/** The YAML between a SKILL.md's frontmatter fences (trailing whitespace tolerated, as readers do), or
 * `undefined` when the first non-blank line lacks `---`; a malformed opener or no closing fence throws. */
const frontmatterBlock = (skillMd: string): string | undefined => {
  // Bun.YAML.parse breaks lines on a lone CR too; the line-based guards below would not see past it.
  if (/\r(?!\n)/.test(skillMd)) throw new Error('allowed-tools: SKILL.md contains a lone carriage return');
  const lines = skillMd.replace(/^﻿/, '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() !== '');
  if (start < 0 || !lines[start]!.startsWith('---')) return undefined;
  if (!FENCE.test(lines[start]!)) throw new Error('allowed-tools: frontmatter opening fence is malformed');
  const end = lines.findIndex((l, i) => i > start && FENCE.test(l));
  if (end < 0) throw new Error('allowed-tools: frontmatter has no closing fence');
  return lines.slice(start + 1, end).join('\n');
};

const indentOf = (line: string): number => /^ */.exec(line)![0].length;

/** Lower-cased top-level keys of a frontmatter block. Only plain keys are accepted at the top level
 * (beside `- ` items and comments): `Bun.YAML.parse` keeps the last of two equal keys silently, so a
 * quoted, escaped, anchored, tagged, explicit, merge or flow-mapping key could collapse a duplicate
 * out of sight. Such a line throws instead. */
const topLevelKeys = (fm: string): string[] => {
  const lines = fm.split('\n').filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
  const base = lines.length > 0 ? indentOf(lines[0]!) : 0;
  return lines.flatMap((line) => {
    if (indentOf(line) > base) return [];
    const rest = line.slice(base);
    const key = indentOf(line) === base ? PLAIN_KEY.exec(rest)?.[1] : undefined;
    if (key !== undefined) return [key.toLowerCase()];
    if (indentOf(line) === base && /^-(?:[ \t]|$)/.test(rest)) return [];
    throw new Error(`allowed-tools: frontmatter line is not a plain top-level key: ${line.trim()}`);
  });
};

/** Entries of a SKILL.md frontmatter `allowed-tools`, read from the frontmatter as decoded by
 * `Bun.YAML.parse` (the decoder consumers use), so quoting, escapes, aliases, casing and
 * indentation cannot hide an entry. Fails closed: invalid YAML, a non-mapping frontmatter, a
 * non-plain top-level key (`topLevelKeys`), a repeated key or a value that is neither a string nor
 * a list of strings throws. */
export const allowedToolEntries = (skillMd: string): string[] => {
  const fm = frontmatterBlock(skillMd);
  if (fm === undefined) return [];
  if (topLevelKeys(fm).filter((k) => k === 'allowed-tools').length > 1) {
    throw new Error('allowed-tools: key appears more than once in frontmatter');
  }
  let doc: unknown;
  try {
    doc = Bun.YAML.parse(fm);
  } catch (e) {
    throw new Error(`allowed-tools: frontmatter is not valid YAML (${(e as Error).message})`);
  }
  if (doc === null) return [];
  if (typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('allowed-tools: frontmatter must be a YAML mapping');
  }
  const keys = Object.keys(doc).filter((k) => k.trim().toLowerCase() === 'allowed-tools');
  if (keys.length === 0) return [];
  const value = (doc as Record<string, unknown>)[keys[0]!];
  if (typeof value === 'string') return splitToolEntries(value);
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
    return (value as string[]).flatMap(splitToolEntries);
  }
  throw new Error('allowed-tools: value must be a string or a list of strings');
};

/** True for a bare `Bash` or a `Bash(...)` whose argument is only wildcards/colons (or empty), any case. */
export const isUnrestrictedBash = (entry: string): boolean => {
  const m = /^bash(?:\(([\s\S]*)\))?$/i.exec(entry.trim());
  if (!m) return false;
  return m[1] === undefined || /^[\s*:]*$/.test(m[1]);
};
