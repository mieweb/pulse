import { describe, expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';
import { describeError } from '@/features/upload/core/upload-log';

import { exportFailureCopy } from './use-export';

// Only the failure copy is under test: the hook's database and native merge are stubbed out.
jest.mock('drizzle-orm/expo-sqlite', () => ({ useLiveQuery: () => ({ data: [] }) }));
jest.mock('@/db/voiceovers', () => ({}));
jest.mock('@/features/recorder/recorder-format', () => ({}));
jest.mock('./editor-merge', () => ({}));
jest.mock('./merged-export', () => ({}));

const segments = [{ label: '1' }, { label: '2' }] as Segment[];

describe('exportFailureCopy', () => {
  it('names the failing clip by its badge', () => {
    const why = describeError(new Error('Clip 2 (b.mp4): decoder failed.'));
    expect(exportFailureCopy(why, segments)).toBe(
      'Pulse couldn’t add Beat 2 to the video. Try again; if it fails again, replace or remove that clip.',
    );
  });

  it('identifies a titled beat independently of its number in the native merge error', () => {
    const titled = [{ ...segments[1], label: '7', title: 'Crossing' }];
    expect(exportFailureCopy('Clip 1 rendered in the wrong format.', titled)).toContain(
      'Pulse couldn’t add Crossing to the video.',
    );
  });

  it('falls back to the generic copy', () => {
    expect(exportFailureCopy(describeError(new Error('Something else.')), segments)).toBe(
      'Pulse couldn’t put your clips together. Try again.',
    );
  });
});
