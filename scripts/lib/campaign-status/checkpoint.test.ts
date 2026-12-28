import { describe, expect, test } from 'bun:test';
import {
  checkpointItems,
  checkpointSection,
  checkpointWorkers,
  hasCheckpointSection,
} from './checkpoint.ts';
import * as dashboard from './dashboard.ts';

describe('hasCheckpointSection', () => {
  test('matches line-anchored headings and ignores undefined or mid-line mentions', () => {
    expect(hasCheckpointSection(undefined, 'Headline')).toBe(false);
    expect(hasCheckpointSection('See `## Headline` in notes.', 'Headline')).toBe(false);
    expect(hasCheckpointSection('## Headline  \nValue\n', 'Headline')).toBe(true);
    expect(hasCheckpointSection('# Title\n\n## Headline\n', 'Headline')).toBe(true);
  });
});

describe('checkpointSection', () => {
  test('returns trimmed body up to the next section or null when absent or empty', () => {
    expect(checkpointSection(undefined, 'Headline')).toBeNull();
    expect(checkpointSection('## Headline\n\n   \n## Next\nBody\n', 'Headline')).toBeNull();
    expect(checkpointSection('## Headline\n\n  Ready to merge  \n\n## Next\nOther\n', 'Headline')).toBe('Ready to merge');
    expect(checkpointSection('## Last\nTrailing section\n', 'Last')).toBe('Trailing section');
  });
});

describe('checkpointItems', () => {
  test('strips bullets and filters blank lines and empty markers', () => {
    const body = [
      '## Blocking the run',
      '',
      '- First blocker',
      '* Second blocker',
      '- none',
      '- (none)',
      '- none (barrier cleared)',
      '- n/a',
      '- nothing.',
      '- —',
      'Plain line item',
      '',
    ].join('\n');
    expect(checkpointItems(body, 'Blocking the run')).toEqual([
      'First blocker',
      'Second blocker',
      'Plain line item',
    ]);
  });

  test('returns empty array when section is missing or only has an empty marker', () => {
    expect(checkpointItems(undefined, 'Ready set')).toEqual([]);
    expect(checkpointItems('## Ready set\n\nnone\n', 'Ready set')).toEqual([]);
  });
});

describe('checkpointWorkers', () => {
  test('returns only bulleted lines from In-flight workers, ignoring prose and wrapped lines', () => {
    const body = [
      '## In-flight workers',
      '',
      'Introductory sentence is not a worker.',
      '- implementer on #3348',
      '  wrapped detail line',
      '* reviewer on #3347',
      '- none (barrier cleared)',
      '',
      '## Next',
      '- unrelated bullet',
    ].join('\n');
    expect(checkpointWorkers(body)).toEqual(['implementer on #3348', 'reviewer on #3347']);
  });

  test('returns empty array when absent or empty', () => {
    expect(checkpointWorkers(undefined)).toEqual([]);
    expect(checkpointWorkers('## In-flight workers\n\n- none\n')).toEqual([]);
  });
});

describe('dashboard.ts re-exports checkpoint helpers', () => {
  test('keeps public exports identical for existing callers', () => {
    expect(dashboard.hasCheckpointSection).toBe(hasCheckpointSection);
    expect(dashboard.checkpointSection).toBe(checkpointSection);
    expect(dashboard.checkpointItems).toBe(checkpointItems);
    expect(dashboard.checkpointWorkers).toBe(checkpointWorkers);
  });
});
