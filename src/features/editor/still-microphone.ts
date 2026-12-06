import {
  AudioModule,
  type AudioRecorder,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  setIsAudioActiveAsync,
} from 'expo-audio';
import { AppState, Platform } from 'react-native';

import { claimAudioSession, ownsAudioSession } from '@/utils/audio-session';
import { deleteQuietly } from '@/utils/file-store';
import CallDetector from '../../../modules/expo-call-detector/src/CallDetectorModule';

/** A still has no playback clock to follow. Record one independent file while the picture is paused. */
export function stillMicrophone(interrupt: (error: Error) => void) {
  let recorder: AudioRecorder | null = null;
  let claim: symbol | null = null;
  let callEvents: { remove(): void } | undefined;
  const releaseSession = async (owner = claim) => {
    if (claim === owner) {
      claim = null;
      callEvents?.remove();
      callEvents = undefined;
    }
    if (!ownsAudioSession(owner)) return;
    try {
      await setIsAudioActiveAsync(false);
      if (ownsAudioSession(owner))
        await setAudioModeAsync({ allowsRecording: false, interruptionMode: 'mixWithOthers' });
    } catch (error) {
      console.warn('[voiceover] could not release the still microphone session', error);
    }
  };
  const discard = (mic: AudioRecorder) => {
    const uri = mic.uri;
    mic.release();
    if (uri) deleteQuietly(uri);
  };
  const cancel = () => {
    const mic = recorder;
    recorder = null;
    if (mic) discard(mic);
    void releaseSession();
  };
  return {
    cancel,
    prepare: async () => {
      if (!(await requestRecordingPermissionsAsync()).granted)
        throw new Error('Allow microphone access to narrate this still.');
    },
    start: async () => {
      // iOS can resume a prepared Expo recorder after a system interruption. Only create one
      // for an explicit Start and release it as soon as its file is finalized.
      const owner = claimAudioSession();
      claim = owner;
      const check = () => {
        if (claim !== owner || !ownsAudioSession(owner) || AppState.currentState === 'background')
          throw new Error('Recording interrupted. Tap Retry to record again.');
      };
      let mic: AudioRecorder | undefined;
      try {
        check();
        if (CallDetector.isCallActive())
          throw new Error('Finish the call before recording narration.');
        callEvents = CallDetector.addListener('onCallStateChange', ({ isActive }) => {
          if (isActive && claim === owner)
            interrupt(new Error('A call interrupted this recording. Tap Retry after the call.'));
        });
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: true,
          interruptionMode: 'doNotMix',
        });
        check();
        await setIsAudioActiveAsync(true);
        check();
        const options = RecordingPresets.HIGH_QUALITY;
        // eslint-disable-next-line import/namespace -- Expo exposes this typed constructor on its native module at runtime.
        mic = new AudioModule.AudioRecorder({
          ...options,
          ...(Platform.OS === 'android' ? options.android : options.ios),
          numberOfChannels: 1,
        });
        await mic.prepareToRecordAsync();
        check();
        mic.addListener('recordingStatusUpdate', (state) => {
          if (
            mic === recorder &&
            (state.hasError || state.mediaServicesDidReset || state.isFinished)
          )
            interrupt(
              new Error(state.error || 'Recording interrupted. Tap Retry to record again.'),
            );
        });
        mic.record();
        if (!mic.isRecording) throw new Error('The microphone could not start.');
        recorder = mic;
      } catch (error) {
        if (mic) discard(mic);
        void releaseSession(owner);
        throw error;
      }
    },
    stop: async () => {
      const mic = recorder;
      if (!mic) throw new Error('The microphone is unavailable. Tap Retry.');
      // Stop now owns this instance and its file, even if the workflow is canceled mid-finalize.
      recorder = null;
      const owner = claim;
      const uri = mic.uri;
      try {
        if (!uri || !mic.isRecording) throw new Error('No voiceover was recorded. Tap Retry.');
        await mic.stop();
        return { still: true as const, uri };
      } catch (error) {
        if (uri) deleteQuietly(uri);
        throw error;
      } finally {
        mic.release();
        void releaseSession(owner);
      }
    },
  };
}
