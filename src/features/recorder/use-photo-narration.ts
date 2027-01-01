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
import { joinPhotoVoice, type PhotoVoiceTake } from './join-photo-voice';
import { addPhotoEdit, emptyPhotoHistory, photoContents, type PhotoHistory } from './photo-beat';
import type { PhotoMark } from './photo-markup-model';
import { renderMarkedPhoto } from './photo-markup-render';
import type { SavedPhoto, useRecorder } from './use-recorder';

type Input = 'hold' | 'tap';
export type PhotoVoice = {
  image: string;
  phase: 'ready' | 'starting' | 'recording' | 'stopping' | 'saving' | 'failed';
  startedAt: number | null;
  input?: Input;
  history: PhotoHistory;
  drawingStart?: PhotoHistory;
  replacing: boolean;
  confirmRetake?: boolean;
  error?: string;
  saved?: SavedPhoto;
};

// The strip can be a render behind the write, and a new photo can be in the middle of the draft.
function saveNarration({ draftId, clipId }: SavedPhoto, take: PhotoVoiceTake) {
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

type Options = Pick<ReturnType<typeof useRecorder>, 'saveReviewedPhoto' | 'discardStill'> & {
  image: string | null;
  acquireFocus: () => Promise<void>;
  available: boolean;
};

/** Each press produces one temporary thought. Only Done publishes this beat to the draft. */
export function usePhotoNarration({
  image,
  acquireFocus,
  available,
  saveReviewedPhoto,
  discardStill,
}: Options) {
  const [voice, setVoice] = useState<PhotoVoice | null>(null);
  const current = useRef<PhotoVoice | null>(null);
  const recording = useRef<VoiceoverSession<PhotoVoiceTake> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const files = useRef(new Set<string>());

  function show(next: PhotoVoice | null) {
    current.current = next;
    setVoice(next);
  }

  function change(values: Partial<PhotoVoice>) {
    const beat = current.current;
    if (beat) show({ ...beat, ...values });
  }

  function cleanFiles() {
    for (const uri of files.current) deleteQuietly(uri);
    files.current.clear();
  }

  function interrupt() {
    const session = recording.current;
    if (session && session.phase !== 'saving')
      session.interrupt(
        new Error('Recording interrupted. Hold to talk when the microphone is available.'),
      );
  }

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') interrupt();
    });
    return () => {
      sub.remove();
      recording.current?.dispose();
      recording.current = null;
      current.current = null;
      // An already accepted beat may still be joining its audio when the host unmounts.
      if (saving.current) void saving.current.then(cleanFiles);
      else cleanFiles();
    };
  }, []);
  useLayoutEffect(() => {
    if (!available) interrupt();
  }, [available]);
  useLayoutEffect(() => {
    // A second photo can already be exposed when the first save completes.
    if (image && !current.current)
      show({
        image,
        phase: 'ready',
        history: emptyPhotoHistory,
        startedAt: null,
        replacing: false,
      });
  }, [image, voice?.image]);

  function press(input: Input) {
    const beat = current.current;
    if (!beat || beat.phase !== 'ready' || beat.drawingStart || recording.current) return;
    if (!available || CallDetector.isCallActive() || AppState.currentState !== 'active') {
      change({ error: 'Microphone unavailable. Try again when it’s free.' });
      return;
    }
    let mic: AudioRecorder | null = null;
    const cancel = () => {
      if (!mic) return;
      const recorder = mic;
      mic = null;
      const uri = recorder.uri;
      recorder.release();
      if (uri) deleteQuietly(uri);
    };
    const session: VoiceoverSession<PhotoVoiceTake> = new VoiceoverSession<PhotoVoiceTake>({
      prepare: async () => {
        await acquireFocus();
        if (recording.current !== session) return;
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
        files.current.add(take.uri);
        change({
          history: addPhotoEdit(beat.history, { kind: 'voice', take, replace: beat.replacing }),
          replacing: false,
        });
      },
      changed: (phase, failure) => {
        if (recording.current !== session || phase === 'ready') return;
        if (phase === 'failed') {
          cancel();
          recording.current = null;
          change({
            phase: 'ready',
            input: undefined,
            startedAt: null,
            error: userMessage(
              failure?.cause,
              'Couldn’t record. Hold to try again.',
              'photo narration',
            ),
          });
          return;
        }
        change({
          input,
          error: undefined,
          phase: phase === 'preparing' ? 'starting' : phase === 'saving' ? 'stopping' : phase,
          startedAt: phase === 'recording' ? Date.now() : null,
        });
      },
    });
    recording.current = session;
    void session.prepare().then(() => {
      if (recording.current === session) session.press(0);
    });
  }

  async function release(input?: Input) {
    const session = recording.current;
    if (!session || (input && current.current?.input !== input)) return;
    // Lifting before native preparation finishes must never start recording later.
    if (session.phase === 'preparing') session.dispose();
    else await session.release();
    if (recording.current !== session) return;
    recording.current = null;
    change({ phase: 'ready', input: undefined, startedAt: null });
  }

  function retry() {
    const beat = current.current;
    if (!beat || beat.drawingStart) return;
    if (beat.phase === 'recording' || beat.phase === 'starting') {
      recording.current?.dispose();
      recording.current = null;
      change({ phase: 'ready', input: undefined, startedAt: null });
    } else if (beat.phase === 'ready' && photoContents(beat.history).thoughts.length) {
      change({ replacing: !beat.replacing, error: undefined });
    }
  }

  function step(delta: -1 | 1) {
    const beat = current.current;
    if (!beat || beat.phase !== 'ready') return;
    const { history, drawingStart } = beat;
    const cursor = history.cursor + delta;
    if (cursor < (drawingStart?.cursor ?? 0) || cursor > history.edits.length) return;
    change({ history: { ...history, cursor }, replacing: false, error: undefined });
  }

  function draw() {
    const beat = current.current;
    if (beat?.phase !== 'ready') return;
    const { history } = beat;
    // A drawing session can only redo its own strokes. Cancel restores the old redo branch too.
    change({
      drawingStart: history,
      history: { cursor: history.cursor, edits: history.edits.slice(0, history.cursor) },
      replacing: false,
      error: undefined,
    });
  }
  function addMark(mark: PhotoMark) {
    const beat = current.current;
    if (beat?.drawingStart) change({ history: addPhotoEdit(beat.history, { kind: 'mark', mark }) });
  }
  function endDrawing(cancel: boolean) {
    const beat = current.current;
    if (beat?.drawingStart)
      change({
        history:
          cancel || beat.history.cursor === beat.drawingStart.cursor
            ? beat.drawingStart
            : beat.history,
        drawingStart: undefined,
      });
  }

  async function save(beat: PhotoVoice) {
    const { thoughts, marks } = photoContents(beat.history);
    let saved = beat.saved;
    try {
      saved ??=
        (await saveReviewedPhoto(
          beat.image,
          marks.length ? () => renderMarkedPhoto(beat.image, marks) : undefined,
        )) ?? undefined;
      if (!saved) throw new Error('Couldn’t save the photo. Retry to keep your edits.');
      if (thoughts.length) {
        const take = await joinPhotoVoice(thoughts);
        try {
          await saveNarration(saved, take);
          files.current.delete(take.uri); // addVoiceoverTake consumed this cache file.
        } catch (error) {
          // A retry can recreate the combined WAV from the original thoughts.
          if (thoughts.length > 1) deleteQuietly(take.uri);
          throw error;
        }
      }
      cleanFiles();
      if (current.current) show(null);
      return true;
    } catch (error) {
      change({
        phase: 'failed',
        saved,
        error: userMessage(
          error,
          'Couldn’t save. Retry to keep your recording.',
          'save photo beat',
        ),
      });
      return false;
    } finally {
      saving.current = null;
    }
  }

  function done() {
    if (saving.current) return saving.current;
    const beat = current.current;
    if (!beat || beat.drawingStart || (beat.phase !== 'ready' && beat.phase !== 'failed')) return;
    change({ phase: 'saving', error: undefined, replacing: false });
    return (saving.current = save(beat));
  }

  function retake() {
    const beat = current.current;
    if (!beat || beat.phase !== 'ready' || beat.drawingStart) return;
    if (beat.history.edits.length && !beat.confirmRetake) {
      change({ confirmRetake: true });
      return;
    }
    discardStill();
    cleanFiles();
    show(null);
  }

  function leaveFailure() {
    const beat = current.current;
    if (beat?.phase !== 'failed') return;
    if (beat.saved) {
      cleanFiles();
      show(null);
    } else change({ phase: 'ready', error: undefined });
  }

  // External exits may wait for Done, but must not accept an undecided review.
  async function finalize() {
    if (saving.current) return saving.current;
    if (recording.current) await release();
    return current.current === null;
  }

  return {
    voice,
    press,
    release,
    retry,
    done,
    retake,
    leaveFailure,
    finalize,
    draw,
    addMark,
    endDrawing,
    pending: () => current.current !== null,
    cancelRetake: () => change({ confirmRetake: false }),
    undo: () => step(-1),
    redo: () => step(1),
  };
}
