import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import { draftTakesClips } from '@/db/drafts';

type WaitingScreenBeat = {
  id: string;
  path: string;
  createdAt: number;
  project?: string;
  anchor?: string;
  mic?: boolean;
  micEnabled: boolean;
};

type ScreenBeatInbox = {
  activeProject(): string | null;
  selectProject(project: string | null): void;
  prepareScreenBeat(project: string, anchor: string, mic: boolean, expires: number): void;
  isScreenBeatFinishing(): boolean;
  waitingScreenBeats(): WaitingScreenBeat[];
  acknowledgeScreenBeat(id: string): void;
  acknowledgeLegacyScreenBeat(copyPath: string): void;
};

const camera =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<ScreenBeatInbox>('PulseCameraLauncher')
    : null;
export const screenBeatInbox = camera?.waitingScreenBeats ? camera : null;

/** App-group selection also reaches a broadcast started while the containing app is closed. */
export function rememberCaptureProject(id: string | null): void {
  screenBeatInbox?.selectProject(id);
}

export async function getActiveCaptureProject(): Promise<string | null> {
  const id = screenBeatInbox?.activeProject();
  return id && (await draftTakesClips(id)) ? id : null;
}
