import type { PreviewStatus } from '@mieweb/pulse-editor';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { voiceoverSignature } from '@/core/media/merge-signature';
import { fitNarration, takeDuration } from '@/core/media/voiceover-timing';
import {
  readPictureLayout,
  savePictureLayout,
  type PictureLayout,
} from '@/core/media/voiceover-layout';
import {
  narratedStillLineage,
  narratedStillStart,
  placeVoiceoverTakes,
} from '@/core/media/voiceover-placement';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { setVoiceoverQueuePaused } from '@/features/transcription/clip-queue';
import { toVoiceoverMix } from '@/core/media/voiceover';
import {
  addVoiceoverTake,
  type NewVoiceoverTake,
  type VoiceoverRedo,
  setVoiceoverTakeMuted,
  rememberVoiceoverLayout,
  undoVoiceoverTake,
  voiceoverSettingsQuery,
  voiceoverTakesQuery,
} from '@/db/voiceovers';
import { claimAudioSession } from '@/utils/audio-session';
import { canNarrateStill, voiceoverPictureSignature } from '@/utils/segment-window';
import { deleteQuietly } from '@/utils/file-store';
import { userMessage } from '@/utils/user-message';

import CallDetector from '../../../modules/expo-call-detector/src/CallDetectorModule';
import { trackAtomicDraftWrite } from './draft-writes';
import {
  correctionTarget,
  recordingBeat,
  stillPreviewTime,
  takeAtPlayhead,
  type BeatLayout,
} from './voiceover-timing';
import type { PreviewTransport } from './use-preview-transport';
import { voiceoverError } from './voiceover-error';
import { voiceoverPreviewWindow } from './voiceover-preview-window';
import { appStateInterrupts, VoiceoverSession, type VoiceoverPhase } from './voiceover-session';

/** Each receipt owns the audio of an undone take until redo, a new take, or editor exit. */
function discardRedo(receipts: VoiceoverRedo[]) {
  for (const receipt of receipts.splice(0))
    void receipt
      .discard()
      .catch((failure: unknown) =>
        console.warn('[voiceover] could not release undone audio', failure),
      );
}

/** Microphone lifetime belongs to the visible voiceover workflow, never a hidden editor. */
export function useVoiceover(
  draftId: string,
  ctl: PreviewTransport['ctl'],
  enabled: boolean,
  focused: boolean,
  layout: PictureLayout,
  segments: readonly Segment[],
  {
    measuredPicture,
    hasTimedOverlays,
    hasFrameCard,
  }: {
    measuredPicture: boolean;
    hasTimedOverlays: boolean;
    hasFrameCard: boolean;
  },
  stillId?: string,
  extendBeat = false,
  lastFrameOf?: (index: number) => number,
) {
  const { data: rows } = useLiveQuery(voiceoverTakesQuery(draftId), [draftId]);
  const takes = useMemo(
    () => placeVoiceoverTakes(rows, segments, layout),
    [rows, segments, layout],
  );
  // The microphone outlives individual renders. A write or Redo that completes after a
  // picture edit must seek using the timeline that's on screen when it completes.
  const picture = useRef({ segments, layout });
  useLayoutEffect(() => {
    picture.current = { segments, layout };
  }, [segments, layout]);
  const currentParts = (take: VoiceoverTake) =>
    placeVoiceoverTakes([take], picture.current.segments, picture.current.layout)[0]?.parts ?? [];
  const { data: settings } = useLiveQuery(voiceoverSettingsQuery(draftId), [draftId]);
  const savedLayout = settings[0]?.voiceoverLayout;
  // Save, Share and Publish need the latest native boundaries even for a frame-only draft.
  const needsLayout = rows.length > 0 || hasTimedOverlays || hasFrameCard;
  useEffect(() => {
    if (!measuredPicture || !needsLayout) return;
    // Reopening can deliver the native slots before all source probes finish. Keep the
    // previous frame durations only if they still describe this exact cut.
    const priorFrames = layout.frameMs?.some((ms) => !Number.isFinite(ms))
      ? readPictureLayout(segments, savedLayout)?.frameMs
      : undefined;
    const measured = savePictureLayout(
      segments,
      priorFrames ? { ...layout, frameMs: priorFrames } : layout,
    );
    if (measured === savedLayout) return;
    try {
      rememberVoiceoverLayout(draftId, measured);
    } catch (e) {
      console.warn('[voiceover] could not remember measured beat times', e);
    }
  }, [draftId, layout, measuredPicture, needsLayout, savedLayout, segments]);
  const sourceMuted = settings[0]?.sourceAudioMuted ?? false;
  const voiceoverMuted = settings[0]?.voiceoverMuted ?? false;
  // A new transcription row does not change audio. Keep the native composition alive during
  // background processing and caption edits.
  const mixKey = voiceoverSignature({ takes, sourceMuted, voiceoverMuted });
  const mix = useMemo(
    () => toVoiceoverMix({ takes, sourceMuted, voiceoverMuted }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key includes every native mix input.
    [mixKey],
  );
  const [previewBeatCount, setPreviewBeatCount] = useState<number>();
  const [previewWindow] = useState(() => voiceoverPreviewWindow(setPreviewBeatCount));
  const [phase, setPhase] = useState<VoiceoverPhase>('preparing');
  const [error, setError] = useState<string | null>(null);
  const [mixBusy, setMixBusy] = useState(false);
  const [fitEnabled, setFitEnabled] = useState(false);
  const [feedback, setFeedback] = useState<{
    message: string;
    takeId?: string;
    rate?: number;
  } | null>(null);
  const notice =
    feedback &&
    (!feedback.takeId ||
      takes.some((t) => t.id === feedback.takeId && t.playbackRate === feedback.rate))
      ? feedback.message
      : null;
  // Keeping the anchor lets a newly uncovered take become selected as its live row arrives.
  const [selection, setSelection] = useState<{ at: number; takeId?: string }>();
  const picked = selection?.takeId && takes.find((t) => t.id === selection.takeId);
  const explicitSelection =
    selection?.takeId &&
    (!rows.some((t) => t.id === selection.takeId) ||
      (picked &&
        picked.parts.some(
          (p) => p.startMs <= selection.at && selection.at <= p.startMs + takeDuration(p),
        )))
      ? selection.takeId
      : undefined;
  const selectedTakeId =
    selection && (explicitSelection ?? takeAtPlayhead(takes, selection.at)?.id);
  const future = useRef<VoiceoverRedo[]>([]);
  const [redoTake, setRedoTake] = useState<VoiceoverTake>();
  const recording = useRef<{
    replaceTakeId?: string;
    replaceSnapshot?: NewVoiceoverTake['replaceSnapshot'];
    replaceSourceMs?: number;
    layout?: BeatLayout;
    pictureSignature?: string;
    beatEnd?: number;
    allowOverrun?: boolean;
    stillId?: string;
    savedTakeId?: string;
    extend?: {
      id: string;
      startMs: number;
      endMs: number;
      holdPicture: boolean;
      previewCount?: number;
    };
  }>({});
  // A mute or a history write can rebuild the preview. Block a record press immediately,
  // including the interval before React disables the controls.
  const writingMix = useRef(false);
  const wasPlaying = useRef(false);
  const session = useRef<VoiceoverSession | null>(null);

  // Narration history belongs to the draft editor. Closing its microphone panel keeps Redo.
  useEffect(() => {
    const receipts: VoiceoverRedo[] = [];
    future.current = receipts;
    return () => {
      future.current = [];
      discardRedo(receipts);
      writingMix.current = false;
      setMixBusy(false);
      setRedoTake(undefined);
    };
  }, [draftId]);

  useEffect(() => {
    if (!enabled || !focused) return;
    const receipts = future.current;
    let live = true;
    claimAudioSession();
    ctl.pause();
    const native = () => {
      if (!ctl.ref) throw new Error('Wait for the video preview to load, then try again.');
      return ctl.ref;
    };
    const current: VoiceoverSession = new VoiceoverSession({
      prepare: async () => {
        if (CallDetector.isCallActive())
          throw new Error('Finish the call before recording narration.');
        await native().prepareVoiceover();
      },
      start: async () => {
        // A fling or unfinished seek cannot race the native capture/playback anchor.
        if (ctl.dragging) throw new Error('Finish moving the playhead, then tap Retry.');
        if (ctl.afterBuild != null || ctl.seeking())
          throw new Error('The preview is still finding your spot. Wait a moment, then tap Retry.');
        const { extend, allowOverrun } = recording.current;
        const begin = () =>
          extend?.holdPicture
            ? native().startVoiceover(false, true)
            : native().startVoiceover(!!extend || !!allowOverrun);
        return previewWindow.start(extend?.previewCount, picture.current.segments.length, begin);
      },
      stop: async () => {
        try {
          return await native().stopVoiceover();
        } finally {
          ctl.endBeatRecording();
          previewWindow.close();
        }
      },
      cancel: () => {
        ctl.endBeatRecording();
        previewWindow.close();
        ctl.ref?.cancelVoiceover();
      },
      discard: (take) => deleteQuietly(take.uri),
      save: async (take, recordStartMs) => {
        const target = recording.current;
        // Keep the native sample window in both modes. A held picture places its first
        // audible sample at the beat's start, even when the press was halfway into it.
        const { durationMs, sourceStartMs: trimStartMs } = take;
        const startMs = target.extend?.holdPicture ? recordStartMs : take.startMs;
        const trimEndMs = Math.min(durationMs, trimStartMs + (take.endMs - take.startMs));
        const endMs = startMs + trimEndMs - trimStartMs;
        const fit =
          target.beatEnd == null
            ? null
            : fitNarration(trimEndMs - trimStartMs, target.beatEnd - startMs);
        const rate = fit?.rate ?? 1;
        const saved = await trackAtomicDraftWrite(draftId, () =>
          addVoiceoverTake({
            draftId,
            cacheUri: take.uri,
            startMs,
            recordStartMs,
            durationMs,
            trimStartMs,
            ...(target.stillId
              ? { stillSegmentId: target.stillId }
              : target.extend && { extendVideoSegmentId: target.extend.id }),
            trimEndMs,
            layout: target.layout,
            pictureSignature: target.pictureSignature,
            ...(target.replaceTakeId
              ? {
                  replaceTakeId: target.replaceTakeId,
                  replaceSnapshot: target.replaceSnapshot,
                  replaceSourceMs: target.replaceSourceMs,
                }
              : {}),
            ...(rate > 1 ? { playbackRate: rate } : {}),
          }),
        );
        target.savedTakeId = saved.id;
        if (future.current === receipts) {
          // A failed recording or save leaves the forward branch available.
          discardRedo(receipts);
          setRedoTake(undefined);
        }
        console.info('[voiceover] capture timing', {
          startMs: take.startMs,
          endMs: take.endMs,
          pressToPlaybackMs: take.pressToPlaybackMs,
          pressToCaptureMs: take.pressToCaptureMs,
          stopAlignmentMs: take.stopAlignmentMs,
          audioVideoOffsetMs: take.audioVideoOffsetMs,
        });
        if (live) {
          // New audio options rebuild the composition; place after that swap too.
          setFeedback(fit ? { message: fit.message, takeId: saved.id, rate } : null);
          const last = currentParts(saved).at(-1);
          // Stay on the paused still after a save so a second Start retakes this same beat.
          const end = target.stillId
            ? stillPreviewTime(recordStartMs, trimEndMs - trimStartMs)
            : target.extend
              ? Math.max(recordStartMs, endMs - 1)
              : last
                ? Math.min(ctl.totalMs, last.startMs + takeDuration(last))
                : ctl.getPlayheadMs();
          setSelection({ at: end, takeId: last ? saved.id : undefined });
          ctl.endTrim(end);
          await ctl.waitUntilSettled();
        }
      },
      changed: (next, failure) => {
        if (!live) return;
        if (next === 'preparing') setFeedback(null);
        if (next === 'failed') {
          ctl.endBeatRecording();
          previewWindow.close();
        }
        const extend = recording.current.extend;
        if (next === 'recording' && extend) ctl.beginBeatRecording(extend.startMs, extend.endMs);
        setVoiceoverQueuePaused(next === 'starting' || next === 'recording' || next === 'saving');
        setPhase(next);
        setError(failure ? voiceoverError(failure, ctl.getPlayheadMs()) : null);
      },
    });
    session.current = current;
    const calls = CallDetector.addListener('onCallStateChange', ({ isActive }) => {
      if (live && isActive)
        current.interrupt(
          new Error('A call interrupted the microphone. Tap Retry after the call.'),
        );
    });
    void current.prepare();
    const sub = AppState.addEventListener('change', (state) => {
      if (!appStateInterrupts(state, current.phase, process.env.EXPO_OS ?? '')) return;
      current.interrupt(new Error('Recording interrupted. Tap Retry before recording again.'));
      ctl.pause();
    });
    return () => {
      live = false;
      sub.remove();
      calls.remove();
      current.dispose();
      setVoiceoverQueuePaused(false);
      setSelection(undefined);
      if (session.current === current) session.current = null;
    };
  }, [draftId, ctl, enabled, focused, previewWindow]);

  const stillIndex = stillId ? segments.findIndex((segment) => segment.id === stillId) : -1;
  const stillStart = layout.starts[stillIndex];
  const stillEnd = layout.starts[stillIndex + 1] ?? layout.totalMs;
  const lineage = segments[stillIndex]?.voiceoverLineage ?? stillId;
  // A correction can keep a mixed take's video prefix while removing every sample on its still.
  const stillTake =
    stillStart == null
      ? undefined
      : takes
          .filter(
            (take) =>
              narratedStillLineage(take.pictureAnchor) === lineage &&
              take.parts.some(
                (p) => p.startMs < stillEnd && p.startMs + takeDuration(p) > stillStart,
              ),
          )
          .at(-1);
  // Redo can grow a short still again. Check the receipt on its recording clock.
  const showRedo =
    !!redoTake &&
    (!stillId ||
      (narratedStillLineage(redoTake.pictureAnchor) === lineage &&
        redoTake.startMs + takeDuration(redoTake) >
          (narratedStillStart(redoTake.pictureAnchor) ?? Infinity)));
  const busy = mixBusy || phase === 'starting' || phase === 'recording' || phase === 'saving';
  const changeHistory = async (direction: 'undo' | 'redo') => {
    const mic = session.current;
    if (!mic || writingMix.current) return;
    if (mic.phase !== 'ready' && !(direction === 'undo' && mic.phase === 'saving')) return;
    // A queued Undo belongs to the take being saved, even if a different take is under Stop.
    const saving = mic.phase === 'saving' ? recording.current : undefined;
    const at = ctl.getPlayheadMs();
    // The restored row can reach the live query a render later than this explicit selection.
    const explicitId = selection?.at === at ? explicitSelection : undefined;
    const undoTarget =
      direction === 'undo' && !saving
        ? stillId
          ? stillTake?.id
          : (explicitId ?? takeAtPlayhead(takes, at)?.id ?? takes.at(-1)?.id)
        : undefined;
    if (direction === 'undo' && !saving && !undoTarget && (stillId || rows.length)) return;
    if (direction === 'redo' && !showRedo) return;
    const receipts = future.current;
    // Own this one until the write settles, even if the editor closes meanwhile.
    const receipt = direction === 'redo' ? receipts.pop() : undefined;
    if (direction === 'redo' && !receipt) return;
    writingMix.current = true;
    setMixBusy(true);
    setFeedback(null);
    setError(null);
    ctl.pause();
    try {
      let position: number;
      let selected: string | undefined;
      if (receipt) {
        const restored = await trackAtomicDraftWrite(draftId, () => receipt.redo()).catch(
          (failure: unknown) => {
            if (future.current === receipts) receipts.push(receipt);
            else discardRedo([receipt]);
            throw failure;
          },
        );
        if (!restored) {
          discardRedo(receipts);
          if (session.current === mic)
            setError('The narration changed. This take can’t be redone.');
          return;
        }
        const last = currentParts(restored).at(-1);
        // The underlying beat may have been removed while this recording was undone.
        if (!last) {
          if (session.current === mic) setSelection(undefined);
          return;
        }
        position = stillId
          ? stillPreviewTime(last.startMs, takeDuration(last))
          : Math.min(ctl.totalMs, last.startMs + takeDuration(last));
        selected = restored.id;
      } else {
        // An Undo immediately after Stop waits for that take's durable write.
        await mic.release();
        if (session.current !== mic || mic.phase !== 'ready') return;
        const undone = await trackAtomicDraftWrite(draftId, () =>
          undoVoiceoverTake(draftId, true, saving?.savedTakeId ?? undoTarget),
        );
        if (!undone) return;
        if (future.current !== receipts) {
          discardRedo([undone]);
          return;
        }
        receipts.push(undone);
        position = Math.min(ctl.totalMs, currentParts(undone.removed)[0]?.startMs ?? at);
      }
      if (session.current === mic) {
        setSelection({ at: position, takeId: selected });
        ctl.seekTo(position, { allowEnd: true });
        const settled = await ctl.waitUntilSettled();
        console.info(`[voiceover] ${direction} position`, {
          targetMs: position,
          actualMs: ctl.lastMs,
          settled,
        });
      }
    } catch (failure) {
      if (session.current === mic)
        setError(
          userMessage(
            failure,
            `Pulse couldn’t ${direction} this take. Try again.`,
            `${direction} voiceover`,
          ),
        );
    } finally {
      if (future.current === receipts) {
        writingMix.current = false;
        setMixBusy(false);
        setRedoTake(receipts.at(-1)?.removed);
      }
    }
  };
  return {
    takes,
    recordings: rows,
    mix,
    previewBeatCount,
    canChangeRecording: () => !writingMix.current && !session.current?.hasUnfinishedTake,
    stillId,
    fitEnabled,
    setFitEnabled,
    notice,
    selectedTakeId: stillId ? stillTake?.id : selectedTakeId,
    clearSelection: () => setSelection(undefined),
    leaveForPicture: () => {
      // A touch can arrive before the recording/saving state has rendered.
      if (writingMix.current || session.current?.hasUnfinishedTake) return false;
      setSelection(undefined);
      return true;
    },
    selectAt: (at: number) => setSelection({ at }),
    selectCorrection: (takeId: string, at: number) => {
      setSelection({ at, takeId });
      ctl.pause();
      ctl.seekTo(at, { allowEnd: true });
    },
    phase,
    error,
    busy,
    mixBusy,
    hasRedo: showRedo,
    canRedo: showRedo && !mixBusy && phase === 'ready',
    canUndo:
      !mixBusy &&
      (phase === 'ready' || phase === 'saving') &&
      ((stillId ? !!stillTake : takes.length > 0) || phase === 'saving'),
    sourceMuted,
    voiceoverMuted,
    retry: () => void session.current?.retry(),
    press: () => {
      if (writingMix.current || session.current?.phase !== 'ready') return;
      const at = ctl.getPlayheadMs();
      // The last photo stays selected at the exact end. A whole-photo take records from
      // its start, even though there is no timeline left for an across-beats recording.
      const beatPosition = stillId && at === layout.totalMs ? (layout.starts.at(-1) ?? at) : at;
      const startingBeat = recordingBeat(layout, beatPosition);
      const segment = startingBeat && segments[startingBeat.index];
      const atStill =
        (extendBeat || stillId) && segment && canNarrateStill(segment) ? segment.id : undefined;
      if (atStill !== stillId) {
        // A scrub/playback boundary can reach the UI thread before React shows its new target.
        ctl.pause();
        ctl.seekTo(at, { allowEnd: true });
        setFeedback({ message: 'Let the playhead settle, then record.' });
        return;
      }
      const recordStartMs = stillId && startingBeat ? layout.starts[startingBeat.index] : at;
      if (recordStartMs >= ctl.totalMs - 1 && !((extendBeat || stillId) && startingBeat)) {
        setFeedback({ message: 'Move the playhead before the end to record.' });
        return;
      }
      // A picture already on its final frame has no later moving frame for Android
      // to use as a playback anchor. Its input can start against the held frame directly.
      const holdPicture =
        !!stillId ||
        (!!startingBeat && at >= (lastFrameOf?.(startingBeat.index) ?? Number.POSITIVE_INFINITY));
      const extend =
        (extendBeat || stillId) && startingBeat && segment
          ? {
              id: segment.id,
              startMs: recordStartMs,
              endMs: startingBeat.endMs,
              holdPicture,
              previewCount:
                !holdPicture && startingBeat.index + 1 < segments.length
                  ? startingBeat.index + 1
                  : undefined,
            }
          : undefined;
      const beat = !extendBeat && !stillId && fitEnabled ? startingBeat : null;
      const hit = stillId ? null : correctionTarget(takes, recordStartMs, selectedTakeId);
      const target = hit?.take;
      if (extend && ctl.playing) ctl.pause();
      recording.current = {
        stillId,
        extend,
        replaceTakeId: target?.id,
        replaceSourceMs: hit?.sourceMs,
        replaceSnapshot: target && {
          startMs: target.startMs,
          trimStartMs: target.trimStartMs,
          trimEndMs: target.trimEndMs,
          playbackRate: target.playbackRate,
        },
        beatEnd: beat?.endMs,
        layout,
        pictureSignature: voiceoverPictureSignature(segments),
        allowOverrun: !!beat && beat.endMs === layout.totalMs,
      };
      setFeedback(null);
      session.current.press(recordStartMs);
    },
    release: (cancelStartup = false) => {
      const mic = session.current;
      if (!mic) return;
      // A released hold before the first sample must preserve the beat's previous take.
      // Honor an explicit startup Cancel even if the native clock just turned live.
      if (recording.current.extend && (cancelStartup === true || mic.phase === 'starting'))
        void mic.cancelTake();
      else void mic.release();
    },
    onTime: (ms: number, playing: boolean) => {
      ctl.onTime(ms, playing);
      if (enabled && !busy && !writingMix.current && !ctl.dragging) {
        if (playing) {
          const takeId = takeAtPlayhead(takes, ms)?.id;
          // The native playhead reports continuously; update the highlight only at a take change.
          setSelection((previous) => {
            if (!takeId) return undefined;
            return previous?.takeId === takeId ? previous : { at: ms, takeId };
          });
        } else if (wasPlaying.current && !ctl.inflight && ctl.afterBuild == null) {
          setSelection({ at: ctl.getPlayheadMs() });
        }
      }
      wasPlaying.current = playing;
      if (!recording.current.extend && !playing && ms >= ctl.totalMs - 50)
        void session.current?.release();
    },
    onStatus: (status: PreviewStatus) => {
      if (!previewWindow.status(status, picture.current.segments.length)) ctl.onStatus(status);
      if (enabled && status.error) session.current?.interrupt(new Error(status.error));
    },
    undo: () => void changeHistory('undo'),
    redo: () => void changeHistory('redo'),
    toggleTakeMute: async (takeId: string) => {
      if (busy || writingMix.current || session.current?.hasUnfinishedTake) return;
      const take = rows.find((row) => row.id === takeId);
      if (!take) return;
      const receipts = future.current;
      writingMix.current = true;
      setMixBusy(true);
      ctl.pause();
      try {
        await trackAtomicDraftWrite(draftId, () =>
          setVoiceoverTakeMuted(draftId, take.id, !take.muted),
        );
      } finally {
        if (future.current === receipts) {
          writingMix.current = false;
          setMixBusy(false);
        }
      }
    },
  };
}
