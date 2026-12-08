import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  followLockEndMs,
  makeFollowTrack,
  sliceFollowTrack,
  type FollowTrack,
} from '@/core/media/callout-follow';
import { calloutSourcePoint } from '@/core/media/callout-point';
import {
  calloutsFromSegment,
  calloutLineage,
  calloutReviewEnd,
  hasAutomaticFollowEnd,
  matchesCalloutSource,
  withDetectedFollowEnd,
  type Callout,
  type CalloutData,
  type CalloutRow,
} from '@/core/media/callout';
import type { Step } from '@/core/types/editor-history';
import { calloutRowsQuery, editCallout } from '@/db/callouts';
import type { Segment } from '@/db/schema';
import { userMessage } from '@/utils/user-message';
import { absolutize } from '@/utils/file-store';
import { effFile, renderKey } from '@/utils/segment-window';
import { useToast } from '@/features/toast/toast-provider';
import {
  cancelDepartureDetection,
  isTargetTrackingAvailable,
  trackTarget,
  detectDeparture,
  isDepartureDetectionAvailable,
} from '../../../modules/pulse-callout-detector';
import { calloutSourceWindow, type CalloutAnchor } from './callout-timing';
import { trackAtomicDraftWrite } from './draft-writes';
import { editorUndoSession } from './persistent-editor-history';
import { loadFrameRate, loadVideoFormat, videoFormatFor } from './use-frame-rates';

type CalloutWindow = NonNullable<ReturnType<typeof calloutSourceWindow>>;
const EMPTY: Callout[] = [];
type ParsedCalloutRow = { raw: string; lineage: string; values: Callout[] };

function primitive(c: Callout | null): CalloutData | null {
  if (!c) return null;
  const { clipId, ...data } = c;
  return data;
}

/** A split copy can play the same source file while its original reference sits outside the
 * visible interval. Include that reference in the native read, then keep only the copy's path. */
async function trackWindow(uri: string, window: Omit<FollowTrack, 'samples'>, signal: AbortSignal) {
  const { startMs, endMs, referenceMs, referenceX: x, referenceY: y } = window;
  const readStart = Math.min(startMs, referenceMs);
  // endMs is exclusive. Leave room for the reference on the native microsecond clock.
  const readEnd = referenceMs >= endMs ? referenceMs + 1 : endMs;
  const frames = await trackTarget(
    uri,
    { startMs: readStart, endMs: readEnd, referenceMs, x, y },
    signal,
  );
  if (signal.aborted)
    throw Object.assign(new Error('Tracking was cancelled.'), { name: 'AbortError' });
  const track = makeFollowTrack({ ...window, startMs: readStart, endMs: readEnd }, frames);
  return sliceFollowTrack(track, startMs, endMs);
}

/** Wave 1 folded departure detection into placement. With no explicit provenance, only
 * adopt the beat end if the retained creation and subsequent edits confirm its automatic end. */
function automaticEnd(c: Callout, past: readonly Step[]) {
  if (c.endMode) return c.endMode === 'automatic';
  for (let i = past.length - 1; i >= 0; i--) {
    const step = past[i];
    if (
      step.kind !== 'callout' ||
      step.clipId !== c.clipId ||
      (step.after ?? step.before)?.id !== c.id
    )
      continue;
    if (
      !step.after ||
      step.after.endMs !== c.endMs ||
      step.after.sourceLineage !== c.sourceLineage ||
      step.after.follow
    )
      return false;
    if (!step.before) return true;
    if (step.before.endMs !== c.endMs || step.before.follow) return false;
  }
  return false;
}

async function trackPoint(
  arrow: Callout,
  anchor: CalloutWindow,
  aspect: number,
  signal: AbortSignal,
) {
  const { clip } = anchor;
  const video = await loadVideoFormat(clip.uri);
  if (!video) throw new Error('Couldn’t read this clip.');
  const point = calloutSourcePoint(arrow.x, arrow.y, aspect, video, clip.merge);
  if (!point) throw new Error('Choose a target inside the recorded picture.');
  const { startMs, endMs } = arrow;
  const referenceMs = Math.max(startMs, anchor.startMs);
  if (referenceMs >= endMs) throw new Error('Choose a frame inside the callout.');
  const follow = await trackWindow(
    clip.uri,
    {
      startMs,
      endMs,
      referenceMs,
      referenceX: point.x,
      referenceY: point.y,
      video: { width: video.width, height: video.height, rotation: video.rotation },
    },
    signal,
  );
  const lockEnd = followLockEndMs(follow, startMs, endMs);
  if (lockEnd <= startMs)
    throw new Error('Couldn’t acquire this target. Choose a more distinctive point.');
  return {
    ...arrow,
    endMs: arrow.endMode === 'automatic' ? lockEnd : endMs,
    frameMs: arrow.frameMs ?? anchor.frameMs,
    follow,
  };
}

export function useCallouts(draftId: string, rows: readonly Segment[], ready: boolean) {
  const { showToast } = useToast();
  const [snapshot, setSnapshot] = useState<{ draftId: string; values: Callout[] } | null>(null);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [tracking, setTracking] = useState<{
    draftId: string;
    id: string;
    preview?: Callout;
  } | null>(null);
  if (tracking && tracking.draftId !== draftId) setTracking(null);
  const followRequest = useRef<{ id: string; controller: AbortController } | null>(null);
  const active = useRef<string | null>(null);
  const scan = useRef<Promise<void>>(Promise.resolve());
  const reference = useRef<{ id: string } | null>(null);
  const owner = useRef<string | null>(null);
  // SQLite publishes the entire segment row for a caption or thumbnail change too. Reuse the
  // source-bound decoded path while that row's callout JSON and picture lineage still match.
  const parsedRows = useRef(new Map<string, ParsedCalloutRow>());
  const readSaved = useCallback((rows: readonly CalloutRow[]) => {
    const cache = new Map<string, ParsedCalloutRow>();
    const values: Callout[] = [];
    for (const row of rows) {
      if (row.callouts == null) continue;
      const previous = parsedRows.current.get(row.id);
      const lineage = calloutLineage(row);
      const entry =
        previous?.raw === row.callouts && previous.lineage === lineage
          ? previous
          : { raw: row.callouts, lineage, values: calloutsFromSegment(row) };
      cache.set(row.id, entry);
      for (const c of entry.values) values.push(c);
    }
    parsedRows.current = cache;
    return values;
  }, []);
  const savedValues = useRef(new Map<string, Callout>());
  const pending = useRef(new Map<string, { next: Callout | null }>());
  const refresh = useCallback(
    (saved?: readonly CalloutRow[]) => {
      if (owner.current !== draftId) return;
      if (saved) savedValues.current = new Map(readSaved(saved).map((c) => [c.id, c]));
      const items = new Map(savedValues.current);
      for (const [id, { next }] of pending.current) {
        if (next) items.set(id, next);
        else items.delete(id);
      }
      const values = [...items.values()];
      setSnapshot((last) =>
        last?.draftId === draftId &&
        last.values.length === values.length &&
        values.every((c, i) => c === last.values[i])
          ? last
          : { draftId, values },
      );
    },
    [draftId, readSaved],
  );

  useEffect(() => {
    owner.current = draftId;
    pending.current.clear();
    parsedRows.current.clear();
    savedValues.current.clear();
    return () => {
      owner.current = null;
      reference.current = null;
      if (active.current) cancelDepartureDetection();
      active.current = null;
      followRequest.current?.controller.abort();
      followRequest.current = null;
    };
  }, [draftId]);
  useEffect(() => {
    if (ready) refresh(rows);
  }, [ready, rows, refresh]);

  function commit(
    before: Callout | null,
    after: Callout | null,
    mode: 'edit' | 'place' | 'refine',
    stillCurrent?: () => boolean,
    expectedSourceKey?: string,
  ) {
    if (owner.current !== draftId || !ready) return false;
    const c = (after ?? before)!;
    const store = editorUndoSession(draftId).store;
    // Enqueueing a write behind an Undo that already waits on the write barrier deadlocks.
    if (store.getState().busy) {
      if (mode !== 'refine')
        showToast({ kind: 'info', title: 'Finish Undo or Redo, then try again' });
      return false;
    }
    const token = { next: after };
    // A speculative detector result may already have lost to Undo, Redo or another edit.
    if (mode !== 'refine' && !stillCurrent) {
      pending.current.set(c.id, token);
      refresh();
    }
    const target = reference.current;
    const detectionCurrent =
      mode === 'refine' ? () => target !== null && reference.current === target : stillCurrent;
    const batch = randomUUID();
    void store.beginBatch(batch);
    return trackAtomicDraftWrite(draftId, (otherPending) =>
      editCallout(
        draftId,
        c.clipId,
        primitive(before),
        primitive(after),
        mode,
        otherPending,
        detectionCurrent,
        expectedSourceKey,
      ),
    )
      .catch((error: unknown) => {
        if (draftId === owner.current)
          showToast({
            kind: 'error',
            title: 'Couldn’t save callout',
            message: userMessage(error, 'Try the edit again.', 'save callout'),
          });
        return false;
      })
      .finally(() => {
        store.endBatch(batch);
        if (owner.current !== draftId) return;
        if (pending.current.get(c.id) === token) pending.current.delete(c.id);
        refresh(calloutRowsQuery(draftId).all());
      });
  }
  function currentValue(id: string) {
    const local = pending.current.get(id);
    if (local) return local.next;
    // A detector may already have committed while React is still showing its provisional end.
    return readSaved(calloutRowsQuery(draftId).all()).find((c) => c.id === id);
  }
  function cancelTracking() {
    if (!followRequest.current) return;
    followRequest.current.controller.abort();
    followRequest.current = null;
    setTracking(null);
  }
  function stop(id: string) {
    if (followRequest.current?.id === id) cancelTracking();
    if (reference.current?.id === id) reference.current = null;
    if (active.current !== id) return;
    active.current = null;
    cancelDepartureDetection();
    setAnalyzing(null);
  }

  function placement(anchor: CalloutWindow, x: number, y: number, canvasAspect: number) {
    const { clip, startMs, endMs } = anchor;
    const row = rows.find((s) => s.id === clip.id);
    if (!row || renderKey(row) !== clip.sourceKey) {
      showToast({ kind: 'info', title: 'The beat changed. Choose the callout position again.' });
      return null;
    }
    const format = videoFormatFor(clip.uri);
    const point = format && calloutSourcePoint(x, y, canvasAspect, format, clip.merge);
    if (format && !point) {
      showToast({ kind: 'info', title: 'Tap inside the recorded picture' });
      return null;
    }
    const arrow: Callout = {
      id: randomUUID(),
      type: 'arrow',
      clipId: clip.id,
      sourceLineage: calloutLineage(row),
      x,
      y,
      startMs,
      endMs,
      frameMs: anchor.frameMs,
      endMode: 'automatic',
    };
    return { arrow, format, point };
  }

  function place(anchor: CalloutWindow, x: number, y: number, canvasAspect: number) {
    const placed = placement(anchor, x, y, canvasAspect);
    if (!placed) return null;
    const { arrow, format, point } = placed;
    const { id, startMs, endMs } = arrow;
    const { clip } = anchor;
    if (active.current) stop(active.current);
    cancelTracking();
    if (!commit(null, arrow, 'place')) return null;
    if (!isDepartureDetectionAvailable) return id;
    reference.current = { id };
    active.current = id;
    setAnalyzing(id);
    const current = () => active.current === id && owner.current === draftId;
    scan.current = (async () => {
      const video = format ?? (await loadVideoFormat(clip.uri));
      if (!video || !current()) return;
      const source = point ?? calloutSourcePoint(x, y, canvasAspect, video, clip.merge);
      if (!source) {
        if (commit(arrow, null, 'refine'))
          showToast({ kind: 'info', title: 'Tap inside the recorded picture' });
        return;
      }
      const end = await detectDeparture(clip.uri, { ...source, startMs, endMs });
      if (current() && end !== null && end > startMs && end < endMs) {
        commit(arrow, { ...arrow, endMs: end }, 'refine');
      }
    })()
      .catch(() => {
        if (current()) showToast({ kind: 'info', title: 'Callout kept to the end of the beat' });
      })
      .finally(() => {
        if (!current()) return;
        active.current = null;
        setAnalyzing(null);
      });
    return id;
  }

  /** A timing extension and a retarget both keep the prior callout until one guarded Undo edit
   * can commit the complete path. Cancel, draft navigation or a later request invalidates it. */
  function startTracking(
    arrow: Callout,
    analyze: (signal: AbortSignal) => Promise<Callout>,
    creating = false,
  ) {
    const { id } = arrow;
    const row = rows.find((item) => item.id === arrow.clipId);
    if (!row || !ready || owner.current !== draftId) return false;
    const sourceKey = renderKey(row);
    if (!isTargetTrackingAvailable) {
      showToast({ kind: 'error', title: 'Target tracking is unavailable in this build' });
      return false;
    }
    if (active.current) stop(active.current);
    stop(id);
    cancelTracking();
    const request = { draftId, id, controller: new AbortController() };
    followRequest.current = request;
    setTracking({ draftId, id, preview: creating ? arrow : undefined });
    const current = () => followRequest.current === request && owner.current === draftId;
    scan.current = (async () => {
      const after = await analyze(request.controller.signal);
      if (current()) await commit(creating ? null : arrow, after, 'edit', current, sourceKey);
    })()
      .catch((error: unknown) => {
        if (current() && !(error instanceof Error && error.name === 'AbortError'))
          showToast({
            kind: 'error',
            title: 'Couldn’t follow this target',
            message: userMessage(
              error,
              'Try a shorter callout or a more distinctive target.',
              'follow target',
            ),
          });
      })
      .finally(() => {
        if (current()) {
          followRequest.current = null;
          setTracking(null);
        }
      });
    return true;
  }
  /** A new spotlight has its own cancellable preview and enters the document only with a path. */
  function placeSpotlight(anchor: CalloutWindow, x: number, y: number, canvasAspect: number) {
    const placed = placement(anchor, x, y, canvasAspect);
    if (!placed) return null;
    const { arrow } = placed;
    return startTracking(arrow, (signal) => trackPoint(arrow, anchor, canvasAspect, signal), true)
      ? arrow.id
      : null;
  }

  function sourceCallout(id: string, clip: CalloutWindow['clip']) {
    const before = currentValue(id);
    const row = rows.find((s) => s.id === clip.id);
    if (
      !before ||
      before.clipId !== clip.id ||
      !row ||
      renderKey(row) !== clip.sourceKey ||
      !matchesCalloutSource(before, calloutLineage(row))
    ) {
      showToast({ kind: 'info', title: 'The beat changed. Choose the target again.' });
      return null;
    }
    return before;
  }

  /** Convert the mark on its first visible frame. A detector end belongs to the static shape;
   * following can continue through that movement to the end of the current beat. */
  function followMarked(id: string, where: CalloutAnchor, canvasAspect: number) {
    const before = sourceCallout(id, where.clip);
    if (!before || before.follow) return false;
    const useBeatEnd = automaticEnd(before, editorUndoSession(draftId).store.getState().past);
    return startTracking(before, async (signal) => {
      const frameMs = before.frameMs ?? 1000 / (await loadFrameRate(where.clip.uri));
      const anchor = calloutSourceWindow(where, frameMs);
      if (!anchor) throw new Error('Choose a frame inside the callout.');
      const arrow: Callout = {
        ...before,
        endMode: useBeatEnd ? 'automatic' : 'manual',
        endMs: useBeatEnd ? anchor.endMs : before.endMs,
      };
      return trackPoint(arrow, anchor, canvasAspect, signal);
    });
  }

  /** Retarget can regain a target after its old detected end. Keep a deliberate manual end. */
  function follow(id: string, anchor: CalloutWindow, x: number, y: number, canvasAspect: number) {
    const before = sourceCallout(id, anchor.clip);
    if (!before) return false;
    return startTracking(before, (signal) =>
      trackPoint(
        {
          ...before,
          x,
          y,
          endMs: calloutReviewEnd(before),
          endMode: hasAutomaticFollowEnd(before) ? 'automatic' : 'manual',
        },
        anchor,
        canvasAspect,
        signal,
      ),
    );
  }
  function freeze(id: string, x: number, y: number) {
    const before = currentValue(id);
    if (!before?.follow) return;
    stop(id);
    const after = { ...before, x, y };
    if (hasAutomaticFollowEnd(before)) {
      const horizon = calloutReviewEnd(before);
      const end = followLockEndMs(before.follow, before.startMs, horizon);
      after.endMs = end > before.startMs ? end : horizon;
      after.endMode = 'automatic';
    }
    delete after.follow;
    commit(before, after, 'edit');
  }

  function trim(id: string, side: 'startMs' | 'endMs', ms: number) {
    const arrow = currentValue(id);
    const automatic = arrow && hasAutomaticFollowEnd(arrow);
    const horizon = arrow ? calloutReviewEnd(arrow) : 0;
    const priorEnd =
      arrow?.follow && automatic
        ? followLockEndMs(arrow.follow, arrow.startMs, horizon)
        : (arrow?.endMs ?? 0);
    if (!arrow || (side === 'startMs' ? ms >= priorEnd : ms <= arrow.startMs)) {
      showToast({
        kind: 'info',
        title: side === 'startMs' ? 'Move before the callout end' : 'Move after the callout start',
      });
      return;
    }
    const after = { ...arrow, [side]: ms };
    const saved = arrow.follow;
    if (side === 'endMs') after.endMode = 'manual';
    else if (saved) {
      after.endMode = automatic ? 'automatic' : 'manual';
      if (automatic) after.endMs = horizon;
    }
    if (saved && (after.startMs < saved.startMs || after.endMs > saved.endMs)) {
      const row = rows.find((s) => s.id === arrow.clipId);
      if (!row || !matchesCalloutSource(arrow, calloutLineage(row))) {
        showToast({ kind: 'info', title: 'The beat changed. Choose the callout again.' });
        return;
      }
      startTracking(arrow, async (signal) => {
        const follow = await trackWindow(
          absolutize(effFile(row)),
          {
            ...saved,
            startMs: after.startMs,
            endMs: after.endMs,
          },
          signal,
        );
        return withDetectedFollowEnd({ ...after, follow });
      });
      return;
    }
    stop(id);
    commit(arrow, withDetectedFollowEnd(after), 'edit');
  }
  function update(id: string, patch: Partial<Pick<Callout, 'type' | 'text' | 'x' | 'y'>>) {
    const arrow = currentValue(id);
    if (!arrow) return false;
    stop(id);
    return !!commit(arrow, withDetectedFollowEnd({ ...arrow, ...patch }), 'edit');
  }
  function remove(id: string) {
    const arrow = currentValue(id);
    if (!arrow) return;
    stop(id);
    commit(arrow, null, 'edit');
  }
  // The optimistic Reset row can switch clocks before the next SQLite notification or an
  // in-flight arrow save. Suppress its old coordinates on this very render.
  const values = useMemo(() => {
    if (snapshot?.draftId !== draftId) return EMPTY;
    const lineages = new Map(rows.map((row) => [row.id, calloutLineage(row)]));
    const visible = snapshot.values.filter((c) => {
      const lineage = lineages.get(c.clipId);
      return lineage !== undefined && matchesCalloutSource(c, lineage);
    });
    const preview = tracking?.draftId === draftId ? tracking.preview : undefined;
    if (
      preview &&
      !visible.some((item) => item.id === preview.id) &&
      lineages.get(preview.clipId) === preview.sourceLineage
    )
      return [...visible, preview];
    return visible.length === snapshot.values.length ? snapshot.values : visible;
  }, [draftId, rows, snapshot, tracking]);
  return {
    values,
    ready: ready && snapshot?.draftId === draftId,
    analyzing,
    tracking: tracking?.id ?? null,
    canTrack: isTargetTrackingAvailable,
    placeSpotlight,
    followMarked,
    follow,
    freeze,
    cancelTracking,
    waitForDetection: () => scan.current,
    place,
    trim,
    update,
    remove,
  };
}
