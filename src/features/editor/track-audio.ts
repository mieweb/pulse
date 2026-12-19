/** A missing audio stream can't be unmuted. A pending probe may still find sound. */
export type ClipAudio = 'on' | 'muted' | 'missing';

export function clipAudio(muted: boolean, hasAudio: boolean | undefined): ClipAudio {
  return hasAudio === false ? 'missing' : muted ? 'muted' : 'on';
}

export function clipAudioLabel(audio: ClipAudio) {
  if (audio === 'missing') return 'No audio';
  if (audio === 'muted') return 'Clip muted';
  return undefined;
}

export const SPEAKER_WIDTH = 40;

/** Keep a long item's speaker visible as the strip scrolls. A take also needs room for its name. */
export function speakerInset(playheadX: number, width: number, narration: boolean) {
  'worklet';
  const reserve = narration ? 112 : SPEAKER_WIDTH;
  return Math.max(0, Math.min(playheadX - 86, width - reserve));
}

/** Only stationary taps enter here. Use the same geometry as the animated button, including zoom. */
export function hitSpeaker(x: number, playheadX: number, width: number, narration: boolean) {
  const left = speakerInset(playheadX, width, narration);
  return x >= left && x < Math.min(width, left + SPEAKER_WIDTH);
}
