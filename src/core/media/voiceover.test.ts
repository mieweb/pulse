import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/utils/file-store', () => ({ absolutize: (path: string) => `file:///docs/${path}` }));

/* eslint-disable import/first -- register native filesystem mock first */
import { EMPTY_VOICEOVER, toVoiceoverMix } from './voiceover';
import type { VoiceoverTake } from '@/db/schema';
/* eslint-enable import/first */

describe('voiceover native mix', () => {
  it('places the trimmed audio on the independent draft timeline for both preview and export', () => {
    const take = {
      filename: 'drafts/d1/voiceover/a.caf',
      startMs: 12_000,
      durationMs: 60_000,
      trimStartMs: 250,
      trimEndMs: 59_750,
    } as VoiceoverTake;
    expect(toVoiceoverMix({ takes: [take], sourceMuted: false, voiceoverMuted: true })).toEqual({
      voiceover: [
        {
          uri: 'file:///docs/drafts/d1/voiceover/a.caf',
          timelineStartMs: 12_000,
          sourceStartMs: 250,
          sourceEndMs: 59_750,
        },
      ],
      sourceMuted: false,
      voiceoverMuted: true,
    });
  });

  it('does not mute source audio by default', () => {
    expect(toVoiceoverMix(EMPTY_VOICEOVER)).toEqual({
      voiceover: [],
      sourceMuted: false,
      voiceoverMuted: false,
    });
  });

  it('omits every span of a muted take without muting another take from the same file', () => {
    const take = {
      filename: 'shared.caf',
      startMs: 500,
      trimStartMs: 0,
      trimEndMs: 500,
      muted: false,
    } as VoiceoverTake;
    const muted = {
      ...take,
      muted: true,
      parts: [
        { startMs: 0, trimStartMs: 0, trimEndMs: 250, playbackRate: 1 },
        { startMs: 1500, trimStartMs: 250, trimEndMs: 500, playbackRate: 1 },
      ],
    };
    const mix = toVoiceoverMix({ ...EMPTY_VOICEOVER, takes: [muted, take] });
    expect(mix.voiceover).toEqual([
      {
        uri: 'file:///docs/shared.caf',
        timelineStartMs: 500,
        sourceStartMs: 0,
        sourceEndMs: 500,
      },
    ]);
  });

  it('sends consecutive slow and fast spans of one microphone file to preview and export', () => {
    const take = {
      filename: 'one.caf',
      startMs: 0,
      trimStartMs: 0,
      trimEndMs: 2000,
      durationMs: 2000,
      playbackRate: 1,
    } as VoiceoverTake;
    const placed = {
      ...take,
      parts: [
        { startMs: 0, trimStartMs: 0, trimEndMs: 1000, playbackRate: 0.5 },
        { startMs: 2000, trimStartMs: 1000, trimEndMs: 2000, playbackRate: 2 },
      ],
    };
    const mix = toVoiceoverMix({ ...EMPTY_VOICEOVER, takes: [placed] });
    expect(mix.voiceover).toEqual([
      {
        uri: 'file:///docs/one.caf',
        timelineStartMs: 0,
        sourceStartMs: 0,
        sourceEndMs: 1000,
        playbackRate: 0.5,
      },
      {
        uri: 'file:///docs/one.caf',
        timelineStartMs: 2000,
        sourceStartMs: 1000,
        sourceEndMs: 2000,
        playbackRate: 2,
      },
    ]);
  });
});
