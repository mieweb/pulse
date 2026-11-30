import { describe, expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';
import { describeError } from '@/features/upload/core/upload-log';

import { exportFailureCopy, VOICEOVER_EXPORT_NEEDS_IPHONE } from './use-export';

// Only the failure copy is under test: the hook's database and native merge are stubbed out.
jest.mock('drizzle-orm/expo-sqlite', () => ({ useLiveQuery: () => ({ data: [] }) }));
jest.mock('@/db/voiceovers', () => ({}));
jest.mock('@/features/recorder/recorder-format', () => ({}));
jest.mock('./editor-merge', () => ({}));
jest.mock('./merged-export', () => ({}));

const segments = [{ label: '1' }, { label: '2' }] as Segment[];

describe('exportFailureCopy', () => {
  it('names the voiceover limit when Android refuses to merge voiceover audio', () => {
    // Android's merge throws this; `describeError` drops the closing period before the match.
    const why = describeError(new Error('Voiceover export is currently supported on iOS only.'));
    expect(why).toBe('Voiceover export is currently supported on iOS only');
    expect(exportFailureCopy(why, segments)).toBe(
      'This draft has voiceover audio. Open it on an iPhone to export it for now.',
    );
    // The export screen keys its "isn’t on Android yet" title and missing Try again on this text.
    expect(exportFailureCopy(why, segments)).toBe(VOICEOVER_EXPORT_NEEDS_IPHONE);
  });

  it('names the failing clip by its badge', () => {
    const why = describeError(new Error('Clip 2 (b.mp4): decoder failed.'));
    expect(exportFailureCopy(why, segments)).toBe(
      'Pulse couldn’t add clip 2 to the video. Try again; if it fails again, replace or remove that clip.',
    );
  });

  it('falls back to the generic copy', () => {
    expect(exportFailureCopy(describeError(new Error('Something else.')), segments)).toBe(
      'Pulse couldn’t put your clips together. Try again.',
    );
  });
});
