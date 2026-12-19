import { requireOptionalNativeModule } from 'expo';

import { claimAudioSession } from '@/utils/audio-session';

import type { AudioWarning } from './controller';

type Narration = {
  enable(): Promise<void>;
  start(id: string): Promise<void>;
  markVideoStarted(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  mix(id: string, video: string): Promise<string>;
  prepareAudio(
    video: string,
    microphone: boolean,
  ): Promise<{
    uri: string;
    status: AudioWarning | 'boosted' | 'ok';
  }>;
  clear(id: string): Promise<void>;
};

const native = requireOptionalNativeModule<Narration>('PulsePhoneNarration');

function narration(): Narration {
  if (!native) throw new Error('iPhone narration needs the native Pulse app.');
  return native;
}

export const enablePhoneNarration = () => narration().enable();
export function startPhoneNarration(id: string) {
  // A recorder screen still finishing its blur must not deactivate the new mic session.
  claimAudioSession();
  return narration().start(id);
}
export const markPhoneVideoStarted = (id: string) => narration().markVideoStarted(id);
export const stopPhoneNarration = (id: string) => narration().stop(id);
export const narratedDesktopClip = (id: string, video: string) => narration().mix(id, video);
export const clearPhoneNarration = (id: string) => narration().clear(id);

export async function prepareDesktopAudio(video: string, microphone: boolean) {
  try {
    return await narration().prepareAudio(video, microphone);
  } catch {
    // Preserve a valid original even when there isn't room to write a louder copy.
    return { uri: video, status: 'unchecked' as const };
  }
}
