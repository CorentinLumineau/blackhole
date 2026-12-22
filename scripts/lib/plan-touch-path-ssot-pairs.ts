// Advisory Touch-Paths completeness heuristic: flags documented trigger→companion
// SSOT pairs (V-code row mint → facts.ts) when the companion path
// is missing from ## Touch-Paths. Pure finder; never a failing_checks entry (#575 precedent).

const looksLikeFilePath = (token: string): boolean =>
  !/\s/.test(token) && (token.includes('/') || /\.[A-Za-z0-9]+$/.test(token));

// V-INT-02: same convention as plan-quality-gate.check.ts — Touch-Paths and Critical Files bullets.
export const extractBacktickPaths = (sectionContent: string): string[] =>
  [...sectionContent.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter(looksLikeFilePath);

// Opens at the start of a line (list marker allowed) or of a sentence, so a conditional
// "`x.ts` only if needed; otherwise not touched" keeps its path.
const EXCLUSION_LABEL =
  /(?:^[ \t]*(?:(?:[-*+]|\d+\.)[ \t]+)?|[.!?]\s+)(?:\*\*)?(?:(?:explicitly|deliberately)\s+)?(?:\*\*)?(?:not touched|out of scope|no changes? to|do not (?:edit|touch))\b/im;

/** Before each blank line and each list item: the ends of a paragraph or list item. */
const BLOCK_BOUNDARY = /\n(?=[ \t]*(?:\n|(?:[-*+]|\d+\.)[ \t]))/;

/**
 * The paths a `## Touch-Paths` section declares. Within a paragraph or list item, everything from an
 * exclusion label (plan-template.md § Touch-Paths) to the end of that block names files the plan
 * leaves alone, so it declares nothing.
 */
export const declaredTouchPaths = (touchPathsSection: string): string[] =>
  touchPathsSection.split(BLOCK_BOUNDARY).flatMap((block) => {
    const label = EXCLUSION_LABEL.exec(block);
    return extractBacktickPaths(label ? block.slice(0, label.index) : block);
  });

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
