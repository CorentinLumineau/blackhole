// Advisory Touch-Paths completeness heuristic: flags documented trigger→companion
// SSOT pairs (V-code row mint → facts.ts) when the companion path
// is missing from ## Touch-Paths. Pure finder; never a failing_checks entry (#575 precedent).

const looksLikeFilePath = (token: string): boolean =>
  !/\s/.test(token) && (token.includes('/') || /\.[A-Za-z0-9]+$/.test(token));

// V-INT-02: same convention as plan-quality-gate.check.ts — Touch-Paths and Critical Files bullets.
export const extractBacktickPaths = (sectionContent: string): string[] =>
  [...sectionContent.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter(looksLikeFilePath);

const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)[ \t]/;

// Opens a paragraph, a list item, a sentence or a semicolon clause, so a conditional "`x.ts` only
// if needed; otherwise not touched" and a wrapped line that happens to start with these words keep their paths.
const EXCLUSION_LABEL =
  /(?:^\s*(?:(?:[-*+]|\d+\.)[ \t]+)?|[.!?;]\s+)(?:\*\*)?(?:(?:explicitly|deliberately)\s+)?(?:\*\*)?(?:not touched|out of scope|no changes? to|do not (?:edit|touch))\b/i;

/** What follows a label that introduces its paths: an optional parenthesis, then a colon before any path. */
const LABEL_COLON = /^(?:[*\s]*\([^)]*\))?[^`.!?]*:/;

/** Before each blank line and each list item: the ends of a paragraph or list item. */
const BLOCK_BOUNDARY = /\r?\n(?=[ \t]*(?:\r?\n|(?:[-*+]|\d+\.)[ \t]))/;

/** `block` without its exclusions; `opensList` when it ends in a label whose paths are the list below it. */
const withoutExclusions = (block: string): { text: string; opensList: boolean } => {
  const label = EXCLUSION_LABEL.exec(block);
  if (!label) return { text: block, opensList: false };
  const before = block.slice(0, label.index);
  const rest = block.slice(label.index + label[0].length);
  const colon = LABEL_COLON.exec(rest);
  if (colon) return { text: before, opensList: /^[*\s]*$/.test(rest.slice(colon[0].length)) };
  const end = /[.!?;](?=\s)/.exec(rest);
  if (!end) return { text: before, opensList: false };
  const tail = withoutExclusions(rest.slice(end.index));
  return { text: before + tail.text, opensList: tail.opensList };
};

/**
 * The paths a `## Touch-Paths` section declares, without the files it names only to leave them alone
 * (plan-template.md § Touch-Paths). A label with a colon excludes the rest of its paragraph or list
 * item, or the list below it when nothing follows the colon; without one it excludes up to the end of its sentence or a semicolon.
 */
export const declaredTouchPaths = (touchPathsSection: string): string[] => {
  const paths: string[] = [];
  let excludedBelow: number | null = null;
  for (const block of touchPathsSection.split(BLOCK_BOUNDARY)) {
    if (!block.trim()) continue;
    const isItem = LIST_ITEM.test(block);
    const indent = isItem ? /[ \t]*(?=\S)/.exec(block)![0].length : -1;
    if (excludedBelow !== null && isItem && indent > excludedBelow) continue;
    const { text, opensList } = withoutExclusions(block);
    excludedBelow = opensList ? indent : null;
    paths.push(...extractBacktickPaths(text));
  }
  return paths;
};

export type TouchPathSsotPair = {
  triggerDescription: string;
  companionPath: string;
  constant: string;
  citation: string;
};

export const TOUCH_PATH_SSOT_PAIRS: TouchPathSsotPair[] = [
  {
    triggerDescription: 'src/references/blackhole-vcodes.md with row-add language',
    companionPath: 'scripts/lib/build/facts.ts',
    constant: 'VCODE_TABLE_ROW_COUNT',
    citation: 'V-GROUND-01 / ground-truth.check.ts:85-88',
  },
];

export type TouchPathSsotGap = {
  missingPath: string;
  reason: string;
};

const VCODE_TRIGGER_PATH = 'src/references/blackhole-vcodes.md';
const FACTS_PATH = 'scripts/lib/build/facts.ts';
const ROW_ADD_LANGUAGE = /\b(mint|new rows?|insert)\b|V-\S*row\b/i;

const vcodesRowAddTriggered = (declared: Set<string>, planBody: string): boolean =>
  declared.has(VCODE_TRIGGER_PATH) && ROW_ADD_LANGUAGE.test(planBody);

const gapReason = (pair: TouchPathSsotPair): string =>
  `Missing companion \`${pair.companionPath}\` for ${pair.triggerDescription} (${pair.constant}; ${pair.citation})`;

export const findTouchPathSsotGaps = (
  touchPathsSection: string,
  planBody: string
): TouchPathSsotGap[] => {
  const declared = new Set(declaredTouchPaths(touchPathsSection));
  if (declared.has(FACTS_PATH)) return [];

  const gaps: TouchPathSsotGap[] = [];
  if (vcodesRowAddTriggered(declared, planBody)) {
    gaps.push({ missingPath: FACTS_PATH, reason: gapReason(TOUCH_PATH_SSOT_PAIRS[0]) });
  }
  return gaps;
};
