import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { calloutSourcePoint } from '@/core/media/callout-point';
import {
  calloutsFromSegment,
  calloutLineage,
  matchesCalloutSource,
  trimCallout,
  type CalloutTime,
  type Callout,
  type CalloutData,
  type CalloutRow,
} from '@/core/media/callout';
import { calloutRowsQuery, editCallout } from '@/db/callouts';
import type { Segment } from '@/db/schema';
import { renderKey } from '@/utils/segment-window';
import { useToast } from '@/features/toast/toast-provider';
import {
  cancelDepartureDetection,
  detectDeparture,
  isDepartureDetectionAvailable,
} from '../../../modules/pulse-callout-detector';
import type { calloutSourceWindow } from './callout-timing';
import { trackAtomicDraftWrite } from './draft-writes';
import { editorUndoSession } from './persistent-editor-history';
import { loadVideoFormat, videoFormatFor } from './use-frame-rates';

type CalloutWindow = NonNullable<ReturnType<typeof calloutSourceWindow>>;
const EMPTY: Callout[] = [];

function primitive(c: Callout | null): CalloutData | null {
  if (!c) return null;
  const { clipId, ...data } = c;
  return data;
}

export function useCallouts(draftId: string, rows: readonly Segment[], ready: boolean) {
  const { showToast } = useToast();
  const [snapshot, setSnapshot] = useState<{ draftId: string; values: Callout[] } | null>(null);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const active = useRef<string | null>(null);
  const scan = useRef<Promise<void>>(Promise.resolve());
  const reference = useRef<{ id: string } | null>(null);
  const owner = useRef<string | null>(null);
  const savedValues = useRef(new Map<string, Callout>());
  const pending = useRef(new Map<string, { next: Callout | null }>());
  const refresh = useCallback(
    (saved?: readonly CalloutRow[]) => {
      if (owner.current !== draftId) return;
      if (saved)
        savedValues.current = new Map(saved.flatMap(calloutsFromSegment).map((c) => [c.id, c]));
      const items = new Map(savedValues.current);
      for (const [id, { next }] of pending.current) {
        if (next) items.set(id, next);
        else items.delete(id);
      }
      setSnapshot({ draftId, values: [...items.values()] });
    },
    [draftId],
  );

  useEffect(() => {
    owner.current = draftId;
    pending.current.clear();
    return () => {
      owner.current = null;
      reference.current = null;
      if (active.current) cancelDepartureDetection();
      active.current = null;
    };
  }, [draftId]);
  useEffect(() => {
    if (ready) refresh(rows);
  }, [ready, rows, refresh]);

  function commit(
    before: Callout | null,
    after: Callout | null,
    mode: 'edit' | 'place' | 'refine',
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
    if (mode !== 'refine') {
      pending.current.set(c.id, token);
      refresh();
    }
    const target = reference.current;
    const detectionCurrent =
      mode === 'refine' ? () => target !== null && reference.current === target : undefined;
    const batch = randomUUID();
    void store.beginBatch(batch);
    void trackAtomicDraftWrite(draftId, (otherPending) =>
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
      .catch(() => {
        if (draftId === owner.current) showToast({ kind: 'error', title: 'Couldn’t save callout' });
      })
      .finally(() => {
        store.endBatch(batch);
        if (owner.current !== draftId) return;
        if (pending.current.get(c.id) === token) pending.current.delete(c.id);
        refresh(calloutRowsQuery(draftId).all());
      });
    return true;
  }
  function currentValue(id: string) {
    const local = pending.current.get(id);
    if (local) return local.next;
    // A detector may already have committed while React is still showing its provisional end.
    return calloutRowsQuery(draftId)
      .all()
      .flatMap(calloutsFromSegment)
      .find((c) => c.id === id);
  }
  function stop(id: string) {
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
      ...(anchor.holdAtMs !== undefined && { holdAtMs: anchor.holdAtMs }),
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
      // There are no new source frames to scan during a hold. If the subject remains in
      // the last moving frame, keep the callout through its saved hold interval.
      const motionEnd = arrow.holdAtMs ?? endMs;
      if (startMs >= motionEnd) return;
      const end = await detectDeparture(clip.uri, { ...source, startMs, endMs: motionEnd });
      if (current() && end !== null && end > startMs && end < motionEnd) {
        commit(arrow, trimCallout(arrow, 'endMs', { ms: end }), 'refine');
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

  function trim(id: string, side: 'startMs' | 'endMs', point: CalloutTime) {
    const arrow = currentValue(id);
    const next = arrow && trimCallout(arrow, side, point);
    if (!next) {
      showToast({
        kind: 'info',
        title: side === 'startMs' ? 'Move before the callout end' : 'Move after the callout start',
      });
      return;
    }
    stop(id);
    commit(arrow, next, 'edit');
  }
  function update(id: string, patch: Partial<Pick<Callout, 'type' | 'text' | 'x' | 'y'>>) {
    const arrow = currentValue(id);
    if (!arrow) return false;
    stop(id);
    return commit(arrow, { ...arrow, ...patch }, 'edit');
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
    return snapshot.values.filter((c) => {
      const lineage = lineages.get(c.clipId);
      return lineage !== undefined && matchesCalloutSource(c, lineage);
    });
  }, [draftId, rows, snapshot]);
  return {
    values,
    ready: ready && snapshot?.draftId === draftId,
    analyzing,
    waitForDetection: () => scan.current,
    place,
    trim,
    update,
    remove,
  };
}
