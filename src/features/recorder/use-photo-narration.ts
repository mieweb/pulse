import { probe } from '@mieweb/pulse-editor';
import { AudioModule, RecordingPresets, type AudioRecorder } from 'expo-audio';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { segmentsForDraft } from '@/db/drafts';
import { addVoiceoverTake } from '@/db/voiceovers';
import { trackAtomicDraftWrite } from '@/features/editor/draft-writes';
import { VoiceoverSession } from '@/features/editor/voiceover-session';
import { deleteQuietly } from '@/utils/file-store';
import { canNarrateStill, segmentOffsets, voiceoverPictureSignature } from '@/utils/segment-window';
import { userMessage } from '@/utils/user-message';

import CallDetector from '../../../modules/expo-call-detector/src/CallDetectorModule';
import type { NarratedPhoto, SavedPhoto } from './use-recorder';

type Capture = { uri: string; durationMs: number };
export type PhotoVoice = {
  image: string;
  clipId?: string;
  phase: 'starting' | 'recording' | 'stopping' | 'saving' | 'failed';
  startedAt: number | null;
  error?: string;
  retrySave: boolean;
};

// The strip can be a render behind the write, and a new photo can be in the middle of the draft.
function saveNarration({ draftId, clipId }: SavedPhoto, take: Capture) {
  return trackAtomicDraftWrite(draftId, async () => {
    const rows = segmentsForDraft(draftId).all();
    const index = rows.findIndex((row) => row.id === clipId && canNarrateStill(row));
    if (index < 0) throw new Error('This photo is no longer available for narration.');
    const startMs = segmentOffsets(rows)[index];
    await addVoiceoverTake({
      draftId,
      stillSegmentId: clipId,
      cacheUri: take.uri,
      durationMs: take.durationMs,
      startMs,
      recordStartMs: startMs,
      pictureSignature: voiceoverPictureSignature(rows),
    });
  });
}

/** A still needs no player, timeline build or seek. Record one file against the saved photo. */
export function usePhotoNarration(acquireFocus: () => Promise<void>, available: boolean) {
  const [voice, setVoice] = useState<PhotoVoice | null>(null);
  const availableNow = useRef(available);
  const active = useRef<VoiceoverSession<Capture> | null>(null);

  function interrupt() {
    const session = active.current;
    if (session && session.phase !== 'saving' && session.phase !== 'failed')
      session.interrupt(
        new Error('Recording interrupted. Try again when the microphone is available.'),
      );
  }

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') interrupt();
    });
    return () => {
      sub.remove();
      active.current?.dispose();
      active.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    availableNow.current = available;
    if (!available) interrupt();
  }, [available]);

  function dismiss() {
    active.current?.dispose();
    active.current = null;
    setVoice(null);
  }

  function begin(photo: NarratedPhoto) {
    if (active.current) return;
    const { image } = photo;
    let clipId: string | undefined;
    // The temporary exposure is deleted on commit. Use the saved image for any later
    // preview, including when a photo retry succeeds but writing the narration fails.
    const rememberPhoto = async (commit: NarratedPhoto['saving']) => {
      const beat = await commit;
      clipId = beat?.clipId;
      return beat;
    };
    let saving: NarratedPhoto['saving'] | null = rememberPhoto(photo.saving);
    let mic: AudioRecorder | null = null;
    let preparation = 0;
    const cancel = () => {
      preparation++;
      if (!mic) return;
      const recorder = mic;
      mic = null;
      const uri = recorder.uri;
      recorder.release();
      if (uri) deleteQuietly(uri);
    };
    const session: VoiceoverSession<Capture> = new VoiceoverSession<Capture>({
      prepare: async () => {
        if (
          !availableNow.current ||
          CallDetector.isCallActive() ||
          AppState.currentState !== 'active'
        )
          throw new Error('The microphone is unavailable. Try again when it’s free.');
        const attempt = ++preparation;
        await acquireFocus();
        if (attempt !== preparation) return;
        const preset = RecordingPresets.HIGH_QUALITY;
        // eslint-disable-next-line import/namespace -- Expo re-exports a typed native module.
        const recorder = new AudioModule.AudioRecorder({
          ...preset,
          ...(Platform.OS === 'ios' ? preset.ios : preset.android),
          numberOfChannels: 1,
        });
        mic = recorder;
        recorder.addListener('recordingStatusUpdate', (status) => {
          if (recorder === mic && (status.isFinished || status.hasError)) interrupt();
        });
        await recorder.prepareToRecordAsync();
      },
      start: async () => {
        mic?.record();
        if (!mic?.isRecording) throw new Error('Couldn’t start the microphone.');
      },
      stop: async () => {
        const recorder = mic;
        if (!recorder) throw new Error('The microphone stopped.');
        const uri = recorder.uri;
        await recorder.stop();
        if (!uri) throw new Error('No audio was recorded.');
        // Expo resets its clock at Stop. Use the actual file, including for short Android takes.
        const { audio, durationMs } = await probe(uri);
        if (!audio || !(durationMs > 0)) throw new Error('No audio was recorded.');
        if (recorder === mic) {
          mic = null;
          recorder.release();
        }
        return { uri, durationMs };
      },
      cancel,
      discard: (take) => deleteQuietly(take.uri),
      save: async (take) => {
        // Resume the camera as soon as native capture releases the mic, even on a long resize.
        setVoice({ image, phase: 'saving', startedAt: null, retrySave: false });
        const beat = await (saving ??= rememberPhoto(photo.retry()));
        if (!beat) {
          saving = null;
          throw new Error('Couldn’t save the photo. Retry to keep the photo and voice together.');
        }
        await saveNarration(beat, take);
      },
      changed: (phase, failure) => {
        if (active.current !== session || phase === 'ready') return;
        if (phase === 'failed') cancel();
        setVoice({
          image,
          clipId,
          phase: phase === 'preparing' ? 'starting' : phase === 'saving' ? 'stopping' : phase,
          startedAt: phase === 'recording' ? Date.now() : null,
          error: failure
            ? userMessage(
                failure.cause,
                session.canRetrySave
                  ? 'Couldn’t save your voice. Retry to keep this recording.'
                  : 'Couldn’t record narration. Try again.',
                'photo narration',
              )
            : undefined,
          retrySave: session.canRetrySave,
        });
      },
    });
    active.current = session;
    void session.prepare().then(() => {
      if (active.current === session) session.press(0);
    });
  }

  async function finish() {
    const session = active.current;
    if (!session) return true;
    if (session.phase === 'preparing' || session.phase === 'starting') dismiss();
    else {
      await session.release();
      if (active.current === session && session.phase === 'ready') dismiss();
    }
    return !active.current;
  }

  async function retry() {
    const session = active.current;
    if (session?.phase !== 'failed' || (!session.canRetrySave && !availableNow.current)) return;
    const saving = session.canRetrySave;
    await session.retry();
    if (active.current !== session) return;
    if (saving) await finish();
    else session.press(0);
  }

  return {
    voice,
    begin,
    finish,
    retry,
    pending: () => active.current !== null,
    cancel: () => {
      if (active.current?.phase !== 'saving') dismiss();
    },
  };
}
