import { isOutOfSpace } from '@/utils/import-copy';
import { userMessage } from '@/utils/user-message';

import type { VoiceoverFailure } from './voiceover-session';

const fallback = {
  prepare: 'Pulse couldn’t prepare the microphone. Check microphone access, then tap Retry.',
  start: 'Narration couldn’t start. Pause the preview, then tap Retry.',
  stop: 'Pulse couldn’t finish recording this take. Tap Retry and record it again.',
  save: 'Pulse couldn’t save this take. Tap Retry to save it without recording again.',
  interrupt: 'Narration was interrupted. Tap Retry to continue.',
};

/** Nitro can wrap a known refusal in an obfuscated Java class name and a multiline stack.
 * Match the engine's wording and show our own instructions, keeping the full error in Debug logs. */
export function voiceoverError(
  { stage, cause, recordStartMs }: VoiceoverFailure,
  playheadMs: number,
): string {
  console.warn('[record voiceover]', { stage, recordStartMs, playheadMs });
  const plain = userMessage(cause, '', 'record voiceover');
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  if (raw.includes('Waiting for the selected frame.'))
    return 'The preview hasn’t reached the playhead. Play briefly, pause at your spot, then tap Retry.';
  if (raw.includes('Loading the edited picture.'))
    return 'Pulse is still updating the preview. Wait for the picture to appear, then tap Retry.';
  if (raw.includes('Buffering video.'))
    return 'The video is buffering. Wait for the picture to load, then tap Retry.';
  if (raw.includes('Player unavailable.'))
    return 'The video preview is unavailable. Close the editor and reopen the draft.';
  if (raw.includes('Finishing the previous take.'))
    return 'Pulse is finishing the previous take. Wait a moment, then tap Retry.';
  if (/Restoring normal speed|Wait for the normal-speed preview/.test(raw))
    return 'Pulse is restoring normal playback speed. Wait a moment, then tap Retry.';
  if (/Wait for the preview to finish loading|The preview could not start the take/.test(raw))
    return 'The preview isn’t ready. Play briefly, pause where you want to start, then tap Retry.';
  if (raw.includes('No new video frame arrived'))
    return 'The picture didn’t advance in time to sync narration. Move to where the video changes, then tap Retry.';
  if (raw.includes('video playback stalled'))
    return 'The video stalled, so recording stopped. Play briefly, pause, then tap Retry to record again.';
  if (/Move the playhead before the end/.test(raw))
    return 'The video has ended. Move the playhead back, then tap Retry.';
  if (/Allow microphone access/.test(raw))
    return 'Allow microphone access in Settings, then tap Retry.';
  if (/The microphone (has no usable input|is not ready|did not become ready)/.test(raw))
    return 'The microphone isn’t ready. Check your microphone connection, then tap Retry.';
  if (/No microphone audio was captured/.test(raw))
    return 'No audio was captured. Tap Retry and wait for Recording before speaking.';
  if (/The microphone input was interrupted/.test(raw))
    return 'The microphone was interrupted. Tap Retry and record this take again.';
  if (isOutOfSpace(raw))
    return stage === 'save'
      ? 'Storage is full. Free up space, then tap Retry to save this take.'
      : 'Storage is full. Free up space, then tap Retry.';

  // A short native class prefix or path can still fit on one line.
  if (!plain || /^(?:[\w$]+\.)+[\w$]+:|\/|^Try again\.?$/i.test(plain)) return fallback[stage];
  return plain;
}
