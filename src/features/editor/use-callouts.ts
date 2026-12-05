import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { makeFollowTrack } from '@/core/media/callout-follow';
import { calloutSourcePoint } from '@/core/media/callout-point';
import {
  calloutsFromSegment,
  calloutLineage,
  matchesCalloutSource,
  type Callout,
  type CalloutData,
  type CalloutRow,
} from '@/core/media/callout';
import { calloutRowsQuery, editCallout } from '@/db/callouts';
import type { Segment } from '@/db/schema';
import { userMessage } from '@/utils/user-message';
import { renderKey } from '@/utils/segment-window';
import { useToast } from '@/features/toast/toast-provider';
import {
  cancelDepartureDetection,
  isTargetTrackingAvailable,
  trackTarget,
  detectDeparture,
  isDepartureDetectionAvailable,
} from '../../../modules/pulse-callout-detector';
import type { calloutSourceWindow } from './callout-timing';
import { trackAtomicDraftWrite } from './draft-writes';
import { editorUndoSession } from './persistent-editor-history';
import { loadVideoFormat, videoFormatFor } from './use-frame-rates';

type CalloutWindow = NonNullable<ReturnType<typeof calloutSourceWindow>>;
const EMPTY: Callout[] = [];
type ParsedCalloutRow = { raw: string; lineage: string; values: Callout[] };

function primitive(c: Callout | null): CalloutData | null {
  if (!c) return null;
  const { clipId, ...data } = c;
  return data;
}

export function useCallouts(draftId: string, rows: readonly Segment[], ready: boolean) {
  const { showToast } = useToast();
  const [snapshot, setSnapshot] = useState<{ draftId: string; values: Callout[] } | null>(null);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [tracking, setTracking] = useState<{ draftId: string; id: string } | null>(null);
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

  function place(anchor: CalloutWindow, x: number, y: number, canvasAspect: number) {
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
    if (active.current) stop(active.current);
    cancelTracking();
    const id = randomUUID();
    const arrow: Callout = {
      id,
      type: 'arrow',
      clipId: clip.id,
      sourceLineage: calloutLineage(row),
      x,
      y,
      startMs,
      endMs,
      frameMs: anchor.frameMs,
    };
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

  /** The reference frame can be anywhere in the visible interval. Store the result as one
   * undoable edit only after the native pass succeeds, including when replacing an old track. */
  function follow(id: string, anchor: CalloutWindow, x: number, y: number, canvasAspect: number) {
    const before = currentValue(id);
    const { clip } = anchor;
    const row = rows.find((s) => s.id === clip.id);
    if (!before || before.clipId !== clip.id || !row || renderKey(row) !== clip.sourceKey) {
      showToast({ kind: 'info', title: 'The beat changed. Choose the target again.' });
      return false;
    }
    if (!isTargetTrackingAvailable) {
      showToast({ kind: 'error', title: 'Target tracking is unavailable in this build' });
      return false;
    }
    if (active.current) stop(active.current);
    stop(id);
    cancelTracking();
    const request = { draftId, id, controller: new AbortController() };
    followRequest.current = request;
    setTracking(request);
    const current = () => followRequest.current === request && owner.current === draftId;
    scan.current = (async () => {
      const video = await loadVideoFormat(clip.uri);
      if (!current()) return;
      if (!video) throw new Error('Couldn’t read this clip.');
      const point = calloutSourcePoint(x, y, canvasAspect, video, clip.merge);
      if (!point) throw new Error('Choose a target inside the recorded picture.');
      const { startMs, endMs } = before;
      // The reference must be a frame inside the saved interval, including a trim-clipped start.
      const referenceMs = Math.max(startMs, anchor.startMs);
      if (referenceMs >= endMs) throw new Error('Choose a frame inside the callout.');
      const frames = await trackTarget(
        clip.uri,
        { ...point, startMs, endMs, referenceMs },
        request.controller.signal,
      );
      if (!current()) return;
      const track = makeFollowTrack(
        {
          startMs,
          endMs,
          referenceMs,
          referenceX: point.x,
          referenceY: point.y,
          video: { width: video.width, height: video.height, rotation: video.rotation },
        },
        frames,
      );
      await commit(
        before,
        { ...before, x, y, frameMs: before.frameMs ?? anchor.frameMs, follow: track },
        'edit',
        current,
      );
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
  function freeze(id: string, x: number, y: number) {
    const before = currentValue(id);
    if (!before?.follow) return;
    stop(id);
    const after = { ...before, x, y };
    delete after.follow;
    commit(before, after, 'edit');
  }

  function trim(id: string, side: 'startMs' | 'endMs', ms: number) {
    const arrow = currentValue(id);
    if (!arrow || (side === 'startMs' ? ms >= arrow.endMs : ms <= arrow.startMs)) {
      showToast({
        kind: 'info',
        title: side === 'startMs' ? 'Move before the callout end' : 'Move after the callout start',
      });
      return;
    }
    stop(id);
    commit(arrow, { ...arrow, [side]: ms }, 'edit');
  }
  function update(id: string, patch: Partial<Pick<Callout, 'type' | 'text' | 'x' | 'y'>>) {
    const arrow = currentValue(id);
    if (!arrow) return false;
    stop(id);
    return !!commit(arrow, { ...arrow, ...patch }, 'edit');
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
    return visible.length === snapshot.values.length ? snapshot.values : visible;
  }, [draftId, rows, snapshot]);
  return {
    values,
    ready: ready && snapshot?.draftId === draftId,
    analyzing,
    tracking: tracking?.id ?? null,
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
