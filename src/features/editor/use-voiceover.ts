import type { PreviewStatus } from '@mieweb/pulse-editor';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { voiceoverSignature } from '@/core/media/merge-signature';
import { savePictureLayout } from '@/core/media/voiceover-layout';
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import type { Segment, VoiceoverTake } from '@/db/schema';
import { setVoiceoverQueuePaused } from '@/features/transcription/clip-queue';
import { toVoiceoverMix } from '@/core/media/voiceover';
import {
  addVoiceoverTake,
  type NewVoiceoverTake,
  type VoiceoverRedo,
  setAudioTrackMuted,
  rememberVoiceoverLayout,
  undoVoiceoverTake,
  voiceoverSettingsQuery,
  voiceoverTakesQuery,
} from '@/db/voiceovers';
import { claimAudioSession } from '@/utils/audio-session';
import { voiceoverPictureSignature } from '@/utils/segment-window';
import { deleteQuietly } from '@/utils/file-store';
import { userMessage } from '@/utils/user-message';

import { fitNarration, takeDuration } from '@/core/media/voiceover-timing';
import { trackAtomicDraftWrite } from './draft-writes';
import {
  correctionTarget,
  recordingBeat,
  takeAtPlayhead,
  type BeatLayout,
} from './voiceover-timing';
import type { PreviewTransport } from './use-preview-transport';
import { VoiceoverSession, type VoiceoverPhase } from './voiceover-session';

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
  layout: BeatLayout,
  segments: readonly Segment[],
  measuredPicture = false,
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
  const hasRecordings = rows.length > 0;
  useEffect(() => {
    if (!measuredPicture || !hasRecordings) return;
    const measured = savePictureLayout(segments, layout);
    if (measured === savedLayout) return;
    try {
      rememberVoiceoverLayout(draftId, measured);
    } catch (e) {
      console.warn('[voiceover] could not remember measured beat times', e);
    }
  }, [draftId, hasRecordings, layout, measuredPicture, savedLayout, segments]);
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
  const [phase, setPhase] = useState<VoiceoverPhase>('preparing');
  const [error, setError] = useState<string | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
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
  const [hasRedo, setHasRedo] = useState(false);
  const recording = useRef<{
    replaceTakeId?: string;
    replaceSnapshot?: NewVoiceoverTake['replaceSnapshot'];
    replaceSourceMs?: number;
    layout?: BeatLayout;
    pictureSignature?: string;
    beatEnd?: number;
    allowOverrun?: boolean;
    savedTakeId?: string;
  }>({});
  const undoing = useRef(false);
  const wasPlaying = useRef(false);
  const session = useRef<VoiceoverSession | null>(null);

  // Narration history belongs to the draft editor. Closing its microphone panel keeps Redo.
  useEffect(() => {
    const receipts: VoiceoverRedo[] = [];
    future.current = receipts;
    return () => {
      future.current = [];
      discardRedo(receipts);
      undoing.current = false;
      setUndoBusy(false);
      setHasRedo(false);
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
    const current = new VoiceoverSession({
      prepare: () => native().prepareVoiceover(),
      start: async () => {
        // A fling or unfinished seek cannot race the native capture/playback anchor.
        if (ctl.dragging || ctl.afterBuild != null || ctl.inflight || ctl.pending != null)
          throw new Error('Let the timeline settle, then hold to record.');
        return native().startVoiceover(recording.current.allowOverrun ?? false);
      },
      stop: () => native().stopVoiceover(),
      cancel: () => ctl.ref?.cancelVoiceover(),
      discard: (take) => deleteQuietly(take.uri),
      save: async (take, recordStartMs) => {
        const trimEndMs = Math.min(
          take.durationMs,
          take.sourceStartMs + (take.endMs - take.startMs),
        );
        const target = recording.current;
        const fit =
          target.beatEnd == null
            ? null
            : fitNarration(trimEndMs - take.sourceStartMs, target.beatEnd - take.startMs);
        const rate = fit?.rate ?? 1;
        const saved = await trackAtomicDraftWrite(draftId, () =>
          addVoiceoverTake({
            draftId,
            cacheUri: take.uri,
            startMs: take.startMs,
            recordStartMs,
            durationMs: take.durationMs,
            trimStartMs: take.sourceStartMs,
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
          setHasRedo(false);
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
          const end = last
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
        setVoiceoverQueuePaused(next === 'starting' || next === 'recording' || next === 'saving');
        setPhase(next);
        setError(failure ? userMessage(failure, 'Try again.', 'record voiceover') : null);
      },
    });
    session.current = current;
    void current.prepare();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      // iOS's microphone permission dialog briefly makes the app inactive. No take exists
      // during preparation; allow the answer to finish, while real backgrounding still cancels.
      if (state === 'inactive' && current.phase === 'preparing') return;
      current.interrupt(new Error('Recording interrupted. Tap Retry before recording again.'));
      ctl.pause();
    });
    return () => {
      live = false;
      sub.remove();
      current.dispose();
      setVoiceoverQueuePaused(false);
      setSelection(undefined);
      if (session.current === current) session.current = null;
    };
  }, [draftId, ctl, enabled, focused]);

  const busy = undoBusy || phase === 'starting' || phase === 'recording' || phase === 'saving';
  const release = () => session.current?.release() ?? Promise.resolve();
  const changeHistory = async (direction: 'undo' | 'redo') => {
    const mic = session.current;
    if (!mic || undoing.current) return;
    if (mic.phase !== 'ready' && !(direction === 'undo' && mic.phase === 'saving')) return;
    // A queued Undo belongs to the take being saved, even if a different take is under Stop.
    const saving = mic.phase === 'saving' ? recording.current : undefined;
    const at = ctl.getPlayheadMs();
    // The restored row can reach the live query a render later than this explicit selection.
    const explicitId = selection?.at === at ? explicitSelection : undefined;
    const undoTarget =
      direction === 'undo' && !saving
        ? (explicitId ?? takeAtPlayhead(takes, at)?.id ?? takes.at(-1)?.id)
        : undefined;
    if (direction === 'undo' && !saving && !undoTarget && rows.length) return;
    const receipts = future.current;
    // Own this one until the write settles, even if the editor closes meanwhile.
    const receipt = direction === 'redo' ? receipts.pop() : undefined;
    if (direction === 'redo' && !receipt) return;
    undoing.current = true;
    setUndoBusy(true);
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
        position = Math.min(ctl.totalMs, last.startMs + takeDuration(last));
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
        setError(userMessage(failure, 'Try again.', `${direction} voiceover`));
    } finally {
      if (future.current === receipts) {
        undoing.current = false;
        setUndoBusy(false);
        setHasRedo(receipts.length > 0);
      }
    }
  };
  return {
    takes,
    mix,
    fitEnabled,
    setFitEnabled,
    notice,
    selectedTakeId,
    clearSelection: () => setSelection(undefined),
    leaveForPicture: () => {
      // A touch can arrive before the recording/saving state has rendered.
      if (undoing.current || session.current?.hasUnfinishedTake) return false;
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
    undoBusy,
    hasRedo,
    canRedo: hasRedo && !undoBusy && phase === 'ready',
    canUndo:
      !undoBusy &&
      (phase === 'ready' || phase === 'saving') &&
      (takes.length > 0 || phase === 'saving'),
    sourceMuted,
    voiceoverMuted,
    retry: () => void session.current?.retry(),
    press: () => {
      const recordStartMs = ctl.getPlayheadMs();
      if (undoing.current || session.current?.phase !== 'ready') return;
      if (recordStartMs >= ctl.totalMs - 1) {
        setFeedback({ message: 'Move the playhead before the end to record.' });
        return;
      }
      const beat = fitEnabled ? recordingBeat(layout, recordStartMs) : null;
      const hit = correctionTarget(takes, recordStartMs, selectedTakeId);
      const target = hit?.take;
      recording.current = {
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
    release: () => void release(),
    onTime: (ms: number, playing: boolean) => {
      ctl.onTime(ms, playing);
      if (enabled && !busy && !undoing.current && !ctl.dragging) {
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
      if (!playing && ms >= ctl.totalMs - 50) void session.current?.release();
    },
    onStatus: (status: PreviewStatus) => {
      ctl.onStatus(status);
      if (enabled && status.error) session.current?.interrupt(new Error(status.error));
    },
    undo: () => void changeHistory('undo'),
    redo: () => void changeHistory('redo'),
    toggleMute: (track: 'source' | 'voiceover') => {
      if (busy) return;
      ctl.pause();
      void trackAtomicDraftWrite(draftId, () =>
        setAudioTrackMuted(draftId, track, track === 'source' ? !sourceMuted : !voiceoverMuted),
      ).catch((failure: unknown) => setError(userMessage(failure, 'Try again.', 'mute voiceover')));
    },
  };
}
