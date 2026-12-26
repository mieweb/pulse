import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { AppState } from 'react-native';
import { useAnimatedReaction, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import {
  focusAtPlayhead,
  resolveEditorFocus,
  type EditorFocus,
  type EditorPresence,
  type PresenceTimeline,
} from './presence';
import type { EditorPlayhead } from './projection-playhead';
import { Mode, type PreviewTransport } from './use-preview-transport';

/** Keep resolving while Sharing covers the editor. Recheck the exact source on return. */
export function useEditorPresence(
  presence: EditorPresence | undefined,
  timeline: PresenceTimeline,
  focused: boolean,
  activity: EditorFocus['activity'] | 'project',
  trimmingId: string | null,
  ctl: Pick<PreviewTransport['ctl'], 'pause' | 'seekTo'>,
  keepOnRef: RefObject<EditorPlayhead | null>,
) {
  const pending = useRef<{ presence: EditorPresence; focus: EditorFocus } | null>(null);
  useLayoutEffect(() => {
    if (!presence) return;
    return presence.registerTimeline({
      sourceUri: (id) => timeline.clips.find((clip) => clip.id === id)?.uri,
      resolve: (focus) => resolveEditorFocus(timeline, focus),
      jump: (focus) => {
        pending.current = { presence, focus };
      },
    });
  }, [presence, timeline]);
  useLayoutEffect(() => {
    if (!focused || !pending.current) return;
    const request = pending.current;
    pending.current = null;
    if (request.presence !== presence) return;
    const at = resolveEditorFocus(timeline, request.focus);
    if (at == null) return;
    keepOnRef.current = null;
    ctl.pause();
    ctl.seekTo(at);
  }, [focused, presence, timeline, ctl, keepOnRef]);

  return focused && presence ? { presence, timeline, activity, trimmingId } : null;
}

type Sample = { ms: number; mode: number; playing: boolean };
type Update = Sample | { due: number };
type Local = NonNullable<ReturnType<typeof useEditorPresence>>;
const sampleInterval = 200;

/** Mounted only over the visible shared draft. No polling, frame-rate JS or playhead state in React. */
export function EditorActivity({
  local: { presence, timeline, activity, trimmingId },
  values: { mode, timeMs, trimTarget, playing, recordingEnd },
  targetId,
}: {
  local: Local;
  values: PreviewTransport['values'];
  targetId?: string;
}) {
  const publish = useRef<((sample: Update) => void) | null>(null);
  const send = useCallback((sample: Update) => publish.current?.(sample), []);
  const nextSample = useSharedValue<number | null>(0);
  useAnimatedReaction(
    () => {
      const m = mode.get();
      return {
        ms: m === Mode.trim ? trimTarget.get() : timeMs.get(),
        mode: m,
        playing: playing.get(),
        recording: recordingEnd.get() != null,
      };
    },
    (sample, before) => {
      const now = Date.now();
      const needsTrailing = sample.mode !== Mode.idle || sample.recording;
      if (
        (sample.playing || needsTrailing) &&
        before?.mode === sample.mode &&
        before.playing === sample.playing &&
        before.recording === sample.recording
      ) {
        const due = nextSample.get();
        if (due === null) return; // A trailing read is already queued.
        if (now < due) {
          // A gesture can hold still or a recording can reach its cut before the next sample.
          if (needsTrailing) {
            nextSample.set(null);
            scheduleOnRN(send, { due });
          }
          return;
        }
      }
      nextSample.set(now + sampleInterval);
      scheduleOnRN(send, sample);
    },
  );
  useLayoutEffect(() => {
    let trailing: ReturnType<typeof setTimeout> | undefined;
    publish.current = (sample) => {
      if (AppState.currentState !== 'active') return;
      if ('due' in sample) {
        trailing ??= setTimeout(refresh, Math.max(0, sample.due - Date.now()));
        return;
      }
      clearTimeout(trailing);
      trailing = undefined;
      // A transcript or project sheet has its own selection, even during an audition.
      if (activity === 'project') return presence.setLocal({ activity: 'editing' });
      const trimming = sample.mode === Mode.trim && trimmingId;
      const state = trimming
        ? 'trimming'
        : sample.mode === Mode.scrub
          ? 'scrubbing'
          : sample.playing
            ? 'playing'
            : activity;
      const focus = focusAtPlayhead(timeline, state, sample.ms, trimming || null);
      // A selected word can remain selected after scrubbing onto a different beat.
      if (state === activity && targetId && targetId !== focus.clipId) {
        const clip = timeline.clips.find((item) => item.id === targetId);
        presence.setLocal(clip ? { activity, clipId: clip.id, sourceUri: clip.uri } : { activity });
      } else presence.setLocal(focus);
    };
    const refresh = () => {
      nextSample.set(Date.now() + sampleInterval);
      const m = mode.get();
      send({
        ms: m === Mode.trim ? trimTarget.get() : timeMs.get(),
        mode: m,
        playing: playing.get(),
      });
    };
    refresh();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
      else {
        clearTimeout(trailing);
        presence.setLocal(null);
      }
    });
    return () => {
      clearTimeout(trailing);
      publish.current = null;
      sub.remove();
    };
  }, [
    activity,
    mode,
    nextSample,
    playing,
    presence,
    send,
    targetId,
    timeMs,
    timeline,
    trimTarget,
    trimmingId,
  ]);
  useLayoutEffect(() => () => presence.setLocal(null), [presence]);
  return null;
}
