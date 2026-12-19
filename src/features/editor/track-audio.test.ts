import { describe, expect, it } from '@jest/globals';

import { clipAudio, clipAudioLabel, hitSpeaker, speakerInset } from './track-audio';

describe('individual audio controls', () => {
  it('distinguishes a missing audio stream from a quiet one or a reversible mute', () => {
    for (const muted of [true, false]) {
      expect(clipAudio(muted, false)).toBe('missing');
      expect(clipAudio(muted, undefined)).toBe(clipAudio(muted, true));
    }
    expect(clipAudioLabel('missing')).toBe('No audio');
    expect(clipAudioLabel(clipAudio(true, true))).toBe('Clip muted');
    expect(clipAudioLabel(clipAudio(false, true))).toBeUndefined();
  });

  it.each([true, false])(
    'a narrow item never takes the tap of its neighbor (narration %s)',
    (take) => {
      expect(speakerInset(220, 18, take)).toBe(0);
      expect(hitSpeaker(-1, 220, 18, take)).toBe(false);
      expect(hitSpeaker(9, 220, 18, take)).toBe(true);
      expect(hitSpeaker(18, 220, 18, take)).toBe(false);
    },
  );

  it.each([true, false])(
    'taps follow the speaker while scrubbing a long item (narration %s)',
    (take) => {
      expect(speakerInset(-90, 800, take)).toBe(0);
      expect(hitSpeaker(15, 0, 800, take)).toBe(true);
      expect(hitSpeaker(45, 0, 800, take)).toBe(false);
      expect(hitSpeaker(15, 540, 800, take)).toBe(false);
      expect(hitSpeaker(468, 540, 800, take)).toBe(true);
      expect(hitSpeaker(540, 540, 800, take)).toBe(false);
      expect(speakerInset(990, 800, take)).toBe(take ? 688 : 760);
    },
  );
});
